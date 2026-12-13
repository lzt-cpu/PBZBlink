'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const { seq134ClipNames } = require('./seq134-curve-bridge');

function range(value, min, max) {
    return Number.isFinite(value) && value >= min && value <= max;
}

function validate(clip) {
    if (clip === null) return;
    if (!clip || typeof clip.name !== 'string' || typeof clip.label !== 'string' ||
        !range(clip.position, 0, 1) || !range(clip.speed, 0.1, 4) ||
        !range(clip.idle?.in, 0, 2) || !range(clip.idle?.out, 0, 2)) throw Error('待机参数无效');
    if (clip.seq134 === true && seq134ClipNames.includes(clip.name) && !clip.extracted) return;
    const data = clip.extracted;
    if (!data || data.name !== clip.name || !/^\/Game\/[\w./-]+$/.test(data.path) ||
        data.path.includes('..') || !data.path.endsWith('.' + clip.name) ||
        !range(data.durationMs, 0.001, 3600000) || !Number.isFinite(data.startTick) ||
        !Number.isFinite(data.tickRate) || data.tickRate <= 0 ||
        !Array.isArray(data.channels) || !data.channels.length ||
        !data.channels.every(c => typeof c.n === 'string' && Array.isArray(c.t) && Array.isArray(c.v) &&
            c.t.length && c.t.length === c.v.length && c.t.every(Number.isFinite) && c.v.every(Number.isFinite)))
        throw Error('待机表情数据无效');
}

function snapshot(clip) {
    if (!clip) return null;
    const { name, label, position, speed, idle, extracted, seq134 } = clip;
    return { name, label, position, speed, idle: { in: idle.in, out: idle.out }, extracted, seq134: !!seq134 };
}

exports.createStore = function (state, log) {
    const file = UE.KismetSystemLibrary.GetProjectDirectory().replace(/[\\/]+$/, '') +
        '/PBZModLoader/PBZBlink-idle-face.json';
    let due = 0;
    let saved = null;
    try {
        if (UE.BlueprintPathsLibrary.FileExists(file)) {
            const out = $ref('');
            if (!UE.EasyCsv.LoadStringFromLocalFile(file, out)) throw Error('读取失败');
            const data = JSON.parse($unref(out).replace(/^\uFEFF/, ''));
            if (data.version !== 1 || !range(data.interval, 0, 120)) throw Error('配置版本或间隔无效');
            validate(data.clip);
            saved = snapshot(data.clip);
            state.interval = data.interval;
            state.clip = saved || undefined;
            log('idle face restored ' + (saved?.name || 'off') + ' interval=' + state.interval);
        }
    } catch (e) {
        state.warning = '本地待机配置读取失败，请重新设置';
        log('idle face load: ' + e);
    }
    function write(clip) {
        const json = JSON.stringify({ version: 1, interval: state.interval, clip });
        if (!UE.EasyCsv.SaveStringToFileWithFullPath(json, file)) throw Error('无法保存本地待机配置');
        saved = clip;
        due = 0;
        state.warning = '';
    }
    function flush(now = Infinity) {
        if (!due || now < due) return;
        due = 0;
        try { write(saved); }
        catch (e) {
            state.warning = '播放间隔保存失败';
            log('idle face save: ' + e);
        }
    }
    return {
        save(clip) {
            const data = snapshot(clip);
            validate(data);
            write(data);
        },
        interval(value) {
            if (state.interval === value || !range(value, 0, 120)) return;
            state.interval = value;
            due = Date.now() + 350;
        },
        flush,
    };
};
