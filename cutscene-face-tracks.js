'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const protagonist = /(?:^|[\W_])hun(?:[\W_]|\d|$)|player[ _]base|renewal[ _]hun/i;
const facial = /lipsync|facelip|facial|(?:^|[\W_])(?:face|head)(?:[\W_]|\d|$)/i;
const packagePath = path => path.split('.')[0];
const normalized = path => packagePath(path).toLowerCase();
const guidKey = guid => guid && `${guid.A}:${guid.B}:${guid.C}:${guid.D}`;

function* items(array) {
    if (!array) return;
    for (let i = 0; i < array.Num(); i++) yield array.Get(i);
}

function sectionsForSequence(sequence, bodyPath, isValid, diagnostics) {
    const times = UE.MovieSceneSectionExtensions;
    if (!times?.GetStartFrameSeconds || !times.GetEndFrameSeconds) return [];
    const body = [];
    const faces = [];
    const visited = new Set();
    function inspect(current, origin, speed, rangeStart, rangeEnd, depth) {
        if (depth > 4 || visited.size >= 18 || !isValid(current)) return;
        const key = `${UE.KismetSystemLibrary.GetPathName(current)}@${origin}/${speed}`;
        if (visited.has(key)) return;
        visited.add(key);
        const scene = current.MovieScene;
        if (!isValid(scene) || !(scene.TickResolution.Numerator > 0)) return;
        const tick = scene.TickResolution.Denominator / scene.TickResolution.Numerator;
        const parents = new Map();
        const names = new Map();
        for (const item of items(scene.Possessables)) parents.set(guidKey(item.Guid), guidKey(item.ParentGuid));
        for (const item of items(scene.ObjectBindings)) names.set(guidKey(item.ObjectGuid), item.BindingName);
        function collect(tracks, bindingName, owner) {
            for (const track of items(tracks)) {
                if (!isValid(track)) continue;
                const kind = track.GetClass().GetName();
                if (kind.includes('SkeletalAnimationTrack')) {
                    for (const section of items(track.AnimationSections)) {
                        if (!isValid(section) || !section.IsActive()) continue;
                        const params = section.Params;
                        const animation = params.Animation;
                        if (!isValid(animation) || params.bReverse) continue;
                        const path = UE.KismetSystemLibrary.GetPathName(animation);
                        const start = origin + times.GetStartFrameSeconds(section) / speed;
                        const end = Math.min(rangeEnd, origin + times.GetEndFrameSeconds(section) / speed);
                        const rate = (section.PlayRate || 1) * speed;
                        const offset = ((params.StartFrameOffset?.Value || 0) + (params.FirstLoopStartFrameOffset?.Value || 0)) * tick;
                        const record = { path, start, end, rangeStart, rate, offset, length: animation.GetPlayLength() };
                        if (normalized(path) === bodyPath) body.push(record);
                        else if (facial.test(`${bindingName} ${path}`) && protagonist.test(`${bindingName} ${owner || ''} ${path}`)) faces.push(record);
                    }
                } else if (kind.includes('ControlRigParameterTrack')) {
                    const rig = track.ControlRig;
                    if (protagonist.test(`${bindingName} ${owner || ''}`) && /face|metahuman/i.test(`${track.TrackName} ${isValid(rig) ? rig.GetClass().GetName() : ''}`)) diagnostics.rigTracks++;
                } else if (/SubTrack|CinematicShotTrack/.test(kind)) {
                    for (const section of items(track.Sections)) {
                        if (!isValid(section) || !section.IsActive()) continue;
                        const child = section.GetSequence?.() || section.SubSequence;
                        const nestedScene = isValid(child) ? child.MovieScene : undefined;
                        if (!isValid(nestedScene) || !(nestedScene.TickResolution.Numerator > 0) || section.Parameters?.bCanLoop) continue;
                        const start = origin + times.GetStartFrameSeconds(section) / speed;
                        const end = origin + times.GetEndFrameSeconds(section) / speed;
                        const childSpeed = (section.timescale || 1) * speed;
                        const offset = (section.Parameters?.StartFrameOffset?.Value || 0) * nestedScene.TickResolution.Denominator / nestedScene.TickResolution.Numerator;
                        if (!(childSpeed > 0 && end > start)) continue;
                        inspect(child, start - offset / childSpeed, childSpeed, Math.max(rangeStart, start), Math.min(rangeEnd, end), depth + 1);
                    }
                }
            }
        }
        collect(scene.Tracks, '', '');
        for (const binding of items(scene.ObjectBindings)) {
            const owner = names.get(parents.get(guidKey(binding.ObjectGuid)));
            collect(binding.Tracks, binding.BindingName, owner);
        }
    }
    inspect(sequence, 0, 1, -Infinity, Infinity, 0);
    diagnostics.bodyTracks += body.length;
    diagnostics.faceTracks += faces.length;
    const matches = [];
    for (const base of body) {
        for (const face of faces) {
            const startAt = Math.max(base.start, face.start, base.rangeStart, face.rangeStart);
            const endAt = Math.min(base.end, face.end);
            if (!(endAt > startAt && base.rate > 0 && face.rate > 0)) continue;
            const start = base.offset + (startAt - base.start) * base.rate;
            const faceOffset = face.offset + (startAt - face.start) * face.rate;
            const rate = face.rate / base.rate;
            const end = Math.min(base.length, base.offset + (endAt - base.start) * base.rate, start + (face.length - faceOffset) / rate);
            if (start >= 0 && faceOffset >= 0 && end > start) matches.push({ path: face.path, start, end, faceOffset, rate });
        }
    }
    return matches;
}

exports.findFaceSections = function findFaceSections(path, duration, isValid, log) {
    const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
    if (!registry || registry.IsLoadingAssets()) return undefined;
    const bodyPackage = packagePath(path);
    const camera = bodyPackage.match(/^(.*\/cam[\w-]+)\//i)?.[1];
    const packages = new Set();
    const directFaces = new Set();
    const shot = bodyPackage.split('/').at(-1).replace(/[_-]hun$/i, '').toLowerCase();

    if (camera) {
        const entries = $ref(UE.NewArray(UE.AssetData));
        registry.GetAssetsByPath(camera, entries, true, true);
        for (const entry of items($unref(entries))) {
            if (entry.AssetClassPath.AssetName === 'LevelSequence') packages.add(entry.PackageName);
            if (entry.AssetClassPath.AssetName === 'AnimSequence' && entry.PackageName !== bodyPackage &&
                entry.AssetName.toLowerCase().includes(shot) && protagonist.test(entry.AssetName) && facial.test(entry.AssetName)) {
                directFaces.add(`${entry.PackageName}.${entry.AssetName}`);
            }
        }
    }
    const options = new UE.AssetRegistryDependencyOptions();
    options.bIncludeHardPackageReferences = true;
    options.bIncludeSoftPackageReferences = true;
    options.bIncludeGamePackageReferences = true;
    function addRefs(path) {
        const refs = $ref(UE.NewArray(UE.BuiltinName));
        registry.K2_GetReferencers(path, options, refs);
        for (const ref of items($unref(refs))) {
            if (/sequencer|\/seqs\/|cinematic|cutscene/i.test(ref)) packages.add(ref);
        }
    }
    addRefs(bodyPackage);
    for (const child of [...packages].slice(0, 6)) addRefs(child);

    const diagnostics = { sequences: 0, bodyTracks: 0, faceTracks: 0, rigTracks: 0 };
    let best = [];
    for (const path of packages) {
        if (diagnostics.sequences >= 8) break;
        const entries = $ref(UE.NewArray(UE.AssetData));
        registry.GetAssetsByPackageName(path, entries, true, false);
        for (const entry of items($unref(entries))) {
            if (entry.AssetClassPath.AssetName !== 'LevelSequence') continue;
            const sequence = UE.AssetRegistryHelpers.GetAsset(entry);
            if (!isValid(sequence)) continue;
            diagnostics.sequences++;
            const hits = sectionsForSequence(sequence, normalized(bodyPackage), isValid, diagnostics);
            if (hits.length > best.length) best = hits;
        }
    }
    if (!best.length && directFaces.size === 1) {
        best.push({ path: [...directFaces][0], start: 0, end: duration, faceOffset: 0, rate: 1 });
    }
    log?.(`cutscene face scan ${shot}: ${packages.size} candidates, ${diagnostics.sequences} sequences, ${diagnostics.bodyTracks} body, ${diagnostics.faceTracks} face, ${diagnostics.rigTracks} facial rigs, ${directFaces.size} same-shot assets, ${best.length} linked`);
    return best.sort((a, b) => a.start - b.start);
};
