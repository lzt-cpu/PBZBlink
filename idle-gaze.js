'use strict';

const UE = require('ue');
const { getGazeCarrier } = require('./face-graph');

const start = 0.34;
const end = 0.54;
const preparationTimeout = 500;
const tests = [
    { axis: 'left', names: ['LeftL', 'LeftR'] },
    { axis: 'right', names: ['RightL', 'RightR'] },
    { axis: 'up', names: ['UpL', 'UpR'] },
    { axis: 'down', names: ['DownL', 'DownR'] },
    { axis: 'left', names: ['OutL', 'InR'] },
    { axis: 'right', names: ['InL', 'OutR'] },
];

function makeSource(carrier, targets, sweep, hold, continuous = false) {
    const total = hold + 2 * sweep;
    const rate = (end - start) / total;
    const curves = UE.NewArray(UE.BuiltinName);
    const channels = targets.flatMap(({ names, amplitude, initial = 0, velocity = 0 }) => names.map(axis => ({ name: `CTRL_expressions_eyeLook${axis}`, amplitude, initial, velocity })));
    for (const { name } of channels) curves.Add(name);
    return {
        ...carrier, curves, start, end, playRate: rate,
        configureMontage(montage) {
            const raw = new UE.RawCurveTracks();
            const tracks = raw.FloatCurves;
            for (const { name, amplitude, initial, velocity } of channels) {
                const curve = new UE.FloatCurve();
                curve.CurveName = name;
                const values = new UE.RichCurve();
                const keys = [[start, initial], [start + sweep * rate, amplitude], [end - sweep * rate, amplitude], [end, continuous ? amplitude : 0]];
                for (const [index, [time, value]] of keys.entries()) {
                    const key = new UE.RichCurveKey();
                    key.Time = time;
                    key.Value = value;
                    key.InterpMode = continuous ? UE.ERichCurveInterpMode.RCIM_Cubic : UE.ERichCurveInterpMode.RCIM_Linear;
                    if (continuous) {
                        key.TangentMode = UE.ERichCurveTangentMode.RCTM_User;
                        key.ArriveTangent = 0;
                        key.LeaveTangent = index === 0 ? velocity / rate : 0;
                    }
                    values.Keys.Add(key);
                }
                curve.FloatCurve = values;
                tracks.Add(curve);
            }
            montage.RawCurveData = raw;
        },
    };
}

function trackingTarget(input, amplitudeScale) {
    if (!input) return undefined;
    const length = Math.hypot(input.x, input.y);
    if (length <= 0.035) return [0, 0];
    const power = Math.min(0.9, 0.5 * amplitudeScale * Math.min(1, (length - 0.035) / 0.965));
    return [-input.x / length * power, input.y / length * power];
}

function trackingSource(carrier, from, to, sweep, velocity) {
    const targets = tests.slice(0, 4).map(({ names }, index) => {
        const axis = Math.floor(index / 2);
        const sign = index % 2 ? 1 : -1;
        const initial = Math.max(0, sign * from[axis]);
        const amplitude = Math.max(0, sign * to[axis]);
        const rate = sign * velocity[axis];
        const delta = amplitude - initial;
        const validRate = Math.sign(rate) === Math.sign(delta) ? Math.sign(rate) * Math.min(Math.abs(rate), 3 * Math.abs(delta) / sweep) : 0;
        return { names, initial, amplitude, velocity: validRate };
    });
    return makeSource(carrier, targets, sweep, 8, true);
}

function trackingPose(job, elapsed) {
    const t = Math.min(1, elapsed / job.sweep);
    const position = [];
    const velocity = [];
    for (let axis = 0; axis < job.target.length; axis++) {
        const start = job.from[axis];
        const delta = job.target[axis] - start;
        const slope = job.velocity[axis];
        position.push(start + delta * t * t * (3 - 2 * t) + slope * job.sweep * t * (1 - t) ** 2);
        velocity.push(delta * (6 * t * (1 - t)) / job.sweep + slope * (1 - 4 * t + 3 * t * t));
    }
    return { position, velocity };
}

exports.createIdleGaze = function createIdleGaze(findFace, isValid, log) {
    let settings = { enabled: false, tracking: undefined, eyeContact: true, interval: 4, speed: 100, amplitude: 100 };
    let nextAt;
    let job;
    let lastDirection;
    let nextTest = 0;
    const verified = new Map();

    function reset() {
        const previous = job;
        job = undefined;
        nextAt = undefined;
        previous?.face.finish();
    }

    function applySettings(next) {
        if (!Number.isFinite(next.interval) || next.interval < 0.7 || next.interval > 30) throw new RangeError('视线切换间隔请输入 0.7–30 秒');
        if (!Number.isFinite(next.speed) || next.speed < 50 || next.speed > 200) throw new RangeError('扫视速度请输入 50–200%');
        if (!Number.isFinite(next.amplitude) || next.amplitude < 0 || next.amplitude > 200) throw new RangeError('扫视幅度请输入 0–200%');
        settings = next;
        if (!verified.size) nextTest = 0;
        reset();
    }

    function measure() {
        const actual = job.face.eyeRotations();
        for (let i = 0; i < actual.length; i++) {
            if (actual[i] && job.initial[i]) {
                const angle = UE.KismetMathLibrary.Quat_AngularDistance(actual[i], job.initial[i]) * 180 / Math.PI;
                job.peak = Math.max(job.peak, angle);
            }
        }
    }

    function tickTracking(now, input, amplitudeScale, previousPose, tracking) {
        const strength = tracking === 'camera' ? 1.3 : 1;
        const target = trackingTarget(input, amplitudeScale * strength);
        if (!target) { reset(); return; }
        if (job && (!job.face.isAlive() || (job.startedAt === undefined && now - job.requestedAt > preparationTimeout))) reset();
        const carrier = getGazeCarrier(isValid, log);
        if (!carrier) return;
        const sweep = 0.19 / (settings.speed / 100);
        if (!job) {
            if (!(target.some(Boolean) || previousPose?.some(Boolean)) || (nextAt !== undefined && now < nextAt)) return;
            const from = previousPose ?? [0, 0];
            const velocity = [0, 0];
            const face = findFace(trackingSource(carrier, from, target, sweep, velocity));
            if (face) {
                job = { face, from, target, sweep, velocity, tracking, requestedAt: now };
                log(`eye contact tracking: target=${target.map(value => value.toFixed(3)).join(',')}`);
            }
            else nextAt = now + 500;
            return;
        }
        job.tracking = tracking;
        if (job.startedAt === undefined) {
            if (job.face.prepare()) { job.face.apply(0); job.startedAt = now; }
            return;
        }
        const elapsed = (now - job.startedAt) / 1000;
        const changed = Math.hypot(target[0] - job.target[0], target[1] - job.target[1]) >= 0.012 ||
            (!target.some(Boolean) && job.target.some(Boolean));
        if (elapsed >= 0.05 && (changed || elapsed >= settings.interval)) {
            const pose = trackingPose(job, elapsed);
            const from = pose.position;
            const velocity = pose.velocity.map((rate, index) => {
                const delta = target[index] - from[index];
                return Math.sign(rate) === Math.sign(delta) ? Math.sign(rate) * Math.min(Math.abs(rate), 3 * Math.abs(delta) / sweep) : 0;
            });
            job.face.retarget(trackingSource(carrier, from, target, sweep, velocity));
            job = { face: job.face, from, target, sweep, velocity, tracking, requestedAt: now, startedAt: now };
            if (!changed) log(`eye contact tracking: refreshed after ${settings.interval}s`);
        } else if (elapsed >= job.sweep && !job.target.some(Boolean)) reset();
    }

    function tick(now, input, previousPose, tracking = settings.tracking) {
        if (job && Boolean(job.tracking) !== Boolean(tracking)) reset();
        if ((!settings.enabled && !tracking) || settings.amplitude === 0) return;
        const amplitudeScale = settings.amplitude / 100;
        if (tracking) { tickTracking(now, input, amplitudeScale, previousPose, tracking); return; }
        if (job) {
            if (!job.face.isAlive() || (job.startedAt === undefined && now - job.requestedAt > preparationTimeout)) reset();
            else if (job.startedAt === undefined) {
                if (job.face.prepare()) {
                    if (job.testing) job.initial = job.face.eyeRotations();
                    job.face.apply(0);
                    job.startedAt = now;
                }
            } else if (now >= job.startedAt + job.duration) {
                if (job.testing) {
                    log(`idle gaze result ${job.direction.names.join('/')}: eye rotation ${job.peak.toFixed(2)} deg`);
                    if (job.peak >= Math.max(0.05, Math.min(0.5, 0.5 * amplitudeScale))) verified.set(job.direction.axis, job.direction);
                    nextTest++;
                }
                reset();
            } else if (job.testing) measure();
            return;
        }
        while (nextTest < tests.length && verified.has(tests[nextTest].axis)) nextTest++;
        const testing = nextTest < tests.length;
        if (!testing && !verified.size) return;
        if (nextAt === undefined) nextAt = now + settings.interval * (650 + Math.random() * 800);
        if (now < nextAt) return;
        const carrier = getGazeCarrier(isValid, log);
        if (!carrier) return;
        const available = [...verified.values()];
        const alternates = available.filter(direction => direction.axis !== lastDirection);
        const preferred = (alternates.length ? alternates : available)
            .flatMap(direction => /left|right/.test(direction.axis) ? [direction, direction] : [direction]);
        const direction = testing ? tests[nextTest] : preferred[Math.floor(Math.random() * preferred.length)];
        const sweep = 0.045 / (settings.speed / 100);
        const hold = 0.21 + Math.random() * 0.31;
        const targets = [{ names: direction.names, amplitude: (0.16 + Math.random() * 0.12) * amplitudeScale }];
        const face = findFace(makeSource(carrier, targets, sweep, hold));
        if (face) {
            lastDirection = direction.axis;
            job = { face, direction, testing, requestedAt: now, duration: (hold + 2 * sweep) * 1000, peak: 0 };
        } else nextAt = now + 1000;
    }

    function sharedBlinkPose(now) {
        if ((job?.tracking !== 'camera' && job?.tracking !== 'contact') || job.startedAt === undefined || !job.face.isAlive()) return undefined;
        return trackingPose(job, (now - job.startedAt) / 1000).position;
    }

    function blinkWithTrackingPose(now, position) {
        if (!position) return undefined;
        const carrier = getGazeCarrier(isValid, log);
        if (!carrier) return undefined;
        const current = job;
        const velocity = [0, 0];
        const hold = trackingSource(carrier, position, position, current.sweep, velocity);
        const blink = current.face.blinkWhileTracking(hold);
        if (!blink) return undefined;
        let started = false;
        return {
            isAlive: () => current === job && current.face.isAlive(),
            prepare: () => true,
            apply() {
                blink.apply();
                if (!started) {
                    Object.assign(current, { from: position, target: position, velocity, startedAt: now });
                    started = true;
                }
            },
            finish: blink.finish,
        };
    }

    return { tick, reset, sharedBlinkPose, blinkWithTrackingPose, isActive: () => Boolean(job), getSettings: () => settings, applySettings };
};
