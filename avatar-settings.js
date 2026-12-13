'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const clothes = ['upper', 'skirt', 'cape', 'scarf'];
const switches = ['brow', 'lash', 'hair', ...clothes];
const stages = ['', 'Health', 'Injured30', 'Injured60', 'Injured100'];
const keys = ['skinStage', 'stage', ...switches];

exports.createSettings = function (live, log) {
    const file = UE.KismetSystemLibrary.GetProjectDirectory().replace(/[\\/]+$/, '') +
        '/PBZModLoader/PBZBlink-avatar-lod.json';
    const defaults = { version: 1, level: null, headOnly: false, skinStage: '', stage: '' };
    for (const key of switches) defaults[key] = false;
    const state = { ...defaults };
    let warning = '';
    try {
        if (UE.BlueprintPathsLibrary.FileExists(file)) {
            const out = $ref('');
            if (!UE.EasyCsv.LoadStringFromLocalFile(file, out)) throw Error('读取失败');
            const data = JSON.parse($unref(out).replace(/^\uFEFF/, ''));
            if (data.version !== 1 || !stages.includes(data.stage) || !stages.includes(data.skinStage) ||
                !['headOnly', ...switches].every(key => typeof data[key] === 'boolean') ||
                !(data.level === null || (Number.isInteger(data.level) && data.level >= 0 && data.level < 256)))
                throw Error('配置内容无效');
            for (const key of Object.keys(defaults)) state[key] = data[key];
            log('avatar settings loaded');
        }
    } catch (e) {
        warning = '本地主角配置读取失败，已使用默认值';
        log('avatar settings load: ' + e);
    }
    function save() {
        try {
            if (!UE.EasyCsv.SaveStringToFileWithFullPath(JSON.stringify(state), file)) throw Error('写入失败');
            warning = '';
        } catch (e) {
            warning = '主角配置保存失败';
            log('avatar settings save: ' + e);
        }
    }

    // Keep user preferences separate from temporary cleanup during pawn changes and reloads.
    const pending = new Set();
    let retryAt = 0, failures = 0;
    function queue(now) {
        pending.clear();
        for (const key of keys) if (state[key]) pending.add(key);
        retryAt = now + 1000;
        failures = 0;
    }
    function apply(key, value) {
        if (key === 'stage') live.setStage(value);
        else if (key === 'skinStage') live.setSkinStage(value);
        else live.set(key, value);
    }
    function change(key, value) {
        apply(key, value);
        pending.delete(key);
        state[key] = value;
        save();
    }
    function restore(now) {
        if (!pending.size || now < retryAt) return;
        for (const key of pending) {
            try {
                apply(key, state[key]);
                pending.delete(key);
            } catch (e) {
                if (!failures) log('avatar settings waiting for ' + key + ': ' + e);
            }
        }
        if (pending.size) {
            failures++;
            retryAt = now + Math.min(30000, 1000 * 2 ** Math.min(failures, 5));
        } else log('avatar settings applied');
    }
    function reset(onlyClothes) {
        if (onlyClothes) live.resetClothes();
        else live.reset();
        for (const key of onlyClothes ? clothes : keys) {
            pending.delete(key);
            state[key] = defaults[key];
        }
        save();
    }
    return {
        state, queue, restore,
        notice: () => warning || (pending.size ? '等待应用外观设置（' + pending.size + ' 项）' : ''),
        setLod(level, headOnly) {
            state.level = level ?? null;
            state.headOnly = headOnly;
            save();
        },
        look: {
            stage: () => state.stage, skinStage: () => state.skinStage, has: key => state[key],
            set: change, setStage: value => change('stage', value), setSkinStage: value => change('skinStage', value),
            reset: () => reset(false), resetClothes: () => reset(true),
        },
    };
};
