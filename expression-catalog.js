'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const { getDialogueIndex, findDialogueLine, isDialogueAudioAllowed } = require('./dialogue');
const { seq134ClipNames } = require('./seq134-curve-bridge');
const eventKey = name => String(name || '').trim().replace(/["']$/g, '').split(/[/.]/).at(-1).replace(/^Play_/i, '').toLowerCase();

const guests = [
    ['左殇', /左[殇殤]|zuo[ _-]?shang/i],
    ['魔渊', /魔[渊淵天]|mo[ _-]?(?:yuan|tian)/i],
    ['沐小葵', /沐小葵|mu[ _-]?xiao[ _-]?kui|(?:^|[\W_])mxk(?:[\W_]|\d|$)/i],
    ['忠叔', /忠叔|zhong[ _-]?shu/i],
];
const sequenceActors = [
    ['沐小葵', ['BP_Seq_MuXiaoKui', 'BP_Seq_MuXiaoKui_P2']],
    ['忠叔', ['BP_Seq_ZhongShu']],
];
exports.expressionGroups = ['主角', ...guests.map(([name]) => name)];

function guestGroup(...values) {
    for (const value of values) {
        if (!value) continue;
        const guest = guests.find(([, pattern]) => pattern.test(value));
        if (guest) return guest[0];
    }
    return undefined;
}

function characterGroup(speaker, inferred) {
    const name = String(speaker || '').trim().replace(/^"|"$/g, '');
    return guestGroup(name) || (/^(?:魂|hun|主角|player|character_main_1)$/i.test(name) ? '主角' : undefined) ||
        (name && !/^(?:none|null|unknown|无|\d+)$/i.test(name) ? name : inferred) || '未识别角色';
}

let catalog;
let voiceCatalog;
const sequenceVoiceCache = new Map();

function* items(array) {
    if (!array) return;
    for (let i = 0; i < array.Num(); i++) yield array.Get(i);
}

function getSequenceVoices(group, actors, isValid, log) {
    if (sequenceVoiceCache.has(group)) return sequenceVoiceCache.get(group);
    const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
    if (!registry || registry.IsLoadingAssets()) return [];
    const options = new UE.AssetRegistryDependencyOptions();
    options.bIncludeHardPackageReferences = true;
    options.bIncludeSoftPackageReferences = true;
    options.bIncludeGamePackageReferences = true;
    const packages = new Set();
    for (const actor of actors) {
        const out = $ref(UE.NewArray(UE.BuiltinName));
        registry.K2_GetReferencers(`/HuaShira/Animation/Seqs/ActorForSeqs/${actor}`, options, out);
        for (const name of items($unref(out))) packages.add(name);
    }
    const voices = new Map();
    let inspected = 0;
    for (const packageName of packages) {
        if (inspected >= 12) break;
        const data = $ref(UE.NewArray(UE.AssetData));
        registry.GetAssetsByPackageName(packageName, data, true, false);
        for (const asset of items($unref(data))) {
            if (asset.AssetClassPath.AssetName !== 'LevelSequence') continue;
            inspected++;
            const sequence = UE.AssetRegistryHelpers.GetAsset(asset);
            const scene = isValid(sequence) ? sequence.MovieScene : undefined;
            if (!isValid(scene)) continue;
            for (const binding of items(scene.ObjectBindings)) {
                if (guestGroup(binding.BindingName) !== group) continue;
                for (const track of items(binding.Tracks)) {
                    if (!isValid(track) || !track.GetClass().GetName().includes('AkAudioEventTrack')) continue;
                    for (const section of items(track.Sections)) {
                        const event = isValid(section) ? section.Event : undefined;
                        if (!isValid(event)) continue;
                        const name = event.GetName();
                        if (!/(?:^|[\W_])(?:dlg|dialogue|voice|vo)(?:[\W_]|\d|$)/i.test(name)) continue;
                        if (/(?:^|[\W_])(?:stop|sfx|battle|attack|hit|footstep|music)(?:[\W_]|$)/i.test(name)) continue;
                        const eventPath = UE.KismetSystemLibrary.GetPathName(event);
                        if (/\/(?:English|en(?:[-_](?:US|GB))?)\//i.test(eventPath)) continue;
                        voices.set(eventPath, { name, group, eventPath });
                    }
                }
            }
        }
    }
    log(`${group}过场探查：${packages.size} 个引用资源，检查 ${inspected} 段过场，匹配 ${voices.size} 条语音`);
    const result = [...voices.values()];
    sequenceVoiceCache.set(group, result);
    return result;
}

function getVoiceCatalog() {
    if (voiceCatalog) return voiceCatalog;
    const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
    if (!registry || registry.IsLoadingAssets()) return { all: new Map(), dialogueVoices: [] };
    const type = new UE.TopLevelAssetPath();
    type.PackageName = '/Script/AkAudio';
    type.AssetName = 'AkAudioEvent';
    const out = $ref(UE.NewArray(UE.AssetData));
    registry.GetAssetsByClass(type, out, false);
    const assets = $unref(out);
    const all = new Map();
    const dialogueVoices = [];
    for (let i = 0; i < assets.Num(); i++) {
        const { PackageName: folder, AssetName: name } = assets.Get(i);
        const group = guestGroup(name, folder);
        if (/(?:^|[\W_])(?:stop|sfx|battle|attack|hit|footstep|music)(?:[\W_]|$)/i.test(name)) continue;
        if (/\/(?:English|en(?:[-_](?:US|GB))?)\//i.test(folder)) continue;
        const voice = { name, group, eventPath: `${folder}.${name}` };
        const key = eventKey(name);
        if (!all.has(key)) all.set(key, []);
        all.get(key).push(voice);
        if (/(?:^|[\W_])(?:dlg|dialogue|voice|vo|bark)(?:[\W_]|\d|$)/i.test(folder)) dialogueVoices.push(voice);
    }
    dialogueVoices.sort((a, b) => a.eventPath.localeCompare(b.eventPath, undefined, { numeric: true }));
    if (all.size) voiceCatalog = { all, dialogueVoices };
    return { all, dialogueVoices };
}

function getCatalog() {
    if (catalog) return catalog;
    const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
    if (!registry || registry.IsLoadingAssets()) return [];
    const type = new UE.TopLevelAssetPath();
    type.PackageName = '/Script/Engine';
    type.AssetName = 'AnimSequence';
    const out = $ref(UE.NewArray(UE.AssetData));
    registry.GetAssetsByClass(type, out, false);
    const entries = $unref(out);
    const clips = [];
    for (let i = 0; i < entries.Num(); i++) {
        const { PackageName: folder, AssetName: name } = entries.Get(i);
        const namedForHun = /(?:^|[\W_])hun(?:[\W_]|\d|$)|\bhunface\b|\bfacehun\b/i.test(folder);
        const namedGuest = guestGroup(name, folder);
        const facialClip = /lipsync|facelip|facial|hunface|facehun|(?:^|[\W_])(?:face|expression)(?:[\W_]|\d|$)/i.test(folder) ||
            (namedGuest && /face/i.test(name));
        if (!facialClip) continue;
        if (/\/(?:English|en(?:[-_](?:US|GB))?)\//i.test(folder)) continue;
        const language = folder.match(/\/(Chinese|Japanese)\//i)?.[1]?.toLowerCase();
        clips.push({ path: `${folder}.${name}`, name, language, namedForHun, namedGuest });
    }
    clips.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.path.localeCompare(b.path));
    if (clips.length) catalog = clips;
    return clips;
}

exports.getExpressions = function getExpressions(isValid, log) {
    let dialogue;
    try { dialogue = getDialogueIndex(isValid); }
    catch (error) { log(`expression titles: ${error}`); }
    const choices = seq134ClipNames.map(name => ({ name, group: 'Seq134 面部', seq134: true, line: {} }));
    const represented = new Set();
    const { all, dialogueVoices } = getVoiceCatalog();
    const culture = UE.AkGameplayStatics.GetCurrentAudioCulture();
    function findVoice(clip) {
        if (!isDialogueAudioAllowed(clip.path, culture)) return undefined;
        if (clip.line?.eventPath && isDialogueAudioAllowed(clip.line.eventPath, culture)) return clip.line.eventPath;
        for (const name of [clip.line?.audioName, clip.name]) {
            const candidates = all.get(eventKey(name));
            const voice = candidates?.find(item => isDialogueAudioAllowed(item.eventPath, culture));
            if (voice) return voice.eventPath;
        }
        return undefined;
    }
    for (const clip of getCatalog()) {
        const line = findDialogueLine(dialogue, clip.path);
        const group = characterGroup(line?.speaker, clip.namedGuest || (clip.namedForHun ? '主角' : undefined));
        const eventPath = findVoice({ ...clip, line });
        if (line && (eventPath || !line.audioName)) represented.add(line);
        choices.push({ ...clip, line: { ...line, eventPath }, group });
    }
    for (const line of new Set(dialogue?.values())) {
        if (represented.has(line)) continue;
        const group = characterGroup(line.speaker, guestGroup(line.key, line.audioName));
        const name = line.key || line.audioName;
        if ((!line.text && !line.audioName) || !name) continue;
        if (group === '未识别角色' && !line.audioName && !/^(?:dlg|dialogue|vo)[-_\d]/i.test(name)) continue;
        const eventPath = findVoice({ name, line });
        choices.push({ name, line: { ...line, eventPath }, group });
        represented.add(line);
    }
    const voiceKey = (group, name) => `${group}/${name.replace(/^Play_/i, '').toLowerCase()}`;
    const indexedChoices = new Map(choices.map(clip => [voiceKey(clip.group, clip.name), clip]));
    const representedEvents = new Set(choices.map(clip => clip.line?.eventPath).filter(Boolean));
    const voiceNames = new Set();
    const voices = dialogueVoices.slice();
    for (const [group, actors] of sequenceActors) {
        if (choices.some(clip => clip.group === group) || voices.some(voice => voice.group === group)) continue;
        try { voices.push(...getSequenceVoices(group, actors, isValid, log)); }
        catch (error) {
            sequenceVoiceCache.set(group, []);
            log(`${group}过场探查失败 ${error}`);
        }
    }
    for (const voice of voices) {
        const line = findDialogueLine(dialogue, voice.eventPath);
        const namedForHun = /(?:^|[\W_])hun(?:[\W_]|\d|$)/i.test(voice.name);
        const group = characterGroup(line?.speaker, voice.group || (namedForHun ? '主角' : undefined));
        const key = voiceKey(group, voice.name);
        if (voiceNames.has(key)) continue;
        voiceNames.add(key);
        const existing = indexedChoices.get(key);
        if (existing && !existing.line?.eventPath && isDialogueAudioAllowed(existing.path || voice.eventPath, culture) &&
            isDialogueAudioAllowed(voice.eventPath, culture)) {
            existing.line = { ...line, ...existing.line, key: voice.name, eventPath: voice.eventPath };
        } else if (!existing && !representedEvents.has(voice.eventPath) && (!line || !represented.has(line))) {
            choices.push({ name: voice.name, line: { ...line, key: voice.name, eventPath: voice.eventPath }, group });
        }
    }
    return choices.map((clip, index) => {
        const subtitle = (clip.line?.text || '').replace(/<[^>]*>/g, '').replace(/\\[nr]|\s+/g, ' ').trim();
        const characters = Array.from(subtitle);
        const preview = characters.length > 22 ? `${characters.slice(0, 22).join('')}…` : subtitle;
        const title = clip.seq134 ? `镜头${clip.name.slice(10, 12)}` : /[\u3400-\u9fff]/u.test(preview) ? `「${preview}」` : clip.name;
        const language = clip.language === 'japanese' ? ' · 日语' : clip.language === 'chinese' ? ' · 中文' : '';
        const number = String(index + 1).padStart(3, '0');
        const format = clip.seq134 ? '' : clip.path ? language : ' · 台词';
        const hasVoice = Boolean(clip.line?.eventPath && isDialogueAudioAllowed(clip.path || clip.line.eventPath, culture));
        return { ...clip, hasVoice, label: `${number} ${clip.group} · ${title}${format}`, searchText: `${clip.name} ${subtitle} ${clip.group}` };
    });
};
