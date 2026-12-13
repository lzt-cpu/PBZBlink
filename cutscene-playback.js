'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const { loadExpression } = require('./face-graph');
const { findFaceSections } = require('./cutscene-face-tracks');
const { inspectCutsceneTurn } = require('./sense-turn');
const { getReplayMusicCues, inspectReplayAudioTracks } = require('./dialogue');
const catalog = require('./head-motion-catalog');

const group = '主角过场动画（含头部动作）';
const faceGroup = '主角过场表情';
exports.cutsceneGroup = group;
exports.cutsceneFaceGroup = faceGroup;

const generatedSequences = '/Game/PBZContent/Sequencer/GenerateSequencer';
const seq134Path = generatedSequences + '/Seq134/Seqs/Seq134.Seq134';
exports.seq134Path = seq134Path;
let fullCutscenes;

exports.getFullCutscenes = function getFullCutscenes(isValid, log) {
    if (fullCutscenes) {
        if (storyIndex) for (const clip of fullCutscenes) {
            if (clip.baseLabel != null) clip.label = clip.baseLabel + mapRecordLabel(clip, storyIndex);
        }
        return fullCutscenes;
    }
    const known = { name: 'Seq134', path: seq134Path, label: 'Seq134 · 新的约定', preferredMap: duanhunMap };
    const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
    if (!registry || registry.IsLoadingAssets()) return [known];
    const out = $ref(UE.NewArray(UE.AssetData));
    registry.GetAssetsByPath(generatedSequences, out, true, true);
    const entries = $unref(out);
    const roots = new Map();
    const controlScenes = new Map();
    const hunScenes = new Set();
    for (let i = 0; i < entries.Num(); i++) {
        const { PackageName: pkg, AssetName: name, AssetClassPath } = entries.Get(i);
        const parts = pkg.slice(generatedSequences.length + 1).split('/');
        const scene = parts[0];
        if (!/^Seq[\w-]+$/i.test(scene)) continue;
        if (AssetClassPath.AssetName === 'LevelSequence') {
            if (parts.length === 3 && parts[1] === 'Seqs' && name === scene) {
                roots.set(scene, { name, path: pkg + '.' + name, label: name });
            } else if (/^cam\d/i.test(parts[1]) && /_Main_Control$/i.test(name)) {
                if (!controlScenes.has(scene)) controlScenes.set(scene, new Set());
                controlScenes.get(scene).add(parts[1]);
            }
        } else if (AssetClassPath.AssetName === 'AnimSequence' && /[_-]Hun$/i.test(name)) {
            hunScenes.add(scene);
        }
    }
    const clips = [...roots.values()].filter(clip => clip.name !== 'Seq134' &&
        controlScenes.has(clip.name) && hunScenes.has(clip.name));
    let titles;
    try { titles = require('./dialogue').getSceneTitles(clips.map(c => c.name), isValid); }
    catch (error) { log?.('Scene titles unavailable: ' + error); }
    for (const clip of clips) {
        const key = clip.name.toLowerCase().replace(/^seq(?:\d+)?-?/, '').replace(/\d+$/, '');
        const prologue = /^Seq001-(\d+)$/i.exec(clip.name);
        const title = sceneNames.get(key) || titles?.get(clip.name) ||
            (prologue ? '序章 · 第' + prologue[1] + '段' : '主角过场 · ' + controlScenes.get(clip.name).size + ' 个镜头');
        clip.label = clip.name + ' · ' + title;
    }
    fullCutscenes = [...clips, known].sort((a, b) =>
        Number(!/^Seq\d/i.test(a.name)) - Number(!/^Seq\d/i.test(b.name)) ||
        a.name.localeCompare(b.name, 'en', { numeric: true }));
    try {
        const index = storyIndex ?? buildStoryIndex(registry, isValid, log);
        if (index.directPaths.size) {
            storyIndex = index;
            for (const clip of fullCutscenes) {
                clip.baseLabel = clip.label;
                clip.label += mapRecordLabel(clip, index);
            }
        }
    } catch (error) { log?.('Story labels unavailable: ' + error); }
    return fullCutscenes;
};

const duanhunMap = 'PBZ_Duanhun_WP';
const cutsceneMaps = new Map();
// Exact node asset paths verified in the local flow audit. Disconnected clips
// use their owning graph's story row for manual replay only.
const flowMaps = new Map([
    ['Seq080-2', 'PBZ_Zhengdaodaying_WP', '同图分支', 'BPF_WuLengShuangDeath'],
    ['Seq081-1', 'PBZ_Zhengdaodaying_WP', '同图分支', 'BPF_JianOuQiangOu_ChuChang'],
    ['Seq081-2-3', 'PBZ_Zhengdaodaying_WP', '同图分支', 'BPF_JianOuQiangOu_Death'],
    ['Seqs021-flash001', 'PBZ_Pangzhen_WP', '同图分支', 'BPF_LuJiaoLingDang_JiuGuan'],
    ['Seq127-1', 'PBZ_Pangzhen_WP', '关卡触发器', 'BPF_FengXueDaoKe_Death'],
    ['Seq095', 'PBZ_DengDingShanDao_WP', '任务分支', 'BPF_HuangXingZiDeath_2'],
].map(([name,level,source,graph]) => [
    packageKey(generatedSequences + '/' + name + '/Seqs/' + name), {level,source,graph},
]));
const audit = require('./map-audit');
function mapRecordLabel(clip, index) {
    const key = packageKey(clip.path);
    const direct = index.byPath.get(key) || index.byName.get(mapName(key));
    if (direct?.size) return direct.size > 1 ? '（多地图）' : '';
    const maps = audit.lookup(key);
    if (maps?.length) return maps.length > 1 ? '（多地图）' : '';
    const flow = flowMaps.get(key);
    if (flow) return '（' + flow.source + '）';
    if (clip.path === seq134Path) return '';
    if (clip.name === 'Seq087' || clip.name === 'Seq-Chuan01') return '（仅候选）';
    return '（无记录）';
}
exports.tickMapAudit = (game, valid, log) => audit.tick(game, valid, log, traceMaps);
exports.saveMapAudit = audit.flush;
const mapName = path => String(path || '').split('/').at(-1).split(/[.:]/)[0];
const isPersistentMap = name => /^PBZ_(?:[^/]+_WP|WP_[^/]+)$/i.test(name);
function externalActorMap(pkg) {
    if (!/^\/Game\/__ExternalActors__\//i.test(pkg)) return '';
    return pkg.split('/').slice(3, -1).find(isPersistentMap) || '';
}

exports.getPlayerMap = function getPlayerMap(pawn, isValid) {
    if (!isValid(pawn)) return '';
    const level = pawn.GetLevel();
    return isValid(level) ? mapName(UE.KismetSystemLibrary.GetPathName(level)) : '';
};

function getTravelBells(game, isValid) {
    const manager = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.BellManager.StaticClass());
    if (!isValid(manager)) throw new Error('游戏传送系统未就绪');
    const ids = manager.GetAllActivateBellIDs();
    const bells = [];
    for (let i = 0; i < ids.Num(); i++) {
        const id = ids.Get(i);
        if (manager.DisableTeleportBellIDs?.Contains(id)) continue;
        const level = manager.GetLevelNameFromBellID(id);
        const map = mapName(level);
        if (!map) continue;
        const data = UE.BellManager.GetBellData(id);
        if (data?.BellType !== UE.EBellType.Melodious || !data.TeleportTransform?.Translation) continue;
        bells.push({ id, level, map, data });
    }
    return { manager, bells };
}

exports.getCutsceneTravelMaps = function getCutsceneTravelMaps(game, isValid, log) {
    const maps = new Map();
    const reachable = new Set();
    let manager, bells = [];
    try { ({ manager, bells } = getTravelBells(game, isValid)); }
    catch (error) { log('cutscene bell list: ' + error); }
    function addMap(level, displayName) {
        const map = mapName(level);
        if (!map || map === 'None') return;
        const key = map.toLowerCase();
        let name;
        if (displayName?.ValueCache) name = UE.KismetTextLibrary.Conv_TextToString(displayName.ValueCache);
        if (!maps.has(key) || name) maps.set(key, { map, label: name ? name + ' · ' + map : map });
    }
    try {
        const subsystem = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.MapSubsystem.StaticClass());
        if (isValid(subsystem)) {
            const out = $ref(UE.NewArray(UE.BuiltinString));
            subsystem.GetAllMapIDs(out);
            const ids = $unref(out);
            for (let i = 0; i < ids.Num(); i++) {
                const data = UE.BellManager.GetMapData(ids.Get(i));
                addMap(data?.LevelName, data?.MapName);
            }
        }
    } catch (error) { log(`cutscene map table: ${error}`); }
    try {
        const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
        if (isValid(registry) && !registry.IsLoadingAssets()) {
            const worlds = getRegisteredWorlds(registry);
            for (let i = 0; i < worlds.Num(); i++) {
                const { PackageName } = worlds.Get(i);
                if (PackageName.startsWith('/Game/') && isPersistentMap(mapName(PackageName))) addMap(PackageName);
            }
        }
    } catch (error) { log(`cutscene world registry: ${error}`); }
    for (const bell of bells) {
        const key = bell.map.toLowerCase();
        if (!reachable.has(key)) {
            try { addMap(bell.level, manager.GetMapNameFromBellID(bell.id)); }
            catch (_) { addMap(bell.level); }
        }
        reachable.add(key);
    }
    const player = UE.GameplayStatics.GetPlayerPawn(game, 0);
    const current = exports.getPlayerMap(player, isValid).toLowerCase();
    return [...maps.values()].map(option => {
        const key = option.map.toLowerCase();
        if (key === current) return { ...option, available: true, label: option.label + '（当前地图）' };
        if (reachable.has(key)) return { ...option, available: true };
        return { ...option, available: true, label: option.label + '（直接加载）' };
    }).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
};

exports.isGrounded = function isGrounded(pawn, isValid) {
    const movement = isValid(pawn) ? pawn.CharacterMovement : undefined;
    return isValid(movement) && movement.IsMovingOnGround();
};

function teleportToBell(game, destination, isValid) {
    const save = UE.SubsystemBlueprintLibrary.GetGameInstanceSubsystem(game, UE.PBZSaveLoadSubsystem.StaticClass());
    if (!isValid(save)) throw new Error('游戏传送系统未就绪');
    save.TeleportTo(destination.level, destination.data.TeleportTransform, destination.id);
}



exports.travelToCutscene = function travelToCutscene(game, clip, map, isValid, log, streamOnly = false) {
    let manager, bells = [];
    if (!streamOnly) {
        try { ({ manager, bells } = getTravelBells(game, isValid)); }
        catch (error) { log('cutscene travel bell lookup: ' + error); }
    }
    const available = bells.filter(bell => bell.map.toLowerCase() === map.toLowerCase());
    if (!available.length || manager.IsInBrokenBellState?.()) {
        const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
        if (!isValid(registry) || registry.IsLoadingAssets()) throw new Error('地图资源索引正在加载');
        const worlds = getRegisteredWorlds(registry);
        const matches = new Set();
        for (let i = 0; i < worlds.Num(); i++) {
            const { AssetName, PackageName } = worlds.Get(i);
            if (PackageName.startsWith('/Game/') && AssetName.toLowerCase() === map.toLowerCase())
                matches.add(PackageName);
        }
        const packages = [...matches].filter(pkg => mapName(pkg).toLowerCase() === map.toLowerCase());
        const mainMaps = packages.filter(pkg => /^\/Game\/Maps\//i.test(pkg));
        const candidates = mainMaps.length ? mainMaps : packages;
        if (matches.size > 1) log(clip.name + ' world candidates: ' + [...matches].slice(0, 8).join(', '));
        // The B01 level blueprint identifies the prologue world even if another folder has a copy.
        const prologue = candidates.find(pkg => pkg.toLowerCase() === '/game/maps/b01/pbz_wp_zhulinguwu');
        if (!candidates.length) throw new Error('找不到地图主关卡 ' + map);
        if (!prologue && candidates.length > 1) throw new Error('存在同名主关卡，无法确定加载路径 ' + map);
        const path = prologue || candidates[0];
        if (streamOnly) {
            const success = $ref(false);
            const math = UE.KismetMathLibrary;
            log(clip.name + ' stream in current world -> ' + path);
            const level = UE.LevelStreamingDynamic.LoadLevelInstance(game, path,
                math.MakeVector(0, 0, 0), math.MakeRotator(0, 0, 0), success, '', undefined, true);
            if (!$unref(success) || !isValid(level)) throw new Error('无法流式加载场景，已留在当前地图');
            return level;
        }
        log(clip.name + ' direct OpenLevel -> ' + path);
        UE.GameplayStatics.OpenLevel(game, path, true, '');
        return 'direct';
    }
    let destination;
    if (clip.path === seq134Path && map === duanhunMap) {
        const distance = ({ data }) => {
            const p = data.TeleportTransform.Translation;
            return Math.hypot(p.X + 202208, p.Y + 91098, p.Z - 41382);
        };
        destination = available.reduce((best, bell) => distance(bell) < distance(best) ? bell : best);
    } else {
        const recent = manager.RecentlyInteractedBellIDByMap;
        destination = available.find(bell => recent?.Get(bell.data.MapID) === bell.id) || available[0];
    }
    log(clip.name + ' travel: ' + destination.id + ' -> ' + destination.level);
    teleportToBell(game, destination, isValid);
    return 'bell';
};

function getRegisteredWorlds(registry) {
    return registeredAssets(registry, '/Script/Engine', 'World');
}

function registeredAssets(registry, moduleName, type, derived = false) {
    const worldType = new UE.TopLevelAssetPath();
    worldType.PackageName = moduleName;
    worldType.AssetName = type;
    const out = $ref(UE.NewArray(UE.AssetData));
    registry.GetAssetsByClass(worldType, out, derived);
    return $unref(out);
}

let storyIndex;
function packageKey(value) {
    return String(value || '').trim().replace(/^.*?'(?=\/)/, '').split(/[.:'"]/)[0].toLowerCase();
}

function buildStoryIndex(registry, isValid, log) {
    const worlds = getRegisteredWorlds(registry);
    const levels = new Map(), worldPaths = new Map();
    for (let i = 0; i < worlds.Num(); i++) {
        const { AssetName: name, PackageName } = worlds.Get(i);
        if (isPersistentMap(name)) {
            levels.set(name.toLowerCase(), name);
            worldPaths.set(packageKey(PackageName), name);
        }
    }
    const byPath = new Map(), byName = new Map(), directPaths = new Set();
    const tables = registeredAssets(registry, '/Script/Engine', 'DataTable', true);
    let count = 0;
    for (let i = 0; i < tables.Num(); i++) {
        const data = tables.Get(i);
        const tag = $ref('');
        try {
            const tagged = UE.AssetRegistryHelpers.GetTagValue?.(data, 'RowStructure', tag);
            if (!/FlowPlaySeqDataTableRow/i.test(tagged ? $unref(tag) : '') &&
                !/(play_?seq|seq.*flow|flow.*seq)/i.test(data.AssetName)) continue;
            const table = UE.AssetRegistryHelpers.GetAsset(data);
            if (!isValid(table) || table.RowStruct?.GetName() !== 'FlowPlaySeqDataTableRow') continue;
            const column = key => UE.DataTableFunctionLibrary.GetDataTableColumnAsString(table, key);
            const paths = column('SeqFullPath'), names = column('SeqName');
            const keys = column('SeqKey'), maps = column('LevelName');
            if ([paths, names, keys].some(col => col.Num() && col.Num() !== maps.Num())) {
                log('story table column mismatch ' + data.PackageName);
                continue;
            }
            log('story table ' + data.PackageName + ' rows=' + maps.Num());
            for (let j = 0; j < maps.Num(); j++) {
                const read = col => j < col.Num() ? packageKey(col.Get(j)) : '';
                const path = read(paths);
                const level = mapName(read(maps));
                const alternate = level.startsWith('pbz_wp_')
                    ? 'pbz_' + level.slice(7) + '_wp'
                    : level.replace(/^pbz_(.+)_wp$/, 'pbz_wp_$1');
                const map = levels.get(level) || levels.get(alternate) || levels.get('pbz_' + level + '_wp');
                const exact = path.startsWith('/');
                if (exact) directPaths.add(path);
                const index = exact ? byPath : byName;
                const id = exact ? path : [read(names), read(keys), path].find(x => /^seq[\w-]+$/.test(x));
                if (!id || !map) {
                    log('story row unresolved ' + (id || read(keys)) + ' level=' + level);
                    continue;
                }
                if (!index.has(id)) index.set(id, new Set());
                index.get(id).add(map);
                count++;
            }
        } catch (error) {
            log('story table lookup ' + data.AssetName + ': ' + error);
        }
    }
    log('story map index rows=' + count + ' paths=' + byPath.size + ' names=' + byName.size);
    return { byPath, byName, levels, worldPaths, directPaths };
}

function storyMaps(path, isValid, log) {
    const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
    if (!isValid(registry) || registry.IsLoadingAssets()) return [];
    storyIndex ??= buildStoryIndex(registry, isValid, log);
    const key = packageKey(path);
    const rows = storyIndex.byPath.get(key) || storyIndex.byName.get(mapName(key));
    if (rows) {
        log(key + ' FlowPlaySeq maps=' + [...rows].join(','));
        return [...rows];
    }
    const cached = audit.lookup(key);
    if (cached?.length && cached.every(level => storyIndex.levels.has(level.toLowerCase()))) return cached;
    const flow = flowMaps.get(key);
    if (flow && storyIndex.levels.has(flow.level.toLowerCase())) {
        log(key + ' <- ' + flow.graph + ' => ' + flow.level);
        return [flow.level];
    }
    if (cached?.length === 0) return [];
    const work = traceMaps(path, registry, storyIndex, log);
    let step = work.next();
    while (!step.done) step = work.next();
    return step.value;
}

function* traceMaps(path, registry, index, log) {
    const key = packageKey(path);
    // Follow incoming package references only. Never infer siblings from shared assets.
    const options = new UE.AssetRegistryDependencyOptions();
    options.bIncludeSoftPackageReferences = true;
    options.bIncludeHardPackageReferences = true;
    options.bIncludeGamePackageReferences = true;
    const queue = [[path.split('.')[0]]], seen = new Set([key]), result = new Set();
    const record = (chain, level) => {
        result.add(level);
        log('Map reference ' + chain.join(' <- ') + ' => ' + level);
    };
    const limit = () => { throw new Error('过场引用过多，请手动选择地图'); };
    let checked = 0;
    for (const chain of queue) {
        yield;
        const out = $ref(UE.NewArray(UE.BuiltinName));
        registry.K2_GetReferencers(chain.at(-1), options, out);
        const list = $unref(out);
        if ((checked += list.Num()) > 96) limit();
        for (let i = 0; i < list.Num(); i++) {
            const pkg = String(list.Get(i)), ref = packageKey(pkg);
            if (seen.has(ref) || !ref.startsWith('/game/')) continue;
            seen.add(ref);
            const next = chain.concat(pkg);
            const parent = index.byPath.get(ref);
            if (parent) {
                for (const level of parent) record(next, level);
                continue;
            }
            const owner = externalActorMap(ref);
            if (owner) {
                const level = index.levels.get(owner);
                if (level) record(next, level);
                continue;
            }
            yield;
            const assets = $ref(UE.NewArray(UE.AssetData));
            registry.GetAssetsByPackageName(pkg, assets, true, false);
            const data = $unref(assets);
            for (let j = 0; j < data.Num(); j++) {
                const type = data.Get(j).AssetClassPath.AssetName;
                if (type === 'World') {
                    const level = index.levels.get(mapName(ref));
                    if (level) record(next, level);
                }
                if (type === 'LevelSequence' || /FlowAsset$/i.test(type)) {
                    if (queue.length >= 16) limit();
                    queue.push(next);
                    break;
                }
            }
        }
    }
    // Direct world dependencies are useful when there is no incoming story link.
    if (!result.size) {
        yield;
        const deps = $ref(UE.NewArray(UE.BuiltinName));
        registry.K2_GetDependencies(queue[0][0], options, deps);
        const list = $unref(deps);
        if (list.Num() > 512) limit();
        for (let i = 0; i < list.Num(); i++) {
            if (i && i % 12 === 0) yield;
            const pkg = String(list.Get(i)), ref = packageKey(pkg);
            let level = index.worldPaths?.get(ref) || index.levels.get(externalActorMap(ref));
            if (!index.worldPaths && index.levels.has(mapName(ref))) {
                yield;
                const assets = $ref(UE.NewArray(UE.AssetData));
                registry.GetAssetsByPackageName(pkg, assets, true, false);
                const data = $unref(assets);
                for (let j = 0; j < data.Num(); j++) {
                    if (data.Get(j).AssetClassPath.AssetName === 'World') level = index.levels.get(mapName(ref));
                }
            }
            if (level) {
                result.add(level);
                log('Map dependency ' + key + ' -> ' + ref + ' => ' + level);
            }
        }
    }
    return [...result];
}

exports.resolveCutsceneMap = function resolveCutsceneMap(path, game, isValid, log) {
    if (cutsceneMaps.has(path)) return cutsceneMaps.get(path);
    const maps = storyMaps(path, isValid, log);
    if (maps.length > 1) throw new Error('剧情关联多个地图，请手动选择：' + maps.join('、'));
    const level = maps[0] || (path === seq134Path ? duanhunMap : undefined);
    if (level) cutsceneMaps.set(path, level);
    return level;
};

const replayMixParameters = [
    { field: 'Volume_Master', channel: 'MainVolume', getter: 'GetOverallVolume' },
    { field: 'Volume_Music', channel: 'MusicVolume', getter: 'GetMusicVolume' },
    { field: 'Volume_SFX', channel: 'SFXVolume', getter: 'GetEffectVolume' },
    { field: 'Volume_Vo', channel: 'VoiceVolume', getter: 'GetDialogueVolume' },
    { field: 'Volume_Amb', channel: 'AmbVolume', getter: 'GetAmbientVolume' },
    { field: 'RTPC_HeiPingVolume' },
];

function captureReplayMix(sequence, isValid, log) {
    const mix = [];
    const captured = new Set();
    function read(field, asset) {
        if (!isValid(asset) || captured.has(asset)) return;
        try {
            const scopes = UE.ERTPCValueType;
            const value = $ref(NaN);
            const scope = $ref(scopes.Unavailable);
            UE.AkGameplayStatics.GetRTPCValue(asset, 0, scopes.Global, value, scope, null);
            const actualScope = $unref(scope);
            const actualValue = $unref(value);
            if ((actualScope === scopes.Default || actualScope === scopes.Global) && Number.isFinite(actualValue)) {
                mix.push({ field, asset, value: actualValue, useDefault: actualScope === scopes.Default });
                captured.add(asset);
            }
        } catch (error) { log(`Cutscene mix snapshot ${field}: ${error}`); }
    }
    try {
        const settings = UE.SGameAIFunctionLibrary.GetClassDefaultObject(UE.PBZGameSettings.StaticClass());
        if (isValid(settings)) {
            for (const { field } of replayMixParameters) {
                try {
                    const reference = settings[field];
                    read(field, reference?.Get() || reference?.LoadSynchronous());
                } catch (error) { log(`Cutscene mix reference ${field}: ${error}`); }
            }
        }
    } catch (error) { log(`Cutscene mix snapshot: ${error}`); }
    try {
        for (const asset of inspectReplayAudioTracks(sequence, isValid, log)) read(asset.GetName(), asset);
    } catch (error) { log(`Cutscene audio track inspection: ${error}`); }
    log(`Cutscene mix snapshot: ${mix.length} parameters including any authored Wwise tracks`);
    return mix;
}

function prepareReplayMusic(path, sound, music, previousMix, isValid, log) {
    if (!isValid(sound)) return undefined;
    const sections = new Set();
    let pending;
    function disableNativeCue({ section, event }) {
        try {
            if (!isValid(section) || !isValid(event)) return false;
            if (sections.has(section)) return true;
            if (section.IsActive?.() !== true || typeof section.SetIsActive !== 'function') return false;
            section.SetIsActive(false);
            sections.add(section);
            if (section.IsActive() === false) return true;
            sections.delete(section);
        } catch (error) {
            if (sections.has(section)) {
                try { section.SetIsActive(true); sections.delete(section); }
                catch (restoreError) { log(`Cutscene music track restore: ${restoreError}`); }
            }
            log(`Cutscene music could not switch playback route: ${error}`);
        }
        return false;
    }
    try {
        const cues = getReplayMusicCues(path, isValid, log);
        pending = cues.filter(disableNativeCue).filter(cue => {
            // Keep this section in the restore set, but never post its mix trigger on replay.
            if (!/^SFX_Video_Common_Sine20k_VoAndMus$/i.test(cue.name)) return true;
            log('Replay skipped mix trigger ' + cue.name);
            return false;
        }).sort((a, b) => a.start - b.start);
    } catch (error) { log(`Cutscene music setup: ${error}`); }
    if (!sections.size) return undefined;
    for (const cue of pending || []) {
        log(`Cutscene managed audio ${cue.name}: ${Math.round(cue.start)}-${Math.round(cue.end)}ms, native stop at section end=${cue.stopAtEnd}`);
    }
    const playing = new Map();
    const timeline = pending?.slice() ?? [];

    function stopCue(id, cue, fade) {
        if (cue.story && isValid(music) && music.CurPlayingID_Story === id) {
            music.ClearMusic(fade, false, true);
        } else if (isValid(sound)) {
            sound.PBZStopPlayingID(id, fade);
        }
    }

    function alignAudio(id, cue, position, force = false) {
        if ((!force && position - cue.start < 150) || !playing.has(id)) return false;
        try {
            if (sound.PBZSeekMsOnPlayingID(cue.event, id, (position - cue.start) / 1000)) return true;
            log('Cutscene music seek unsupported: ' + cue.name);
        } catch (error) { log('Cutscene music seek: ' + error); }
        return false;
    }

    function playCue(cue, position) {
        const listener = sound.CurrentListenerComponent;
        if (!/^SFX_/i.test(cue.name) && typeof sound.PBZPostEventGlobal === 'function') {
            let globalId, ended = false;
            try {
                globalId = sound.PBZPostEventGlobal(cue.event, () => {
                    ended = true;
                    playing.delete(globalId);
                });
            } catch (error) { log('Cutscene global music: ' + error); }
            if (globalId > 0 && !ended) {
                playing.set(globalId, { ...cue, checkAt: position + 350, secondCheckAt: position + 2000 });
                alignAudio(globalId, cue, position);
                log(`Cutscene global music ${cue.name} at ${Math.round(position)}ms: playing ID=${globalId}`);
                return;
            }
        }
        if (isValid(listener)) {
            let listenerId;
            let listenerEnded = false;
            try {
                listenerId = sound.PBZPostEventOnAkComponent(cue.event, listener, () => {
                    listenerEnded = true;
                    playing.delete(listenerId);
                }, false, false, 0);
            } catch (error) { log(`Cutscene listener music ${cue.name}: ${error}`); }
            if (listenerId > 0) {
                if (!listenerEnded) playing.set(listenerId, { ...cue, checkAt: position + 350, secondCheckAt: position + 2000 });
                alignAudio(listenerId, cue, position);
                log(`Cutscene listener music ${cue.name} at ${Math.round(position)}ms: playing ID=${listenerId}`);
                return;
            }
        }
        if (/^Mus_/i.test(cue.name) && isValid(music) && music.CurPlayingID_Story <= 0) {
            try {
                music.PlayMusicAndSetState(cue.event, null, UE.EMusicType.StoryMusic, true);
                const id = music.CurPlayingID_Story;
                if (id > 0 && music.CurPlayingEvent_Story === cue.event) {
                    playing.set(id, { ...cue, checkAt: position + 350, secondCheckAt: position + 2000, story: true });
                    alignAudio(id, cue, position);
                    log(`Cutscene story music ${cue.name} at ${Math.round(position)}ms: playing ID=${id}`);
                    return;
                }
                if (id > 0) {
                    log(`Cutscene story music ${cue.name}: active ID=${id} could not be attributed to this cue`);
                    return;
                }
                log(`Cutscene story music ${cue.name}: no playing ID (${id})`);
            } catch (error) {
                log(`Cutscene story music ${cue.name}: ${error}`);
                if (music.CurPlayingID_Story > 0) return;
            }
        }
        let id;
        let ended = false;
        id = sound.PBZPostEventGlobal(cue.event, () => {
            ended = true;
            playing.delete(id);
        });
        if (id > 0 && !ended) playing.set(id, { ...cue, checkAt: position + 350, secondCheckAt: position + 2000 });
        alignAudio(id, cue, position);
        log(`Cutscene global music fallback ${cue.name} at ${Math.round(position)}ms: playing ID=${id}`);
    }

    return {
        setPaused(value) {
            for (const id of playing.keys()) {
                try {
                    if (value) sound.PBZPausePlayingID(id, 0);
                    else sound.PBZResumePlayingID(id, 0);
                } catch (error) { log('Cutscene music pause: ' + error); }
            }
        },
        seek(position) {
            const retained = new Set();
            for (const [id, cue] of playing) {
                if (position >= cue.start && position < cue.end && alignAudio(id, cue, position, true)) {
                    retained.add(cue.section);
                    cue.checkAt = position + 350;
                    cue.secondCheckAt = position + 2000;
                    continue;
                }
                playing.delete(id);
                try { stopCue(id, cue, 0); }
                catch (error) { log('Cutscene music reset: ' + error); }
            }
            pending = timeline.filter(cue => cue.start > position ||
                (cue.end > position && !retained.has(cue.section)));
        },
        update(position) {
            if (!isValid(sound) || !Number.isFinite(position)) return;
            for (const [id, cue] of playing) {
                if (cue.stopAtEnd && position >= cue.end) {
                    playing.delete(id);
                    try { stopCue(id, cue, 0.1); }
                    catch (error) { log(`Cutscene managed audio stop ${id}: ${error}`); }
                    continue;
                }
                if (cue.checkAt <= position) {
                    cue.checkAt = cue.secondCheckAt;
                    cue.secondCheckAt = Infinity;
                    try {
                        const musicPosition = $ref(0);
                        const available = sound.GetPlayingIDPositionMs(id, musicPosition);
                        log(`Cutscene original music ${cue.name}: position=${available ? $unref(musicPosition) + 'ms' : 'unavailable'}`);
                        const values = previousMix.filter(item =>
                            ['Volume_Master', 'Volume_Music', 'RTPC_HeiPingVolume'].includes(item.field));
                        const scopes = UE.ERTPCValueType;
                        const levels = [];
                        for (const { field, asset, value } of values) {
                            if (!isValid(asset)) continue;
                            const current = $ref(NaN);
                            const scope = $ref(scopes.Unavailable);
                            UE.AkGameplayStatics.GetRTPCValue(asset, 0, scopes.Global, current, scope, null);
                            const actual = $unref(current);
                            if (Number.isFinite(actual)) levels.push(`${field} ${value}->${actual}`);
                        }
                        if (levels.length) log(`Cutscene music mix before -> during: ${levels.join(', ')}`);
                    } catch (error) { log(`Cutscene music position ${id}: ${error}`); }
                }
            }
            while (pending?.[0]?.start <= position) {
                const cue = pending.shift();
                if (cue.stopAtEnd && position >= cue.end) continue;
                try {
                    playCue(cue, position);
                } catch (error) { log(`Cutscene original music ${cue.name}: ${error}`); }
            }
        },
        reportCut(position, cameraName) {
            const tracks = [];
            for (const [id] of playing) {
                try {
                    const time = $ref(0);
                    const available = isValid(sound) && sound.GetPlayingIDPositionMs(id, time);
                    tracks.push(`${id}@${available ? $unref(time) + 'ms' : 'unavailable'}`);
                } catch (error) { log(`Cutscene music position ${id}: ${error}`); }
            }
            let liveMusic = '';
            if (position >= 45000 && position <= 50500 && isValid(music)) {
                const gameplay = music.CurPlayingEvent_Gameplay;
                const story = music.CurPlayingEvent_Story;
                liveMusic = `; game music ${isValid(gameplay) ? gameplay.GetName() : '(none)'}#${music.CurPlayingID_Gameplay}, story music ${isValid(story) ? story.GetName() : '(none)'}#${music.CurPlayingID_Story}`;
            }
            log(`${path.split('.').pop()} camera ${cameraName} at ${Math.round(position)}ms: music ${tracks.join(', ') || '(no active ID)'}${liveMusic}`);
        },
        finish(fade = 0.15) {
            for (const [id, cue] of playing) {
                try { stopCue(id, cue, fade); }
                catch (error) { log(`Cutscene music stop ${id}: ${error}`); }
            }
            playing.clear();
            for (const section of sections) {
                try { if (isValid(section)) section.SetIsActive(true); }
                catch (error) { log(`Cutscene music track restore: ${error}`); }
            }
            sections.clear();
        },
    };
}

let pendingAudioRefresh;
exports.tickReplayAudio = function tickReplayAudio(pawn, now) {
    const pending = pendingAudioRefresh;
    if (!pending || now < pending.at) return;
    pendingAudioRefresh = undefined;
    if (pending.pawn === pawn && now < pending.at + 1500) pending.refresh();
};

function qualifiedTimeMs(time) {
    const rate = time?.Rate;
    if (!rate) return undefined;
    if (!(rate.Numerator > 0 && rate.Denominator > 0)) return undefined;
    return 1000 * (time.Time.FrameNumber.Value + time.Time.SubFrame) * rate.Denominator / rate.Numerator;
}

function jumpSequence(player, startMs, durationMs, value, name, log) {
    const target = startMs + Math.max(0, Math.min(durationMs * value, durationMs - 300));
    const params = new UE.MovieSceneSequencePlaybackParams();
    params.PositionType = UE.EMovieScenePositionType.Time;
    params.Time = target / 1000;
    params.UpdateMethod = UE.EUpdatePositionMethod.Jump;
    params.bHasJumped = true;
    player.SetPlaybackPosition(params);
    const current = player.GetCurrentTime();
    if (Math.abs(qualifiedTimeMs(current) - target) > 100) {
        const rate = player.GetFrameRate();
        const frames = target * rate.Numerator / (1000 * rate.Denominator);
        const frame = new UE.FrameTime();
        const number = new UE.FrameNumber();
        number.Value = Math.floor(frames);
        frame.FrameNumber = number;
        frame.SubFrame = frames - number.Value;
        params.PositionType = UE.EMovieScenePositionType.Frame;
        params.Frame = frame;
        player.SetPlaybackPosition(params);
        log(name + ' seek retried by frame: ' + number.Value);
    }
    return target;
}

exports.attachNativePlayback = function attachNativePlayback(manager, clip, isValid, log) {
    const sequence = manager.GetCurrentSequence();
    const player = manager.ActiveSessionPlayer;
    if (!isValid(sequence) || !isValid(player) ||
        sequence.GetName().toLowerCase() !== clip.name.toLowerCase()) return;
    const id = manager.GetCurrentSequenceSessionId();
    const startMs = qualifiedTimeMs(player.GetStartTime());
    const durationMs = qualifiedTimeMs(player.GetEndTime()) - startMs;
    if (!(durationMs > 0) || (!player.IsPlaying() && !player.IsPaused())) return;
    let held = false, pausedHere = false, detached = false;
    function current() {
        return !detached && isValid(manager) && isValid(player) && manager.IsInSequence() &&
            manager.GetCurrentSequenceSessionId() === id && manager.ActiveSessionPlayer === player;
    }
    function setPaused(value) {
        if (!current()) throw new Error('原生过场已结束');
        if (held && !value) throw new Error('已到片尾，请先拖动进度条或回到开头');
        if (value && player.IsPlaying()) {
            player.Pause();
            pausedHere = true;
        } else if (!value && player.IsPaused()) {
            player.Play();
            pausedHere = false;
        }
    }
    log(clip.name + ' attached native timeline duration=' + durationMs);
    return {
        native: true, startMs, durationMs, ready: current, loadingStage: () => '',
        heldAtEnd: () => held, isPaused: () => current() && player.IsPaused(),
        positionMs: () => current() ? qualifiedTimeMs(player.GetCurrentTime()) : undefined,
        setPaused,
        seek(value) {
            if (!current() || !Number.isFinite(value)) throw new Error('原生过场时间轴不可用');
            const paused = player.IsPaused();
            const target = jumpSequence(player, startMs, durationMs, value, clip.name, log);
            held = false;
            if (current()) setPaused(paused);
            return target;
        },
        update() {
            if (!current() || (!player.IsPlaying() && !player.IsPaused())) return false;
            if (player.IsPlaying() && startMs + durationMs - this.positionMs() <= 120) {
                setPaused(true);
                held = true;
            }
            return true;
        },
        finish() {
            // The game owns this session. Release only the pause introduced by the mod.
            if (pausedHere && current() && player.IsPaused()) player.Play();
            detached = true;
        },
    };
};

exports.startFullCutscene = function startFullCutscene(game, pawn, path, isValid, log, fraction = 0, incoming) {
    if (!exports.isGrounded(pawn, isValid)) throw new Error('请等角色站稳后再播放完整过场');
    // Keep the floor under the gameplay pawn streamed while the camera is away.
    const landingTransform = pawn.GetTransform();
    const sequence = UE.Object.Load(path);
    if (!isValid(sequence)) throw new Error('无法加载原版过场');
    const name = sequence.GetName();
    const subsystems = UE.SubsystemBlueprintLibrary;
    const manager = subsystems.GetWorldSubsystem(game, UE.PBZLevelSequenceManager.StaticClass());
    if (isValid(manager) && manager.IsInSequence()) throw new Error('请等待当前游戏过场结束');
    pendingAudioRefresh = undefined;
    const sound = subsystems.GetWorldSubsystem(game, UE.PBZSoundFXSubsystem.StaticClass());
    const musicClass = UE.MusicSubsystem?.StaticClass();
    const music = isValid(musicClass) ? subsystems.GetWorldSubsystem(game, musicClass) : undefined;
    const settings = new UE.MovieSceneSequencePlaybackSettings();
    settings.PlayRate = 1;
    settings.bDisableMovementInput = true;
    settings.bDisableLookAtInput = true;
    settings.bHidePlayer = true;
    settings.bPauseAtEnd = true;
    settings.bHideHud = true;
    settings.FinishCompletionStateOverride = UE.EMovieSceneCompletionModeOverride.ForceRestoreState;
    const outActor = $ref();
    const player = UE.LevelSequencePlayer.CreateLevelSequencePlayer(game, sequence, settings, outActor);
    const actor = $unref(outActor);
    let streamingOwner;
    let streamingSource;
    let streamingReported = false;
    let sessionId;
    let previousSoundState;
    let previousMix = [];
    let previousMusic;
    let managedMusic;
    let hasStarted = false;
    let finished = false;
    let completedQte;
    let lastUpdateTime;
    let playbackResumed = false;
    let backgroundOnly = false;
    let prestreamPaused = false;
    let streamReadyAt;


    let watchingDeath = false;
    function onPawnDeath() {
        log(name + ' player death during ' + (finished ? 'replay cleanup' : 'replay'));
    }

    function releaseStreamingSource() {
        const source = streamingSource;
        const owner = streamingOwner;
        streamingSource = undefined;
        streamingOwner = undefined;
        if (!isValid(source)) return;
        try { source.DisableStreamingSource(); }
        finally { if (isValid(owner)) source.K2_DestroyComponent(owner); }
    }

    function followCamera(camera, position) {
        const owner = camera.GetOwner();
        if (!isValid(owner) || owner === streamingOwner) return;
        releaseStreamingSource();
        streamingOwner = owner;
        managedMusic?.reportCut(position, owner.GetName());
        streamingReported = false;
        const type = UE.WorldPartitionStreamingSourceComponent?.StaticClass();
        if (!isValid(type)) return;
        streamingSource = owner.AddComponentByClass(type, false, camera.GetRelativeTransform(), false);
        if (!isValid(streamingSource)) return;
        streamingSource.TargetState = UE.EStreamingSourceTargetState.Activated;
        streamingSource.EnableStreamingSource();
        const location = camera.K2_GetComponentLocation();
        log(`${name} background streaming camera at ${location.X.toFixed(0)},${location.Y.toFixed(0)},${location.Z.toFixed(0)}`);
    }

    function streamLanding() {
        let source;
        try {
            const type = UE.WorldPartitionStreamingSourceComponent?.StaticClass();
            if (!isValid(type)) return;
            const offset = UE.KismetMathLibrary.MakeRelativeTransform(landingTransform, actor.GetTransform());
            source = actor.AddComponentByClass(type, false, offset, false);
            if (!isValid(source)) return;
            source.TargetState = UE.EStreamingSourceTargetState.Activated;
            source.EnableStreamingSource();
        } catch (error) {
            log(`${name} landing streaming: ${error}`);
            try { if (isValid(source)) source.K2_DestroyComponent(actor); }
            catch (cleanupError) { log(`${name} landing streaming cleanup: ${cleanupError}`); }
        }
    }

    function refreshSpatialAudio() {
        for (const method of ['OnPlayerRoomChanged', 'UpdateSpatialAudioVolumes', 'UpdateAllAmbState', 'UpdateDistanceRTPCs']) {
            try { sound[method]?.(); }
            catch (error) { log(`${name} gameplay audio ${method}: ${error}`); }
        }
    }

    function applyConfiguredAudio(skip = new Set(), restorePreset = false) {
        const controller = UE.GameplayStatics.GetPlayerController(game, 0);
        const localPlayer = isValid(controller) ? controller.Player : undefined;
        const settings = isValid(localPlayer) ? localPlayer.GetSharedSettings() : undefined;
        if (!isValid(settings)) return 0;
        if (restorePreset) {
            try {
                const preset = settings.GetMixingPreset();
                if (Number.isInteger(preset) && preset >= 0 && preset < UE.EMixingPreset.EMixingPreset_MAX)
                    sound.SetMixingPreset(preset);
            } catch (error) { log(name + ' mixing preset: ' + error); }
        }
        let count = 0;
        for (const { field, channel, getter } of replayMixParameters) {
            if (!channel || skip.has(field)) continue;
            try {
                const value = settings[getter]();
                if (!Number.isFinite(value)) continue;
                sound.SetAudioVolume(UE.EAudioVolumeType[channel], value);
                count++;
            } catch (error) { log(name + ' restore ' + channel + ': ' + error); }
        }
        return count;
    }

    function restoreGameplayAudio(outgoing) {
        if (previousSoundState === undefined || !isValid(sound)) return;
        if (isValid(manager) && manager.IsInSequence() && manager.GetCurrentSequenceSessionId() !== sessionId) return;
        sound.bInSequence = previousSoundState;
        if (!hasStarted || previousSoundState) return;
        if (outgoing) {
            // Reset per-shot voice and mix values without restarting gameplay music.
            for (const { field, asset, value, useDefault } of previousMix) {
                if (!isValid(asset)) continue;
                try {
                    if (useDefault) UE.AkGameplayStatics.ResetRTPCValue(asset, 0, null);
                    else UE.AkGameplayStatics.SetRTPCValue(asset, value, 0, null);
                } catch (error) { log(name + ' switch mix ' + field + ': ' + error); }
            }
            outgoing.restore = () => restoreGameplayAudio();
            outgoing.mix = previousMix;
            outgoing.music = previousMusic;
            if (previousMusic && isValid(music)) {
                try {
                    const gameplay = music.CurPlayingID_Gameplay;
                    const story = music.CurPlayingID_Story;
                    const clearStory = story > 0 && story !== previousMusic.story;
                    if (gameplay > 0 || clearStory) music.ClearMusic(0, gameplay > 0, clearStory);
                    log(`${name} audio switch: gameplay=${gameplay}, story=${story}, clearStory=${clearStory}`);
                } catch (error) { log(name + ' switch music: ' + error); }
            }
            return;
        }
        try {
            sound.FadeInAllSoundExceptUI(0.15);
        } catch (error) { log(`${name} gameplay audio restore: ${error}`); }
        refreshSpatialAudio();
        // The camera and listener can still be at the last shot during finalization.
        pendingAudioRefresh = { pawn, at: Date.now() + 450, refresh() {
            try {
                if (!isValid(game) || !isValid(pawn) || !isValid(sound) || sound.bInSequence ||
                    (isValid(manager) && manager.IsInSequence()) || game.IsLoadingLevel) return;
                refreshSpatialAudio();
                const count = applyConfiguredAudio(undefined, true);
                log(name + ' camera returned, refreshed spatial audio and settings channels: ' + count);
            } catch (error) { log(name + ' delayed audio refresh: ' + error); }
        } };
        try {
            if (previousMusic && isValid(music)) {
                const storyNow = music.CurPlayingID_Story;
                const gameplayNow = music.CurPlayingID_Gameplay;
                log(`${name} music IDs at exit: gameplay ${previousMusic.gameplay}->${gameplayNow}, story ${previousMusic.story}->${storyNow}`);
                if (music.bDontInitMusic !== previousMusic.initDisabled) {
                    music.SetMusicInitDisabled(previousMusic.initDisabled);
                }
                const lingeringStory = previousMusic.story <= 0 && storyNow > 0;
                if (lingeringStory) music.ClearMusic(0.15, false, true);
                if (!previousMusic.initDisabled && (lingeringStory || (previousMusic.gameplay > 0 && gameplayNow <= 0))) {
                    music.UpdateGameplayMusic(false);
                }
            }
        } catch (error) { log(`${name} gameplay music restore: ${error}`); }
        const restoredFields = new Set();
        for (const { field, asset, value, useDefault } of previousMix) {
            if (!isValid(asset)) continue;
            try {
                if (useDefault) UE.AkGameplayStatics.ResetRTPCValue(asset, 150, null);
                else UE.AkGameplayStatics.SetRTPCValue(asset, value, 150, null);
                restoredFields.add(field);
            } catch (error) { log(`${name} gameplay mix restore ${field}: ${error}`); }
        }
        let configured = 0;
        const needsSettings = replayMixParameters.some(({ channel, field }) => channel && !restoredFields.has(field));
        if (needsSettings) {
            try {
                configured = applyConfiguredAudio(restoredFields);
            } catch (error) { log(`${name} configured audio restore: ${error}`); }
        }
        log(`${name} restored gameplay mix: ${restoredFields.size}/${previousMix.length} captured parameters, ${configured} settings channels`);
    }

    function finish(reason, outgoing) {
        if (finished) return;
        finished = true;
        const reasons = UE.EPBZSequenceFinalizeReason;
        try {
            if (outgoing && sessionId != null && isValid(manager) && isValid(sound) &&
                manager.GetCurrentSequenceSessionId() === sessionId) {
                try { sound.SkipSequence(true); }
                catch (error) { log(name + ' native audio skip: ' + error); }
            }
            if (isValid(player) && (player.IsPlaying() || player.IsPaused())) {
                reason ??= reasons.ExplicitStop;
                player.Stop();
            } else {
                reason ??= hasStarted ? reasons.NaturalFinished : reasons.Abort;
            }
        }
        finally {
            try {
                if (sessionId != null && isValid(manager)) {
                    const finalized = manager.FinalizeSequenceSession(sessionId, reason ?? reasons.Abort);
                    log(`${name} native sequence finalized: ${finalized}`);
                }
            } finally {
                try {
                    try { releaseStreamingSource(); }
                    finally { if (isValid(actor)) actor.K2_DestroyActor(); }
                } finally {
                    if (watchingDeath && isValid(pawn)) {
                        try { pawn.OnCharacterDie.Remove(onPawnDeath); }
                        catch (error) { log(name + ' death listener cleanup: ' + error); }
                    }
                    try { managedMusic?.finish(outgoing ? 0 : 0.15); }
                    finally { restoreGameplayAudio(outgoing); }
                }
            }
        }
    }

    if (!isValid(player) || !isValid(actor)) {
        finish();
        throw new Error('无法创建过场播放器');
    }
    let cameraConfirmed = false;
    let streamingFailed = false;
    let startMs, durationMs, initialMs;
    let userPaused = false;
    let heldAtEnd = false;
    let verifySeek;
    function setPaused(value) {
        if (finished || !isValid(player)) throw new Error('过场已结束');
        if (heldAtEnd && !value) throw new Error('已到片尾，请先拖动进度条或回到开头');
        if (userPaused === value) return;
        if (playbackResumed) {
            if (value) player.Pause();
            else player.Play();
        }
        userPaused = value;
        managedMusic?.setPaused(value);
        log(name + (value ? ' paused by user' : ' resumed by user'));
    }
    function seek(value) {
        if (finished || !isValid(player) || !(durationMs > 0) || !Number.isFinite(value))
            throw new Error('过场时间轴不可用');
        const target = jumpSequence(player, startMs, durationMs, value, name, log);
        if ((playbackResumed ? userPaused : prestreamPaused) && player.IsPlaying()) player.Pause();
        if (playbackResumed && !userPaused && player.IsPaused()) player.Play();
        verifySeek = { target, at: Date.now() + 100 };
        heldAtEnd = false;
        managedMusic?.seek(target);
        if (!playbackResumed) {
            streamingReported = false;
            streamReadyAt = undefined;
        }
        log(`${name} seek to ${Math.round(target)}ms`);
        return target;
    }
    try {
        streamLanding();
        try {
            if (pawn.OnCharacterDie) {
                pawn.OnCharacterDie.Add(onPawnDeath);
                watchingDeath = true;
            }
        } catch (error) { log(name + ' death listener: ' + error); }
        if (isValid(sound)) {
            previousSoundState = sound.bInSequence;
            if (!previousSoundState) previousMix = captureReplayMix(sequence, isValid, log);
        }
        if (isValid(music)) {
            previousMusic = {
                gameplay: music.CurPlayingID_Gameplay,
                story: music.CurPlayingID_Story,
                initDisabled: music.bDontInitMusic,
            };
        }
        if (incoming?.restore) {
            const captured = new Set(incoming.mix.map(item => item.asset));
            previousMix = [...incoming.mix, ...previousMix.filter(item => !captured.has(item.asset))];
            previousMusic = incoming.music ?? previousMusic;
        }
        if (isValid(manager)) {
            const id = manager.BeginSequenceSession(true, sequence, actor);
            if (id > 0) {
                sessionId = id;
                if (!manager.AttachSequenceSessionPlayer(id, sequence, player, actor)) {
                    throw new Error('无法将播放器接入原版过场会话');
                }
            } else {
                log(name + ' native sequence session unavailable');
            }
        }
        if (isValid(sound)) {
            sound.bInSequence = true;
            if (sessionId != null) {
                try {
                    const marked = manager.MarkSequenceSessionResources(sessionId, sequence, player, actor, false, true, false);
                    log(`${name} native sequence audio ownership: ${marked}`);
                } catch (error) { log(`${name} native sequence audio ownership: ${error}`); }
            }
        }
        log(`${name} native sequence: id=${sessionId ?? 'none'}, cinematic audio=${isValid(sound) && sound.bInSequence}`);
        managedMusic = prepareReplayMusic(path, sound, music, previousMix, isValid, log);
        hasStarted = true;
        if (incoming) incoming.restore = undefined;
        player.Play();
        startMs = qualifiedTimeMs(player.GetStartTime?.()) ?? 0;
        durationMs = qualifiedTimeMs(player.GetEndTime()) - startMs;
        initialMs = fraction > 0 ? seek(fraction) : startMs;
    } catch (error) {
        finish(UE.EPBZSequenceFinalizeReason.Abort);
        throw error;
    }
    return {
        usesNativeVoice: sessionId != null,
        startMs, durationMs, initialMs, seek, setPaused,
        loadingStage() {
            if (heldAtEnd) return '';
            if (backgroundOnly && !streamingReported) return '场景尚未确认就绪，部分背景可能缺失';
            if (streamingFailed) return '场景加载状态不可用';
            if (!cameraConfirmed) return '正在等待过场镜头';
            if (!playbackResumed) return streamReadyAt == null ? '正在加载过场场景' : '正在准备首帧';
            return !streamingReported && isValid(streamingSource) ? '正在加载当前镜头场景' : '';
        },
        ready: () => playbackResumed,
        isPaused: () => userPaused,
        heldAtEnd: () => heldAtEnd,
        completeQte() {
            if (userPaused) return false;
            if (finished || sessionId == null || !isValid(manager) ||
                manager.GetCurrentSequenceSessionId() !== sessionId || manager.ActiveSessionPlayer !== player) return false;
            const task = manager.QTE;
            if (!isValid(task) || task === completedQte) return false;
            completedQte = task;
            const nameOfQte = manager.CurrentQTEData?.QTEName;
            manager.OnQTESuccess();
            if (isValid(task)) task.EndTask();
            log(`${name} QTE completed automatically: ${nameOfQte || '(unnamed)'}`);
            return true;
        },
        positionMs() {
            return qualifiedTimeMs(player.GetCurrentTime());
        },
        update(elapsed) {
            if (!isValid(player) || !isValid(actor)) return false;
            const intervalMs = lastUpdateTime === undefined ? 0 : (elapsed - lastUpdateTime) * 1000;
            lastUpdateTime = elapsed;
            const position = qualifiedTimeMs(player.GetCurrentTime());
            if (verifySeek && Date.now() >= verifySeek.at) {
                log(`${name} seek check: target=${Math.round(verifySeek.target)}ms actual=${Math.round(position)}ms paused=${player.IsPaused()}`);
                verifySeek = undefined;
            }
            const camera = player.GetActiveCameraComponent();
            if (isValid(camera)) {
                if (!cameraConfirmed) {
                    cameraConfirmed = true;
                    log(name + ' full playback: bound original camera');
                }
                if (!playbackResumed && !prestreamPaused) {
                    player.Pause();
                    prestreamPaused = true;
                    log(name + ' paused for scene prestream');
                }
                if (!streamingFailed) {
                    try {
                        followCamera(camera, position);
                        if (!streamingReported && isValid(streamingSource) && streamingSource.IsStreamingCompleted()) {
                            streamingReported = true;
                            streamReadyAt ??= elapsed + 0.75;
                            log(name + ' background streaming completed for active camera');
                        }
                    } catch (error) {
                        streamingFailed = true;
                        log(name + ' background streaming: ' + error);
                    }
                }
            }

            if (!playbackResumed) {
                if (!cameraConfirmed && elapsed >= 2) throw new Error('当前地图未能绑定过场镜头');
                // A bound camera can play even when World Partition never reports completion.
                if (streamReadyAt === undefined && cameraConfirmed && isValid(camera) && elapsed >= 12) {
                    backgroundOnly = true;
                    streamReadyAt = elapsed;
                    log(name + ' camera bound, continuing playback with background streaming pending');
                }
                if (streamReadyAt === undefined && elapsed >= 12) throw new Error('过场镜头已失效，请检查目标地图');
                if (streamReadyAt !== undefined && elapsed >= streamReadyAt) {
                    playbackResumed = true;
                    if (!userPaused) player.Play();
                    log(`${name} prestream wait ended: ${userPaused ? 'paused' : 'playback started'}`);
                }
                return true;
            }

            if (userPaused) {
                if (player.IsPlaying()) player.Pause();
                return true;
            }
            const playing = player.IsPlaying();
            const remainingMs = qualifiedTimeMs(player.GetEndTime()) - position;
            // Hold before native completion. bPauseAtEnd covers a long frame crossing the boundary.
            if ((playing || player.IsPaused()) && remainingMs <= Math.min(250, Math.max(80, intervalMs * 2))) {
                setPaused(true);
                heldAtEnd = true;
                log(name + ' holding final shot until manual return');
                return true;
            }
            if (playing) managedMusic?.update(position);
            if (isValid(camera)) {
                if (!streamingFailed) {
                    try {
                        followCamera(camera, position);
                        if (!streamingReported && isValid(streamingSource) && streamingSource.IsStreamingCompleted()) {
                            streamingReported = true;
                            log(name + ' background streaming completed for active camera');
                        }
                    } catch (error) {
                        streamingFailed = true;
                        log(name + ' background streaming: ' + error);
                    }
                }
            }
            return elapsed < 2 || playing;
        },
        finish,
    };
};
const linkedFaceClips = new Map();
const faceStatus = new Map([
    ['Seq-burnincense_cam03_Hun', 0],
    ['Seq-burnincense_cam04_Hun', 0],
    ['Seq-burnincense_cam06_Hun', 0],
    ['Seq-burnincense_cam10_Hun', 0],
]);
const sceneNames = new Map([
    ['burnincense', '上香'], ['scarecrow', '稻草人'], ['visagetree', '面孔树'],
    ['battle-start', '战斗开始'], ['battle-ok', '战斗胜利'], ['battle-fail', '战斗失败'], ['mask', '面具'],
]);

function chineseTitle(name, number) {
    const shot = name.match(/^Seq-?([a-z0-9-]+)_cam(\d+)(?:_|$)/i);
    if (shot) {
        const [, code, camera] = shot;
        const scene = code.match(/^(\d+)(?:-(.+))?$/);
        if (scene) {
            const [, id, part] = scene;
            const detail = part ? `·${sceneNames.get(part.toLowerCase()) || (/^\d+$/.test(part) ? `第${part}段` : part)}` : '';
            return `过场${id}${detail}·镜头${camera}`;
        }
        const [, key, part] = code.match(/^([a-z]+)(\d*)$/i) || [];
        const named = key && sceneNames.get(key.toLowerCase());
        return `${named ? named + part : `过场${code}`}·镜头${camera}`;
    }
    if (/^Hun_Unarmed_Idle_Ready/i.test(name)) return '空手备战·待机';
    if (/^Hun_Sequence_Headache_IdleLoop/i.test(name)) return '头痛·待机循环';
    if (/^Hun_Sc_Heartache_Walk_Loop/i.test(name)) return '心痛·行走循环';
    const heartache = name.match(/^Hun_Sc_Heartache_C(\d+(?:_\d+)?)(.*)$/i);
    if (heartache) return `心痛·片段${heartache[1]}${heartache[2] ? `·变体${heartache[2].match(/\d+$/)?.[0] || '一'}` : ''}`;
    const scene = name.match(/(?:^|_)Scn?_?(\d+)(?:_|$)/i);
    if (scene) return `过场${scene[1]}·主角${/_before$/i.test(name) ? '前段' : ''}`;
    return `主角过场片段${number}`;
}

function describeCutscene(path, index) {
    const name = path.split('.').at(-1);
    const number = String(index + 1).padStart(3, '0');
    const title = chineseTitle(name, number);
    const count = faceStatus.get(name);
    const faceLabel = count === undefined ? '面部待查' : count > 0 ? '有面部轨' : '未找到面部轨';
    return { path, name, group, faceLabel, label: `${number} ${title}｜${faceLabel}`, searchText: `${title} ${name} ${faceLabel}` };
}

exports.getCutsceneClips = () => catalog.map(describeCutscene);

function rememberFaceSections(path, sections) {
    const index = catalog.indexOf(path);
    if (index < 0) return;
    const shot = describeCutscene(path, index);
    const title = shot.label.split('｜')[0];
    linkedFaceClips.set(path, sections.map((part, i) => {
        const name = part.path.split('.').at(-1);
        return {
            name, path: part.path, group: faceGroup, faceOnly: true,
            faceSection: { start: part.faceOffset, end: part.faceOffset + (part.end - part.start) * part.rate, rate: part.rate },
            label: `${title} · 面部 ${i + 1} · ${name}`,
            searchText: `${shot.searchText} ${name}`,
        };
    }));
}

exports.getCutsceneFaceClips = function getCutsceneFaceClips(expressions) {
    const linked = [...linkedFaceClips.values()].flat();
    const linkedPaths = new Set(linked.map(clip => clip.path.toLowerCase()));
    const standalone = new Map();
    for (const clip of expressions) {
        if (clip.group !== '主角' || !clip.path) continue;
        const key = clip.path.toLowerCase();
        if (linkedPaths.has(key) || standalone.has(key)) continue;
        standalone.set(key, { ...clip, group: faceGroup, faceOnly: true, label: clip.label.replace(' 主角 · ', ' ') });
    }
    return [...linked.sort((a, b) => a.label.localeCompare(b.label, 'zh-CN', { numeric: true })), ...standalone.values()];
};

exports.startCutscene = function startCutscene(player, path, findFace, isValid, log) {
    const body = player.Mesh;
    const mode = UE.EAnimationMode;
    if (!isValid(body) || body.GetAnimationMode() !== mode.AnimationBlueprint) throw new Error('主角的身体动画当前不可用');
    const clip = UE.Object.Load(path);
    if (!isValid(clip) || !(clip.GetPlayLength() > 0)) throw new Error('无法读取原版过场动画');
    const length = clip.GetPlayLength();
    if (clip.GetName() === 'Seq016_cam03_Hun') {
        try { inspectCutsceneTurn(clip, log); }
        catch (error) { log(`cutscene head audit: ${error}`); }
    }
    let sections = [];
    try {
        const linked = findFaceSections(path, clip.GetPlayLength(), isValid, log);
        if (linked) {
            sections = linked;
            faceStatus.set(clip.GetName(), sections.length);
            rememberFaceSections(path, sections);
        }
    }
    catch (error) { log(`cutscene face lookup: ${path} ${error}`); }
    log(`cutscene body ${clip.GetName()}: ${sections.length} linked face sections`);

    let applied = false;
    let activeFace;
    let currentSection;
    let facePlaying = false;
    let lastPosition;
    const isAlive = () => isValid(body) && body.GetAnimationMode() === mode.AnimationSingleNode;

    function stopFace() {
        const face = activeFace;
        activeFace = undefined;
        facePlaying = false;
        face?.finish();
    }

    function finish() {
        try { stopFace(); }
        finally {
            if (applied && isAlive()) body.SetAnimationMode(mode.AnimationBlueprint, true);
            applied = false;
        }
    }

    function update(seconds) {
        if (!isAlive() || seconds >= length) return false;
        if (lastPosition !== seconds) body.SetPosition(seconds, false);
        lastPosition = seconds;
        const matching = sections.filter(part => seconds >= part.start && seconds < part.end);
        const section = matching.length === 1 ? matching[0] : undefined;
        try {
            if (section !== currentSection) {
                stopFace();
                currentSection = section;
                if (section) {
                    activeFace = findFace(loadExpression(section.path, isValid, true, true));
                    if (!activeFace) log(`cutscene face playback: no compatible head for ${section.path}`);
                }
            }
            if (activeFace && !activeFace.isAlive()) {
                log(`cutscene face playback: head graph became unavailable for ${section.path}`);
                stopFace();
            }
            if (activeFace && !facePlaying && activeFace.prepare()) {
                activeFace.apply(0);
                facePlaying = true;
                log(`cutscene face playing: ${section.path} at body time ${seconds.toFixed(3)}s`);
            }
            if (activeFace && facePlaying) activeFace.seek(section.faceOffset + (seconds - section.start) * section.rate);
        } catch (error) {
            stopFace();
            log(`cutscene face playback: ${currentSection?.path} ${error}`);
        }
        return true;
    }

    try {
        applied = true;
        body.SetAnimationMode(mode.AnimationSingleNode, false);
        body.SetAnimation(clip);
        const single = body.GetAnimInstance();
        if (!isValid(single) || (typeof single.GetAnimationAsset === 'function' && single.GetAnimationAsset() !== clip)) {
            throw new Error('这段过场动画与主角当前骨架不兼容');
        }
        body.Stop();
        body.SetPosition(0, false);
        return { update, finish };
    } catch (error) {
        finish();
        throw error;
    }
};

exports.inspectCutsceneFace = function inspectCutsceneFace(path, isValid, log) {
    const clip = UE.Object.Load(path);
    if (!isValid(clip)) throw new Error('过场片段无法读取');
    const sections = findFaceSections(path, clip.GetPlayLength(), isValid, log);
    if (!sections) return '暂时无法确认面部轨';
    faceStatus.set(clip.GetName(), sections.length);
    rememberFaceSections(path, sections);
    return sections.length ? `找到 ${sections.length} 段面部轨` : '未找到匹配的面部轨';
};
