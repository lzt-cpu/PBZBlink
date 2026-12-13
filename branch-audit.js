'use strict';
const UE = require('ue');
const { paths, parents } = require('./map-audit-data');
const { readLinks } = require('./sub-audit');
const { $ref, $unref } = require('puerts');
const levels = new Set(Object.values(parents).flat());
let file, data, todo, done = false, next = 0;

function nodes(targets) {
    const table = UE.Object.Load('/Game/PBZContent/Blueprint/FlowGraph/DebugUI/FlowLogic/FlowLogicPlaySeqTable.FlowLogicPlaySeqTable');
    const col = name => UE.DataTableFunctionLibrary.GetDataTableColumnAsString(table, name);
    const actors = col('ActorList'), maps = col('LevelName'), keys = col('SeqKey');
    if (!actors.Num() || actors.Num() !== maps.Num() || maps.Num() !== keys.Num()) throw Error('ActorList mismatch');
    const found = [], sample = [];
    let qteRows = 0;
    for (let i = 0; i < actors.Num(); i++) {
        const text = actors.Get(i), map = maps.Get(i), key = keys.Get(i);
        const q = text.search(/QTESequence=\(\(/i);
        if (q >= 0) {
            qteRows++;
            if (sample.length < 4) sample.push([key, text.slice(q,q+500)]);
        }
        const lower = text.toLowerCase();
        for (const path of targets) {
            const at = lower.indexOf(path.toLowerCase() + '.');
            if (at < 0) continue;
            const prefix = text.slice(0,at);
            const field = /(?:QTESequence|LevelSequence)=[^=]*$/i.exec(prefix)?.[0] || '';
            found.push({ path, key, map, field: field.split('=')[0], proof: text.slice(Math.max(0,at-90),at+path.length+60) });
        }
    }
    return { count: actors.Num(), qteRows, sample, found };
}

function inspect(path, valid) {
    const row = { path, qte: [], bindings: [], shared: [] };
    const name = path.split('/').at(-1);
    const links = readLinks(path + '.' + name, valid, (kind, obj, seq) => {
        if (kind === 'scene') {
            const list = obj.Spawnables;
            for (let i=0; list && i<list.Num(); i++) {
                const level = list.Get(i).LevelName;
                if (level && level !== 'None') row.bindings.push([seq,'spawn',level]);
            }
            return;
        }
        const list = obj.Sections;
        for (let i=0; list && i<list.Num(); i++) {
            const section = list.Get(i);
            if (!valid(section) || section.IsActive?.() === false) continue;
            if (kind.includes('QTE')) {
                const d = section.QTEData;
                if (d) row.qte.push([seq,d.QTEName,d.JumpToWhenSuccess,d.JumpToWhenFailed]);
            } else {
                const names = section.GetLevelNames?.() || section.LevelNames;
                for (let k=0; names && k<names.Num(); k++) row.bindings.push([seq,'visibility',names.Get(k)]);
            }
        }
    });
    row.count = links.size;
    row.shared = [...links.keys()].filter(p => !p.toLowerCase().startsWith(path.toLowerCase().split('/seqs/')[0] + '/'));
    return row;
}

exports.tick = function(game, valid, log, resolved) {
    if (done || Date.now() < next) return;
    try {
        if (!valid(game) || game.IsLoadingLevel) return;
        if (!file) {
            file = UE.KismetSystemLibrary.GetProjectDirectory().replace(/[\\/]+$/, '') + '/PBZModLoader/PBZBlink-branch-audit.json';
            const targets = paths.filter(p => !resolved.has(p.toLowerCase()));
            if (targets.length !== 40) throw Error('unexpected pending count ' + targets.length);
            if (UE.BlueprintPathsLibrary.FileExists(file)) {
                const out = $ref('');
                if (!UE.EasyCsv.LoadStringFromLocalFile(file, out)) throw Error('read failed');
                data = JSON.parse($unref(out).replace(/^\uFEFF/, ''));
            } else data = { nodes: nodes(targets), results: [] };
            const seen = new Set(data.results.map(r => r.path));
            todo = targets.filter(p => !seen.has(p));
            log('BranchAudit nodes=' + data.nodes.count + ' qte=' + data.nodes.qteRows + ' hits=' + data.nodes.found.length);
        }
        if (!todo.length) {
            const hits = new Map();
            for (const hit of data.nodes.found) {
                if (!hit.field || !levels.has(hit.map)) continue;
                const key = hit.path.toLowerCase();
                if (!hits.has(key)) hits.set(key,new Set());
                hits.get(key).add(hit.map);
            }
            for (const [key,maps] of hits) resolved.set(key,[...maps]);
            done = true;
            log('BranchAudit complete hits=' + hits.size);
            return;
        }
        const path = todo.shift();
        let row;
        try { row = inspect(path, valid); }
        catch (e) { row = { path, error: String(e) }; }
        data.results.push(row);
        if (!UE.EasyCsv.SaveStringToFileWithFullPath(JSON.stringify(data), file)) throw Error('write failed');
        next = Date.now() + 250;
    } catch (e) { done = true; log('BranchAudit stopped ' + e); }
};
