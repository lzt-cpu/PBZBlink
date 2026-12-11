'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');

const abilityPath = '/Game/PBZContent/Blueprint/Ability/Ability/GA_Player_Sense.GA_Player_Sense_C';
const bones = ['neck_01', 'neck_02', 'Head'];
const cutsceneBones = ['neck_01', 'Head'];
const cutscenePath = require('./head-motion-catalog').find(path => path.endsWith('/Seq016_cam03_Hun.Seq016_cam03_Hun'));
const bodyBones = ['root', 'pelvis', 'spine_01', 'spine_05', 'upperarm_l', 'upperarm_r', 'thigh_l', 'thigh_r'];
const sampleCount = 41;
let profile;
let cutsceneProfile;

function localDelta(base, sample) {
    const [x, y, z, w] = base;
    const [a, b, c, d] = sample;
    const result = [
        w * a - x * d - y * c + z * b,
        w * b + x * c - y * d - z * a,
        w * c - x * b + y * a - z * d,
        w * d + x * a + y * b + z * c,
    ];
    const length = Math.hypot(...result);
    return length > 0 ? result.map(value => value / length) : [0, 0, 0, 1];
}

function* values(array) {
    if (!array) return;
    for (let index = 0; index < array.Num(); index++) yield array.Get(index);
}

function* senseClips(timeline, isValid) {
    const actions = [timeline.Actions, ...Array.from(values(timeline.RoleLayers), role => role.Actions)];
    const seen = new Set();
    for (const list of actions) {
        for (const { Action } of values(list)) {
            if (!isValid(Action)) continue;
            const animation = Action.MontageToPlay ?? Action.Animation;
            if (!isValid(animation) || seen.has(animation)) continue;
            seen.add(animation);
            const actionRate = Action.PlayRate > 0 ? Action.PlayRate : 1;
            if (!animation.SlotAnimTracks?.Num()) {
                yield { clip: animation, start: 0, end: animation.GetPlayLength(), rate: actionRate };
                continue;
            }
            for (const slot of values(animation.SlotAnimTracks)) {
                for (const segment of values(slot.AnimTrack.AnimSegments)) {
                    if (!isValid(segment.AnimReference) || !(segment.AnimPlayRate > 0)) continue;
                    yield {
                        clip: segment.AnimReference, start: segment.AnimStartTime, end: segment.AnimEndTime,
                        rate: actionRate * segment.AnimPlayRate, slot: slot.SlotName, montage: animation.GetName(),
                    };
                }
            }
        }
    }
}

function readTurn({ clip, start, end, rate, slot, montage }, selectedBones = bones) {
    if (!(end > start && rate > 0)) return undefined;
    const sampleStep = (end - start) / (sampleCount - 1);
    const options = new UE.PBZAnimEvaluationOptions();
    options.bRetrieveAdditiveAsFullPose = true;
    const angles = [];
    const bonePeaks = selectedBones.map(() => 0);
    const tracks = [];
    const worldHead = [];
    let indices;
    let baseline;
    let bodyIndices;
    const bodyBaseline = new Map();
    const bodyMotion = new Map();
    for (let index = 0; index < sampleCount; index++) {
        const ref = $ref(new UE.PBZAnimPose());
        UE.PBZAnimationLibrary.GetAnimPoseAtTime(clip, start + index * sampleStep, options, ref);
        const { BoneNames, LocalSpacePoses, WorldSpacePoses } = $unref(ref);
        if (!indices) {
            const names = Array.from(values(BoneNames), name => name.toLowerCase());
            indices = selectedBones.map(name => names.indexOf(name.toLowerCase()));
            if (indices.some(bone => bone < 0)) return undefined;
            bodyIndices = bodyBones.map(name => ({ name, index: names.indexOf(name) })).filter(bone => bone.index >= 0);
        }
        const rotations = indices.map(bone => {
            const { X, Y, Z, W } = LocalSpacePoses.Get(bone).Rotation;
            return [X, Y, Z, W];
        });
        baseline ??= rotations;
        const worldRotation = WorldSpacePoses?.Get(indices[selectedBones.indexOf('Head')])?.Rotation;
        worldHead.push(worldRotation ? [worldRotation.X, worldRotation.Y, worldRotation.Z, worldRotation.W] : undefined);
        tracks.push(rotations.map((rotation, bone) => localDelta(baseline[bone], rotation)));
        const sampleAngles = rotations.map((rotation, bone) => {
            const dot = rotation.reduce((sum, value, axis) => sum + value * baseline[bone][axis], 0);
            return 2 * Math.acos(Math.min(1, Math.abs(dot)));
        });
        angles.push(Math.hypot(...sampleAngles));
        for (let bone = 0; bone < selectedBones.length; bone++) {
            bonePeaks[bone] = Math.max(bonePeaks[bone], sampleAngles[bone] * 180 / Math.PI);
        }
        for (const bone of bodyIndices) {
            const { Translation, Rotation } = LocalSpacePoses.Get(bone.index);
            if (index === 0) {
                bodyBaseline.set(bone.name, { X: Translation.X, Y: Translation.Y, Z: Translation.Z,
                    rotation: { X: Rotation.X, Y: Rotation.Y, Z: Rotation.Z, W: Rotation.W } });
                bodyMotion.set(bone.name, { degrees: 0, centimeters: 0 });
            }
            const base = bodyBaseline.get(bone.name);
            const motion = bodyMotion.get(bone.name);
            motion.degrees = Math.max(motion.degrees,
                2 * Math.acos(Math.min(1, Math.abs(Rotation.X * base.rotation.X + Rotation.Y * base.rotation.Y +
                    Rotation.Z * base.rotation.Z + Rotation.W * base.rotation.W))) * 180 / Math.PI);
            motion.centimeters = Math.max(motion.centimeters,
                Math.hypot(Translation.X - base.X, Translation.Y - base.Y, Translation.Z - base.Z));
        }
    }
    const maximum = Math.max(...angles);
    if (!Number.isFinite(maximum) || maximum < Math.PI / 45) return undefined;
    const firstPeak = angles.findIndex(angle => angle >= maximum * 0.95);
    const firstMotion = Math.max(0, angles.findIndex(angle => angle >= maximum * 0.08) - 1);
    if (firstPeak <= firstMotion + 1) return undefined;
    const origin = angles[firstMotion];
    const span = angles[firstPeak] - origin;
    let highest = 0;
    const curve = angles.slice(firstMotion, firstPeak + 1).map(angle => {
        highest = Math.max(highest, Math.min(1, (angle - origin) / span));
        return highest;
    });
    const fromWorld = worldHead[firstMotion];
    const toWorld = worldHead[firstPeak];
    const inverse = ([x, y, z, w]) => [-x, -y, -z, w];
    const yawDelta = fromWorld && toWorld ? localDelta(inverse(toWorld), inverse(fromWorld)) : undefined;
    const direction = yawDelta ? Math.sign(yawDelta[2] * yawDelta[3]) : 0;
    return { curve, durationMs: (firstPeak - firstMotion) * sampleStep * 1000 / rate, direction,
        angle: maximum * 180 / Math.PI, name: clip.GetName(), slot, montage, bodyMotion, bonePeaks, bones: selectedBones,
        tracks: tracks.slice(firstMotion, firstPeak + 1)
            .map(frame => frame.map((rotation, bone) => localDelta(tracks[firstMotion][bone], rotation))) };
}

exports.inspectCutsceneTurn = function inspectCutsceneTurn(clip, log) {
    const candidate = readTurn({ clip, start: 0, end: clip.GetPlayLength(), rate: 1 });
    if (!candidate) {
        log('cutscene head audit: ' + clip.GetName() + ', no usable turn interval in sampled poses');
        return;
    }
    const neck = bones.map((bone, index) => bone + '=' + candidate.bonePeaks[index].toFixed(1) + '°');
    const body = Array.from(candidate.bodyMotion, ([bone, motion]) =>
        bone + '=' + motion.degrees.toFixed(1) + '°/' + motion.centimeters.toFixed(1) + ' cm');
    log('cutscene head audit: ' + clip.GetName() + ', ' + Math.round(candidate.durationMs) +
        ' ms to first peak; ' + neck.join(', ') + '; body: ' + body.join(', '));
};

function exportTracks(source, log) {
    try {
        const path = UE.BlueprintPathsLibrary.ProjectSavedDir() + 'PBZBlink-' + source.name + '-HeadNeck.json';
        const data = JSON.stringify({
            source: source.name, montage: source.montage, space: 'bone-local rotation delta',
            quaternionOrder: 'xyzw', bones: source.bones, durationMs: source.durationMs,
            sourceYawDirection: source.direction, frames: source.tracks,
        }, null, 2);
        if (UE.EasyCsv.SaveStringToFileWithFullPath(data, path)) log('Head neck tracks exported: ' + path);
        else log('Head neck track export failed: ' + path);
    } catch (error) {
        log('Head neck track export: ' + error);
    }
}

exports.getCutsceneTurnReference = function getCutsceneTurnReference(isValid, log) {
    if (cutsceneProfile !== undefined) return cutsceneProfile;
    cutsceneProfile = null;
    try {
        const clip = cutscenePath ? UE.Object.Load(cutscenePath) : undefined;
        if (isValid(clip)) cutsceneProfile = readTurn({ clip, start: 0, end: clip.GetPlayLength(), rate: 1 }, cutsceneBones);
        if (cutsceneProfile) {
            log('Head turn reference 185: ' + cutsceneProfile.name + ', ' + cutsceneProfile.bones.join('/') +
                ', ' + Math.round(cutsceneProfile.durationMs) + ' ms to first peak');
            exportTracks(cutsceneProfile, log);
        } else log('Head turn reference 185: usable neck and head tracks unavailable');
    } catch (error) {
        log('Head turn reference 185: ' + error);
    }
    return cutsceneProfile;
};

exports.getSenseTurn = function getSenseTurn(isValid, log) {
    if (profile !== undefined) return profile;
    profile = null;
    try {
        const abilityClass = UE.Class.Load(abilityPath);
        const ability = isValid(abilityClass) ? UE.NewObject(abilityClass) : undefined;
        const timeline = isValid(ability) ? ability.SenseMontage : undefined;
        if (!isValid(timeline)) {
            log('Sense turn: GA_Player_Sense.SenseMontage unavailable');
            return profile;
        }
        for (const clip of senseClips(timeline, isValid)) {
            const candidate = readTurn(clip);
            if (candidate && (!profile || candidate.angle > profile.angle)) profile = candidate;
        }
        if (profile) {
            log('Sense turn: ' + profile.name + ', Head/neck_01/neck_02, ' +
                Math.round(profile.durationMs) + ' ms to first peak, ' + profile.angle.toFixed(1) + '° source motion' +
                (profile.slot ? ', original slot=' + profile.slot + ' (' + profile.montage + ')' : ''));
            const measured = Array.from(profile.bodyMotion, ([bone, motion]) =>
                bone + '=' + motion.degrees.toFixed(1) + '°/' + motion.centimeters.toFixed(1) + ' cm');
            log('Sense turn body motion: ' + (measured.join(', ') || 'no body bones in the pose sample'));
            if (profile.name === 'Hun_TanCe') exportTracks(profile, log);
        } else log('Sense turn: no usable head or neck motion in ' + timeline.GetName());
    } catch (error) {
        log('Sense turn source: ' + error);
    }
    return profile;
};

exports.senseProgress = function senseProgress(profile, elapsed) {
    const last = profile.curve.length - 1;
    const position = Math.min(last, elapsed / profile.durationMs * last);
    const index = Math.floor(position);
    if (index === last) return profile.curve[last];
    const from = profile.curve[index];
    return from + (profile.curve[index + 1] - from) * (position - index);
};

exports.sampleSenseRotations = function sampleSenseRotations(profile, yaw) {
    const strength = Math.min(1, Math.abs(yaw) / profile.angle);
    const last = profile.curve.length - 1;
    const right = profile.curve.findIndex(value => value >= strength);
    const end = right < 0 ? last : right;
    const start = Math.max(0, end - 1);
    const range = profile.curve[end] - profile.curve[start];
    const alpha = range > 0 ? (strength - profile.curve[start]) / range : 0;
    const mirror = profile.direction !== 0 && Math.sign(yaw) !== profile.direction;
    return profile.tracks[start].map((from, index) => {
        const to = profile.tracks[end][index];
        const dot = from.reduce((sum, component, axis) => sum + component * to[axis], 0);
        const rotation = from.map((component, axis) => component * (1 - alpha) + to[axis] * alpha * (dot < 0 ? -1 : 1));
        const length = Math.hypot(...rotation);
        return rotation.map((component, axis) => (mirror && axis < 3 ? -component : component) / length);
    });
};
