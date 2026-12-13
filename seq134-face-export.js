'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const folder = '/Game/PBZContent/Sequencer/GenerateSequencer/Seq134';
const faceRig = /^hun_Face_ControlBoard_/i;
const guid = value => value && [value.A, value.B, value.C, value.D].join(':');

function* items(list) {
    if (list) for (let i = 0; i < list.Num(); i++) yield list.Get(i);
}

function range(section) {
    const time = UE.MovieSceneSectionExtensions;
    return {
        start: time?.HasStartFrame?.(section) ? time.GetStartFrameSeconds(section) : null,
        end: time?.HasEndFrame?.(section) ? time.GetEndFrameSeconds(section) : null,
    };
}

function channelData(channel, isValid) {
    const name = channel.ChannelName;
    const keys = [];
    const reportedKeys = channel.GetNumKeys?.();
    const timeUnit = UE.ESequenceTimeUnit?.TickResolution ?? 1;
    for (const key of items(channel.GetKeys?.())) {
        if (!isValid(key) || !key.GetTime || !key.GetValue) continue;
        const { FrameNumber, SubFrame } = key.GetTime(timeUnit);
        const frame = FrameNumber?.Value;
        const value = key.GetValue();
        if (!Number.isFinite(frame) || !(Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string')) continue;
        keys.push({
            tick: frame + (SubFrame || 0),
            value,
            interpolation: key.GetInterpolationMode?.(),
            tangentMode: key.GetTangentMode?.(),
            tangentWeightMode: key.GetTangentWeightMode?.(),
            arriveTangent: key.GetArriveTangent?.(),
            leaveTangent: key.GetLeaveTangent?.(),
            arriveTangentWeight: key.GetArriveTangentWeight?.(),
            leaveTangentWeight: key.GetLeaveTangentWeight?.(),
        });
    }
    const hasDefault = channel.HasDefault?.();
    const defaultValue = hasDefault ? channel.GetDefault?.() : undefined;
    return {
        name, type: channel.GetClass().GetName(), reportedKeys, keys,
        defaultValue: Number.isFinite(defaultValue) || typeof defaultValue === 'boolean' ||
            typeof defaultValue === 'string' ? defaultValue : undefined,
        preInfinity: channel.GetPreInfinityExtrapolation?.(),
        postInfinity: channel.GetPostInfinityExtrapolation?.(),
    };
}

function array(list) {
    return list ? [...items(list)] : [];
}

function timeValue(time) {
    const frame = time?.FrameNumber?.Value ?? time?.Value;
    return Number.isFinite(frame) ? frame + (time?.SubFrame || 0) : undefined;
}

function scalarValue(value) {
    return value && typeof value === 'object' && 'Value' in value ? value.Value : value;
}

function rawCurveData(name, type, curve, isValid) {
    if (!curve) return undefined;
    const times = array(curve.Times);
    const values = array(curve.Values);
    const keys = [];
    for (let index = 0; index < Math.min(times.length, values.length); index++) {
        const tick = timeValue(times[index]);
        const valueInfo = values[index];
        const value = scalarValue(valueInfo);
        if (!Number.isFinite(tick) || !(Number.isFinite(value) || typeof value === 'boolean' || typeof value === 'string')) continue;
        const tangent = valueInfo?.Tangent;
        keys.push({
            tick, value,
            interpolation: valueInfo?.InterpMode,
            tangentMode: valueInfo?.TangentMode,
            arriveTangent: tangent?.ArriveTangent,
            leaveTangent: tangent?.LeaveTangent,
        });
    }
    const defaultValue = scalarValue(curve.DefaultValue);
    return {
        name,
        type,
        reportedKeys: curve.Times?.Num?.() ?? keys.length,
        keys,
        defaultValue: Number.isFinite(defaultValue) || typeof defaultValue === 'boolean' ||
            typeof defaultValue === 'string' ? defaultValue : undefined,
        preInfinity: curve.PreInfinityExtrap,
        postInfinity: curve.PostInfinityExtrap,
    };
}

function parameterCurveData(section, isValid) {
    const channels = [];
    const add = (name, type, curve) => {
        const data = rawCurveData(name, type, curve, isValid);
        if (data) channels.push(data);
    };
    for (const parameter of array(section.BoolParameterNamesAndCurves)) {
        add(parameter.ParameterName, 'Bool', parameter.ParameterCurve);
    }
    for (const parameter of array(section.ScalarParameterNamesAndCurves)) {
        add(parameter.ParameterName, 'Float', parameter.ParameterCurve);
    }
    for (const parameter of array(section.Vector2DParameterNamesAndCurves)) {
        const name = parameter.ParameterName;
        add(`${name}.X`, 'Float', parameter.XCurve);
        add(`${name}.Y`, 'Float', parameter.YCurve);
    }
    for (const parameter of array(section.VectorParameterNamesAndCurves)) {
        const name = parameter.ParameterName;
        add(`${name}.X`, 'Float', parameter.XCurve);
        add(`${name}.Y`, 'Float', parameter.YCurve);
        add(`${name}.Z`, 'Float', parameter.ZCurve);
    }
    for (const parameter of array(section.ColorParameterNamesAndCurves)) {
        const name = parameter.ParameterName;
        add(`${name}.R`, 'Float', parameter.RedCurve);
        add(`${name}.G`, 'Float', parameter.GreenCurve);
        add(`${name}.B`, 'Float', parameter.BlueCurve);
        add(`${name}.A`, 'Float', parameter.AlphaCurve);
    }
    for (const parameter of array(section.TransformParameterNamesAndCurves)) {
        const name = parameter.ParameterName;
        for (const [index, component] of ['X', 'Y', 'Z'].entries()) {
            add(`${name}.Translation.${component}`, 'Float', parameter.Translation?.Get?.(index));
            add(`${name}.Rotation.${component}`, 'Float', parameter.Rotation?.Get?.(index));
            add(`${name}.Scale.${component}`, 'Float', parameter.Scale?.Get?.(index));
        }
    }
    return channels;
}

function readChannels(section, isValid, note) {
    const api = UE.MovieSceneSectionExtensions;
    const channels = [];
    const errors = new Set();
    function read(channel) {
        if (!isValid(channel)) return;
        try { channels.push(channelData(channel, isValid)); }
        catch (error) { errors.add(String(error)); }
    }
    function readList(getList) {
        try {
            for (const channel of items(getList())) read(channel);
        } catch (error) { errors.add(String(error)); }
    }
    readList(() => api.GetAllChannels(section));
    if (!channels.length && api?.GetChannelsByType) {
        for (const type of ['Float', 'Double', 'Bool', 'Integer', 'Byte']) {
            readList(() => {
                const channelClass = UE['MovieSceneScripting' + type + 'Channel']?.StaticClass?.();
                return channelClass && api.GetChannelsByType(section, channelClass);
            });
        }
    }
    if (!channels.length && api?.GetChannel) {
        const names = new Set();
        for (const param of items(section.ScalarParameterNamesAndCurves)) {
            if (param.ParameterName) names.add(param.ParameterName);
        }
        for (const name of names) {
            try { read(api.GetChannel(section, name)); }
            catch (error) { errors.add(String(error)); break; }
        }
    }
    const seen = new Set(channels.map(channel => channel.name));
    try {
        for (const channel of parameterCurveData(section, isValid)) {
            if (seen.has(channel.name)) continue;
            seen.add(channel.name);
            channels.push(channel);
        }
    } catch (error) { errors.add(String(error)); }
    for (const error of errors) note(error);
    return channels;
}

function faceTracks(sequence, isValid, note, preferRaw = false) {
    const scene = sequence.MovieScene;
    const bindings = [...items(scene.ObjectBindings)];
    const names = new Map(bindings.map(binding => [guid(binding.ObjectGuid), binding.BindingName]));
    const parents = new Map([...items(scene.Possessables)].map(item => [guid(item.Guid), guid(item.ParentGuid)]));
    const tracks = [];
    function collect(source, binding) {
        for (const track of items(source)) {
            if (!isValid(track) || !track.GetClass().GetName().includes('ControlRigParameterTrack')) continue;
            const rig = isValid(track.ControlRig) ? track.ControlRig.GetClass().GetName() : '';
            if (!faceRig.test(rig)) continue;
            const sections = [];
            for (const section of items(track.Sections)) {
                if (!isValid(section)) continue;
                let channels;
                if (preferRaw) {
                    try { channels = parameterCurveData(section, isValid); }
                    catch (error) { note(String(error)); }
                }
                if (!channels?.some(channel => channel.keys.length > 1)) channels = readChannels(section, isValid, note);
                if (!channels.length) note('no channels by enumeration, type or control name');
                else if (channels.some(channel => channel.reportedKeys > channel.keys.length)) note('one or more channels have unreadable keys');
                sections.push({
                    ...range(section), active: section.IsActive?.(), row: section.GetRowIndex?.(),
                    blendType: section.GetBlendType?.(), channels,
                });
            }
            tracks.push({ binding, name: track.TrackName || track.GetName(), rig, sections });
        }
    }
    collect(scene.Tracks, '');
    for (const binding of bindings) {
        const owner = names.get(parents.get(guid(binding.ObjectGuid)));
        collect(binding.Tracks, [owner, binding.BindingName].filter(Boolean).join('/'));
    }
    const rate = scene.TickResolution;
    return { tickRate: { numerator: rate.Numerator, denominator: rate.Denominator }, tracks };
}

exports.faceTracks = faceTracks;

function shotRanges(sequence, isValid) {
    const shots = [];
    for (const track of items(sequence.MovieScene.Tracks)) {
        if (!isValid(track) || !/SubTrack|CinematicShotTrack/.test(track.GetClass().GetName())) continue;
        for (const section of items(track.Sections)) {
            if (!isValid(section) || section.IsActive?.() === false) continue;
            const child = section.GetSequence?.() || section.SubSequence;
            if (!isValid(child) || !/^cam\d/i.test(child.GetName())) continue;
            shots.push({ name: child.GetName(), ...range(section),
                startOffset: section.Parameters?.StartFrameOffset?.Value, timeScale: section.timescale });
        }
    }
    return shots;
}

exports.createSeq134FaceExport = function createSeq134FaceExport(isValid, log) {
    let queue;
    let nextAt = 0;
    let written = 0;
    const result = { format: 1, scene: 'Seq134', character: 'Hun', shots: [], sequences: [], issues: [] };
    const outputPath = () => UE.KismetSystemLibrary.GetProjectDirectory().replace(/[\\/]+$/, '') +
        '/PBZModLoader/Seq134-Hun-Face.json';

    return function tick(now) {
        if (now < nextAt || queue?.length === 0) return;
        nextAt = now + 250;
        try {
            if (!queue) {
                const path = outputPath();
                if (UE.BlueprintPathsLibrary?.FileExists?.(path)) {
                    queue = [];
                    log('Seq134 face export already exists: ' + path);
                    return;
                }
                const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
                if (!registry || registry.IsLoadingAssets()) return;
                const out = $ref(UE.NewArray(UE.AssetData));
                registry.GetAssetsByPath(folder, out, true, true);
                queue = [...items($unref(out))].filter(asset => asset.AssetClassPath.AssetName === 'LevelSequence' &&
                    /^(?:Seq134|Seq134_cam\d+(?:-\d+)?_Main(?:_Control)?)$/i.test(asset.AssetName))
                    .map(({ AssetName, PackageName }) => ({ name: AssetName, path: PackageName + '.' + AssetName }));
                log('Seq134 face export queued: ' + queue.length);
                if (!queue.length) log('Seq134 face export did not find any sequences');
                return;
            }
            const item = queue.shift();
            const note = message => result.issues.push({ sequence: item.name, message });
            try {
                const sequence = UE.Object.Load(item.path);
                if (!isValid(sequence) || !isValid(sequence.MovieScene)) throw new Error('sequence unavailable');
                if (item.name === 'Seq134') result.shots = shotRanges(sequence, isValid);
                else {
                    const data = faceTracks(sequence, isValid, note);
                    const keyCount = data.tracks.reduce((total, track) => total + track.sections.reduce((sum, section) =>
                        sum + section.channels.reduce((count, channel) => count + channel.keys.length, 0), 0), 0);
                    if (data.tracks.length) {
                        written += keyCount;
                        result.sequences.push({ ...item, ...data, keyCount });
                        log('Seq134 face export ' + item.name + ': ' + keyCount + ' keys');
                    }
                }
            } catch (error) { note(String(error)); }
            if (!queue.length) {
                if (!written) {
                    const reasons = [...new Set(result.issues.map(issue => issue.message))];
                    log('Seq134 face export could not read any keys. ' + (reasons.join(' / ') || 'No keyed face tracks.'));
                    return;
                }
                const path = outputPath();
                if (!UE.EasyCsv?.SaveStringToFileWithFullPath?.(JSON.stringify(result), path)) {
                    throw new Error('could not write ' + path);
                }
                log('Seq134 face export saved ' + written + ' keys in ' + result.sequences.length + ' sequences, ' +
                    result.issues.length + ' issues: ' + path);
            }
        } catch (error) {
            queue = [];
            log('Seq134 face export failed: ' + error);
        }
    };
};
