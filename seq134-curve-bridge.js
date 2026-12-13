'use strict';

const UE = require('ue');
const { getGazeCarrier } = require('./face-graph');
const clips = {
    Seq134_cam01_Main: () => require('./seq134-cam01-data'),
    Seq134_cam02_Main: () => require('./seq134-cam02-data'),
    Seq134_cam06_Main: () => require('./seq134-cam06-data'),
    Seq134_cam07_Main: () => require('./seq134-cam07-data'),
    Seq134_cam08_Main_Control: () => require('./seq134-cam08-data'),
    Seq134_cam09_Main_Control: () => require('./seq134-cam09-data'),
    Seq134_cam13_Main_Control: () => require('./seq134-cam13-data'),
    Seq134_cam14_Main: () => require('./seq134-cam14-data'),
};
exports.seq134ClipNames = Object.keys(clips);
function durationOf(clip) {
    return clip.durationMs ?? 1000 * Math.max(...clip.channels.map(channel =>
        channel.t.length ? channel.t[channel.t.length - 1] : 0)) / clip.tickRate;
}

function* items(list) {
    if (list) for (let index = 0; index < list.Num(); index++) yield list.Get(index);
}

function* sequenceTracks(sequence) {
    const scene = sequence.MovieScene;
    yield* items(scene.Tracks);
    for (const binding of items(scene.ObjectBindings)) yield* items(binding.Tracks);
}

function findFaceTrack(sequence, isValid) {
    for (const track of sequenceTracks(sequence)) {
        if (!isValid(track) || !track.GetClass().GetName().includes('ControlRigParameterTrack')) continue;
        const rig = track.ControlRig;
        const names = [track.TrackName || track.GetName(), isValid(rig) ? rig.GetClass().GetName() : ''];
        for (const section of items(track.Sections)) {
            if (!isValid(section)) continue;
            if (isValid(section.ControlRig)) names.push(section.ControlRig.GetName());
            if (isValid(section.ControlRigClass)) names.push(section.ControlRigClass.GetName());
        }
        if (/hun_Face_ControlBoard_/i.test(names.join(' '))) return isValid(rig) ? rig : sectionRig(track, isValid);
    }
    return undefined;
}

function sectionRig(track, isValid) {
    for (const section of items(track.Sections)) {
        if (isValid(section?.ControlRig)) return section.ControlRig;
    }
    return undefined;
}

function channelGroup(name) {
    let match = name.match(/^(.*)\.(Translation|Rotation|Scale)\.([XYZ])$/);
    if (match) return { name: match[1], kind: 'Transform', component: `${match[2]}.${match[3]}` };
    match = name.match(/^(.*)\.([XY])$/);
    if (match) return { name: match[1], kind: 'Vector2D', component: match[2] };
    return { name, kind: 'Scalar', component: 'Value' };
}

function compileGroups(channels) {
    const groups = new Map();
    for (const channel of channels) {
        const part = channelGroup(channel.n);
        let group = groups.get(part.name);
        if (!group) {
            group = { name: part.name, kind: part.kind, channels: new Map() };
            groups.set(part.name, group);
        } else if (group.kind !== part.kind) {
            throw new Error(`conflicting channel kinds for ${part.name}`);
        }
        group.channels.set(part.component, channel);
    }
    return [...groups.values()];
}

function sample(channel, tick) {
    if (!channel) return undefined;
    const times = channel.t;
    if (!times.length) return undefined;
    if (tick <= times[0]) return channel.v[0];
    if (tick >= times[times.length - 1]) return channel.v[channel.v.length - 1];
    let low = 0;
    let high = times.length - 1;
    while (low + 1 < high) {
        const middle = (low + high) >> 1;
        if (times[middle] <= tick) low = middle;
        else high = middle;
    }
    const span = times[high] - times[low];
    const alpha = span > 0 ? (tick - times[low]) / span : 0;
    return channel.v[low] + (channel.v[high] - channel.v[low]) * alpha;
}

exports.createSeq134CurveBridge = function createSeq134CurveBridge(isValid, log, findFace) {
    let phase = 'idle';
    let readyAt = 0;
    let rig;
    let hierarchy;
    let groups;
    let expressionCurves;
    let unsupported = 0;
    let samples;
    let frame;
    let source;
    let face;
    let startedAt;
    let deadline;
    let nextReport;
    let clip;
    let durationMs;
    let frameCount;
    let baseline;
    const bakedSources = new Map();
    let blendIn = 0.2;
    let blendOut = 0.2;
    let idleBlend;
    let fadeEnd;

    function setBlendOut(seconds) {
        if (Number.isFinite(seconds)) blendOut = Math.round(Math.max(0, Math.min(2, seconds)) * 100) / 100;
        return blendOut;
    }

    function fadeOut(now) {
        if (phase === 'fading') return true;
        const seconds = idleBlend?.out ?? blendOut;
        if (!seconds || startedAt === undefined || !face?.isAlive() || !face.montageActive()) return false;
        face.fadeOutMontage(seconds);
        fadeEnd = now + seconds * 1000;
        phase = 'fading';
        paused = false;
        return true;
    }

    function setBlendIn(seconds) {
        if (Number.isFinite(seconds)) blendIn = Math.round(Math.max(0, Math.min(2, seconds)) * 100) / 100;
        return blendIn;
    }

    function initialize(now) {
        try {
            const camera = clip.name.split('_')[1];
            const sequence = UE.Object.Load(clip.path || '/Game/PBZContent/Sequencer/GenerateSequencer/Seq134/' +
                camera + '/' + clip.name + '.' + clip.name);
            if (!isValid(sequence) || !isValid(sequence.MovieScene)) throw new Error('sequence unavailable');
            const asset = findFaceTrack(sequence, isValid);
            if (!isValid(asset)) throw new Error('face ControlRig track unavailable');
            rig = UE.NewObject(asset.GetClass());
            if (!isValid(rig)) throw new Error('could not create face ControlRig runtime');
            rig.RequestConstruction?.();
            if (!rig.ExecuteEvent?.('Construction')) throw new Error('ControlRig construction failed');
            if (rig.IsInitRequired?.()) rig.RequestInit?.();
            if (!rig.ExecuteEvent?.('Forwards Solve')) throw new Error('ControlRig initialization solve failed');
            phase = 'initializing';
            readyAt = now + 1500;
            log(`${clip.name} ControlRig initializing: ${asset.GetClass().GetName()}`);
            return true;
        } catch (error) {
            phase = 'idle';
            log(`${clip.name} initialization failed: ${error}`);
            return false;
        }
    }

    function finalize(now) {
        hierarchy = rig.GetHierarchy?.();
        if (!isValid(hierarchy)) throw new Error('ControlRig hierarchy unavailable after initialization');
        const controls = new Map([...items(hierarchy.GetControlKeys(false))].map(key => [key.Name, key]));
        expressionCurves = [...items(hierarchy.GetCurveKeys())]
            .filter(key => /^CTRL_expressions_/i.test(key.Name));
        if (!expressionCurves.length) throw new Error('ControlRig produced no expression curves');
        groups = [];
        unsupported = 0;
        for (const group of compileGroups(clip.channels)) {
            const key = controls.get(group.name);
            if (!key) continue;
            const control = hierarchy.FindControl_ForBlueprintOnly(key);
            const type = control?.Settings?.ControlType;
            if (![UE.ERigControlType.Bool, UE.ERigControlType.Float, UE.ERigControlType.Integer,
                UE.ERigControlType.Vector2D].includes(type)) {
                unsupported++;
                continue;
            }
            groups.push({ ...group, key, type, value: new UE.RigControlValue() });
        }
        samples = expressionCurves.map(key => ({ key, values: [], peak: 0 }));
        frame = 0;
        phase = 'baking';
    }

    function applyControls(tick) {
        for (const group of groups) {
            const storage = group.value.FloatStorage;
            storage.bValid = true;
            if (group.kind === 'Scalar') {
                const value = sample(group.channels.get('Value'), tick);
                if (value === undefined) continue;
                storage.Float00 = Number(value);
            } else {
                const x = sample(group.channels.get('X'), tick);
                const y = sample(group.channels.get('Y'), tick);
                if (x === undefined && y === undefined) continue;
                storage.Float00 = Number(x ?? 0);
                storage.Float01 = Number(y ?? 0);
            }
            hierarchy.SetControlValue(group.key, group.value, UE.ERigControlValueType.Current, false, false);
        }
    }

    function bakeFrame() {
        applyControls((clip.startTick || 0) + clip.tickRate * durationMs * frame / (1000 * frameCount));
        if (!rig.ExecuteEvent?.('Forwards Solve')) throw new Error('face ControlRig solve failed');
        for (const sample of samples) {
            const raw = hierarchy.GetCurveValue(sample.key);
            const value = Number.isFinite(raw) ? raw : 0;
            sample.values.push(value);
            sample.peak = Math.max(sample.peak, Math.abs(value));
        }
        frame++;
    }

    function bakeMontage() {
        const carrier = getGazeCarrier(isValid, log);
        if (!carrier) throw new Error('native face slot carrier unavailable');
        const start = 0.34;
        const end = 0.54;
        const gazeName = /^CTRL_expressions_eyeLook(Left|Right|Up|Down)[LR]$/i;
        const active = samples.filter(sample => sample.peak > 0.0001 || gazeName.test(sample.key.Name));
        const eyes = [];
        if (!active.length) throw new Error('face ControlRig produced no active curves');
        const curves = UE.NewArray(UE.BuiltinName);
        const raw = new UE.RawCurveTracks();
        for (const { key, values } of active) {
            const direction = gazeName.exec(key.Name)?.[1];
            if (direction) eyes.push({ index: raw.FloatCurves.Num(), name: key.Name,
                axis: /up|down/i.test(direction) ? 1 : 0, sign: /left|up/i.test(direction) ? -1 : 1 });
            curves.Add(key.Name);
            const curve = new UE.FloatCurve();
            curve.CurveName = key.Name;
            const data = new UE.RichCurve();
            for (let i = 0; i < values.length; i++) {
                const value = values[i];
                if (i > 0 && i < frameCount && Math.abs(value - values[i - 1]) < 0.0001 &&
                    Math.abs(value - values[i + 1]) < 0.0001) continue;
                const point = new UE.RichCurveKey();
                point.Time = start + (end - start) * i / frameCount;
                point.Value = value;
                point.InterpMode = UE.ERichCurveInterpMode.RCIM_Linear;
                data.Keys.Add(point);
            }
            curve.FloatCurve = data;
            raw.FloatCurves.Add(curve);
        }
        log(clip.name + ' native slot baked ' + active.length + ' curves at 30 fps');
        const probe = active.sort((a, b) => b.peak - a.peak).slice(0, 3).map(sample => sample.key.Name);
        probe.push('CTRL_expressions_jawOpen');
        return {
            ...carrier, curves, start, end, syncFaceHair: true,
            get faceBlendIn() { return idleBlend?.in ?? blendIn; },
            playRate: (end - start) * 1000 / durationMs,
            probe, eyes, originalCurve: index => raw.FloatCurves.Get(index),
            configureMontage(montage) { montage.RawCurveData = raw; },
        };
    }

    let fraction = 0;
    let speed = 1;
    let paused = false;

    function setPaused(name, value) {
        if (phase === 'idle' || phase === 'fading' || clip.name !== name) throw new Error('请先播放所选表情');
        if (paused === value) return;
        if (startedAt !== undefined) {
            if (!face?.isAlive() || !face.montageActive()) throw new Error('表情播放已结束');
            face.pauseMontage(value);
        }
        paused = value;
    }

    function adjust(name, position, rate) {
        if (phase === 'idle' || phase === 'fading' || clip.name !== name) return false;
        if (position != null) fraction = Math.max(0, Math.min(0.999, position));
        if (rate != null) speed = Math.max(0.1, Math.min(4, rate));
        if (startedAt !== undefined && face?.isAlive() && face.montageActive()) {
            if (position != null) face.setMontagePosition(source.start + fraction * (source.end - source.start));
            if (rate != null) face.setMontageRate(source.playRate * speed);
        }
        return true;
    }

    function play(now, name, extracted, position = 0, rate = 1, blend) {
        idleBlend = blend;
        clip = extracted || clips[name]?.();
        if (!clip) throw new Error('找不到镜头数据');
        durationMs = durationOf(clip);
        if (!(durationMs > 0)) throw new Error('表情时长无效');
        frameCount = Math.ceil(durationMs * 0.03);
        source = bakedSources.get(name);
        startedAt = undefined;
        paused = false;
        if (source) {
            phase = 'ready';
        } else if (!initialize(now)) {
            throw new Error('主角面部 ControlRig 不可用');
        }
        adjust(name, position, rate);
    }

    let lastEyes, eyeTime;
    function trackEyes(now, target, speed) {
        if (startedAt === undefined || !face?.isAlive() || !face.montageActive()) return;
        if (!target && !lastEyes) return;
        if (target && lastEyes && now - eyeTime < 33) return;
        const weight = lastEyes ? 1 - Math.exp(-(now - eyeTime) * speed / 6500) : 1;
        const pose = target?.map((v, i) => lastEyes ? lastEyes[i] + (v - lastEyes[i]) * weight : v);
        if (pose && lastEyes && Math.hypot(pose[0]-lastEyes[0], pose[1]-lastEyes[1]) < 0.001) return;
        const tracks = face.montageCurves();
        for (const eye of source.eyes) {
            if (!pose) {
                tracks.Set(eye.index, source.originalCurve(eye.index));
                continue;
            }
            const curve = new UE.FloatCurve();
            curve.CurveName = eye.name;
            const data = new UE.RichCurve();
            const point = new UE.RichCurveKey();
            point.Time = source.start;
            point.Value = Math.max(0, pose[eye.axis] * eye.sign);
            data.Keys.Add(point);
            curve.FloatCurve = data;
            tracks.Set(eye.index, curve);
        }
        lastEyes = pose;
        eyeTime = now;
    }

    function stop() {
        lastEyes = undefined;
        idleBlend = undefined;
        phase = 'idle';
        paused = false;
        if (face) face.finish();
        face = undefined;
    }

    function update(now) {
        try {
            if (phase === 'idle') return false;
            if (phase === 'fading') return now < fadeEnd && face.isAlive();
            if (phase === 'initializing') {
                if (now < readyAt) return true;
                finalize(now);
            }
            if (phase === 'baking') {
                const limit = Math.min(frameCount + 1, frame + 8);
                while (frame < limit) bakeFrame();
                if (frame <= frameCount) return true;
                source = bakeMontage();
                bakedSources.set(clip.name, source);
                phase = 'ready';
            }
            if (!face) {
                face = findFace(source);
                if (!face) throw new Error('player face slot unavailable');
                deadline = now + 800;
            }
            if (startedAt === undefined) {
                if (!face.isAlive() || now >= deadline) throw new Error('player face slot preparation timed out');
                if (!face.prepare()) return true;
                baseline = face.readFacePose();
                face.apply(0);
                startedAt = now;
                adjust(clip.name, fraction, speed);
                if (paused) face.pauseMontage(true);
                nextReport = now + 300;
                return true;
            }
            if (!face.isAlive() || !(paused ? face.montageActive() : face.isPlaying())) return false;
            fraction = Math.max(0, (face.montagePosition() - source.start) / (source.end - source.start));
            if (fraction >= 1) { fraction = 1; return fadeOut(now); }
            if (paused) return true;
            if (now >= nextReport) {
                nextReport = now + 1000;
                const current = face.readFacePose();
                const changes = Object.entries(current).map(([name, value]) =>
                    name + '=' + (value - baseline[name]).toFixed(2));
                log(clip.name + ' player face: ' + source.probe.map(name =>
                    name + '=' + face.getCurveValue(name)?.toFixed(3)).join(', ') + ' | ' + changes.join(', '));
            }
            return true;
        } catch (error) {
            log(clip.name + ' native slot failed: ' + error);
            return false;
        }
    }

    return { play, update, stop, adjust, setPaused, trackEyes, isPaused: () => paused,
        fadeOut, isFading: () => phase === 'fading',
        setBlendOut, getBlendOut: () => blendOut,
        setBlendIn, getBlendIn: () => blendIn,
        duration: item => durationOf(item.extracted || clips[item.name]()),
        position: name => phase !== 'idle' && phase !== 'fading' && clip.name === name ? fraction : undefined,
        elapsed: () => phase === 'idle' || startedAt === undefined ? undefined : fraction * durationMs };
};
