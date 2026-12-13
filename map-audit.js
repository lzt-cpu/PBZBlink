'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const { paths, parents } = require('./map-audit-data');
const index = { byPath: new Map(Object.entries(parents)), levels: new Map() };
for (const maps of index.byPath.values()) {
    for (const map of maps) index.levels.set(map.toLowerCase(), map);
}
const rows = new Map();
let file, log, registry, task, cursor = 0, dirty = 0, retry = 0;
let stopped = false;

const nested = require('./nested-maps');
exports.lookup = key => nested.lookup(key) || rows.get(key)?.maps;

function restore() {
    file = UE.KismetSystemLibrary.GetProjectDirectory().replace(/[\\/]+$/, '') +
        '/PBZModLoader/PBZBlink-map-audit.json';
    if (!UE.BlueprintPathsLibrary.FileExists(file)) return;
    const out = $ref('');
    if (!UE.EasyCsv.LoadStringFromLocalFile(file, out)) throw Error('cannot read ' + file);
    const saved = JSON.parse($unref(out).replace(/^\uFEFF/, ''));
    if (saved.version !== 1) return;
    for (const row of saved.results) {
        if (!paths.includes(row.path) || row.error || !Array.isArray(row.maps) ||
            !row.maps.every(m => typeof m === 'string' && index.levels.has(m.toLowerCase()))) continue;
        rows.set(row.path.toLowerCase(), row);
    }
    log('MapAudit restored ' + rows.size + '/' + paths.length);
}

exports.flush = function flush() {
    if (!dirty || !file) return;
    try {
        const json = JSON.stringify({ version: 1, total: paths.length, results: [...rows.values()] });
        if (!UE.EasyCsv.SaveStringToFileWithFullPath(json, file)) throw Error('cannot write ' + file);
        dirty = 0;
        log('MapAudit saved ' + rows.size + '/' + paths.length + ' unique=' +
            [...rows.values()].filter(r => r.maps.length === 1).length);
    } catch (error) {
        retry = Date.now() + 15000;
        log('MapAudit save: ' + error);
    }
};

function advance(valid, trace) {
    if (!file) {
        restore();
        return;
    }
    if ((dirty >= 20 || cursor >= paths.length) && dirty && Date.now() >= retry) {
        exports.flush();
        return;
    }
    while (cursor < paths.length && rows.has(paths[cursor].toLowerCase())) cursor++;
    if (cursor >= paths.length) {
        if (!dirty) stopped = true;
        return;
    }
    if (!registry || !valid(registry)) {
        registry = UE.AssetRegistryHelpers.GetAssetRegistry();
        task = undefined;
    }
    if (!valid(registry) || registry.IsLoadingAssets()) return;
    const path = paths[cursor];
    if (!task) {
        const evidence = [];
        task = { evidence, work: trace(path, registry, index, line => evidence.push(line)) };
    }
    let row;
    try {
        const step = task.work.next();
        if (!step.done) return;
        row = { path, maps: step.value, evidence: task.evidence };
    } catch (error) {
        row = { path, maps: [], error: String(error) };
    }
    rows.set(path.toLowerCase(), row);
    log('MapAudit result ' + JSON.stringify(row));
    dirty++;
    cursor++;
    task = undefined;
}

exports.tick = function tick(game, valid, logger, trace) {
    if (stopped) return nested.tick(game, valid, logger);
    log = logger;
    try {
        if (!valid(game) || game.IsLoadingLevel || (cursor >= paths.length && Date.now() < retry)) return;
        const start = Date.now();
        if (!file) log('MapAudit starting ' + paths.length);
        for (let i = 0; i < 24 && !stopped; i++) {
            advance(valid, trace);
            if (Date.now() - start >= 4 || !registry || !valid(registry) || registry.IsLoadingAssets()) break;
        }
        if (stopped) log('MapAudit complete ' + rows.size + '/' + paths.length);
    } catch (error) {
        stopped = true;
        log('MapAudit stopped: ' + error);
    }
};
