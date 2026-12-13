'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const { faceTracks } = require('./seq134-face-export');

function extract(asset, isValid, log) {
    const sequence = UE.Object.Load(asset.path);
    if (!isValid(sequence) || !isValid(sequence.MovieScene)) throw new Error('无法加载镜头');
    const { tracks, tickRate } = faceTracks(sequence, isValid, msg => log(asset.name + ': ' + msg), true);
    const rate = tickRate.numerator / tickRate.denominator;
    if (!(rate > 0 && Number.isFinite(rate))) throw new Error('无效时间基准');
    let best;
    for (const track of tracks) for (const section of track.sections) {
        if (section.active === false) continue;
        const channels = [];
        let count = 0, first = Infinity, last = -Infinity;
        for (const { name, keys } of section.channels) {
            if (!/^CTRL_/i.test(name) || !keys.length || keys.some(k => typeof k.value === 'string')) continue;
            const t = keys.map(k => k.tick);
            const v = keys.map(k => Number(k.value));
            channels.push({ n: name, t, v });
            if (v.some(value => value !== v[0])) {
                count += t.length;
                first = Math.min(first, t[0]);
                last = Math.max(last, t[t.length - 1]);
            }
        }
        if (section.start != null) first = Math.max(first, section.start * rate);
        if (section.end != null) last = Math.min(last, section.end * rate);
        if (last > first && count > (best?.count || 0)) {
            best = { ...asset, channels, tickRate: rate, count, startTick: first, durationMs: 1000 * (last - first) / rate };
        }
    }
    return best;
}

exports.createFaceScan = function createFaceScan(isValid, log, scene) {
    const folder = scene.path.split('/Seqs/')[0];
    if (!folder.endsWith('/' + scene.name)) throw new Error('过场目录无效');
    const clips = [];
    let queue, next = 0;
    function advance(now) {
        if (now < next || queue?.length === 0) return;
        next = now + 120;
        try {
            if (!queue) {
                const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
                if (!registry || registry.IsLoadingAssets()) return;
                const out = $ref(UE.NewArray(UE.AssetData));
                registry.GetAssetsByPath(folder, out, true, true);
                const assets = $unref(out);
                queue = [];
                for (let i = 0; i < assets.Num(); i++) {
                    const { AssetName: name, PackageName: pkg, AssetClassPath } = assets.Get(i);
                    const camera = pkg.match(/\/cam(\d[^/]*)\//i)?.[1];
                    if (camera && AssetClassPath.AssetName === 'LevelSequence' && /_Main(?:_Control)?$/i.test(name)) {
                        queue.push({ name, camera, path: pkg + '.' + name });
                    }
                }
                queue.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
                log(scene.name + ' face candidates: ' + queue.length);
                return;
            }
            const asset = queue.shift();
            const extracted = extract(asset, isValid, log);
            if (!extracted) return;
            const suffix = clips.some(c => c.extracted.camera === asset.camera) ? ' · Control' : '';
            const label = scene.name + ' · 镜头' + asset.camera + suffix;
            clips.push({ name: asset.name, label, extracted });
            log(asset.name + ' Hun face: ' + extracted.channels.length + ' channels, ' + extracted.durationMs + ' ms');
        } catch (error) {
            if (!queue) queue = [];
            log(scene.name + ' face scan failed: ' + error);
        }
    }
    return { clips, advance, get done() { return queue?.length === 0; } };
};
