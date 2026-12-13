'use strict';
const UE = require('ue');
const { $ref, $unref } = require('puerts');
const { paths, parents } = require('./map-audit-data');
const { combinations, readLinks } = require('./sub-audit');
const targets = new Set(paths.map(p => p.toLowerCase()));
const records = new Map(), resolved = new Map();
let file, next = 0, done = false, cursor = 0;
exports.lookup = key => resolved.get(key);

function complete(log) {
    const hits = new Map();
    for (const [root, record] of records) {
        for (const chain of record.links) {
            const key = chain.at(-1).toLowerCase();
            if (!hits.has(key)) hits.set(key, new Set());
            for (const level of parents[root.split('.')[0].toLowerCase()]) hits.get(key).add(level);
        }
    }
    for (const [key, levels] of hits) resolved.set(key, [...levels]);
    log('NestedMaps complete roots=' + records.size + ' matched=' + hits.size +
        ' unique=' + [...hits.values()].filter(s => s.size === 1).length);
    done = true;
}

exports.tick = function(game, valid, log) {
    if (done) return require('./branch-audit').tick(game, valid, log, resolved);
    if (Date.now() < next) return;
    try {
        if (!valid(game) || game.IsLoadingLevel) return;
        if (!file) {
            file = UE.KismetSystemLibrary.GetProjectDirectory().replace(/[\\/]+$/, '') +
                '/PBZModLoader/PBZBlink-nested-maps.json';
            if (UE.BlueprintPathsLibrary.FileExists(file)) {
                const out = $ref('');
                if (!UE.EasyCsv.LoadStringFromLocalFile(file, out)) throw Error('read failed');
                const saved = JSON.parse($unref(out).replace(/^\uFEFF/, ''));
                for (const row of saved.results) {
                    if (combinations.includes(row.root) && !row.error) records.set(row.root, row);
                }
            }
            log('NestedMaps restored ' + records.size + '/' + combinations.length);
        }
        while (cursor < combinations.length && records.has(combinations[cursor])) cursor++;
        if (cursor >= combinations.length) return complete(log);
        const manager = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.PBZLevelSequenceManager.StaticClass());
        if (valid(manager) && manager.IsInSequence()) { next = Date.now() + 1000; return; }
        const root = combinations[cursor++];
        const row = { root, maps: parents[root.split('.')[0].toLowerCase()], links: [] };
        try {
            const links = readLinks(root, valid);
            row.count = links.size;
            for (const [path, chain] of links) {
                if (targets.has(path.toLowerCase())) row.links.push(chain);
            }
        } catch (error) { row.error = String(error); }
        records.set(root, row);
        log('NestedMaps row ' + JSON.stringify(row));
        const data = JSON.stringify({ total: combinations.length, results: [...records.values()] });
        if (!UE.EasyCsv.SaveStringToFileWithFullPath(data, file)) throw Error('write failed');
        next = Date.now() + 300;
    } catch (error) {
        done = true;
        log('NestedMaps stopped: ' + error);
    }
};
