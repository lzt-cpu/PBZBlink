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

exports.getFullCutscenes = function getFullCutscenes() {
    if (fullCutscenes) return fullCutscenes;
    const known = { name: 'Seq134', path: seq134Path, label: 'Seq134 · 新的约定' };
    const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
    if (!registry || registry.IsLoadingAssets()) return [known];
    const out = $ref(UE.NewArray(UE.AssetData));
    registry.GetAssetsByPath(generatedSequences, out, true, true);
    const entries = $unref(out);
    const roots = new Map();
    const controlScenes = new Set();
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
                controlScenes.add(scene);
            }
        } else if (AssetClassPath.AssetName === 'AnimSequence' && /[_-]Hun$/i.test(name)) {
            hunScenes.add(scene);
        }
    }
    fullCutscenes = [known, ...[...roots.values()].filter(clip => clip.name !== 'Seq134' &&
        controlScenes.has(clip.name) && hunScenes.has(clip.name)).sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { numeric: true }))];
    return fullCutscenes;
};

const duanhunMap = 'PBZ_Duanhun_WP';
const cutsceneMaps = new Map([[seq134Path, duanhunMap]]);
const mapName = path => String(path || '').split('/').at(-1).split(/[.:]/)[0];
const isPersistentMap = name => /^PBZ_[^/]+_WP$/i.test(name);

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
    const { manager, bells } = getTravelBells(game, isValid);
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
        if (key === current) return { ...option, label: option.label + '（当前地图）' };
        if (reachable.has(key)) return option;
        return { ...option, label: option.label + '（无可用铃铛）' };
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

exports.travelToCutscene = function travelToCutscene(game, clip, map, isValid, log) {
    const { manager, bells } = getTravelBells(game, isValid);
    if (manager.IsInBrokenBellState?.()) throw new Error('当前状态无法使用铃铛传送');
    const available = bells.filter(bell => bell.map.toLowerCase() === map.toLowerCase());
    if (!available.length) throw new Error('目标地图没有已解锁且可传送的铃铛');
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
};

function getRegisteredWorlds(registry) {
    const worldType = new UE.TopLevelAssetPath();
    worldType.PackageName = '/Script/Engine';
    worldType.AssetName = 'World';
    const out = $ref(UE.NewArray(UE.AssetData));
    registry.GetAssetsByClass(worldType, out, false);
    return $unref(out);
}

function inspectSceneDependencies(sequence, isValid, log) {
    const registry = UE.AssetRegistryHelpers.GetAssetRegistry();
    if (!isValid(registry) || registry.IsLoadingAssets()) return [];
    const options = new UE.AssetRegistryDependencyOptions();
    options.bIncludeSoftPackageReferences = true;
    options.bIncludeHardPackageReferences = true;
    options.bIncludeGamePackageReferences = true;
    const packages = new Set();
    const levelNames = new Set();
    let hasHunFace = false;
    const hunFace = /^hun_Face_ControlBoard_/i;
    function scan(current) {
        if (!isValid(current) || !isValid(current.MovieScene) || packages.size >= 64) return;
        const path = UE.KismetSystemLibrary.GetPathName(current).split('.')[0];
        if (packages.has(path)) return;
        packages.add(path);
        const scene = current.MovieScene;
        function readTracks(tracks) {
            for (let i = 0; tracks && i < tracks.Num(); i++) {
                const track = tracks.Get(i);
                if (!isValid(track)) continue;
                const type = track.GetClass().GetName();
                if (type.includes('ControlRigParameterTrack')) {
                    const rig = track.ControlRig;
                    if (isValid(rig) && hunFace.test(rig.GetClass().GetName())) hasHunFace = true;
                    const sections = track.Sections;
                    for (let j = 0; !hasHunFace && sections && j < sections.Num(); j++) {
                        const section = sections.Get(j);
                        const rigClass = isValid(section) ? section.ControlRigClass : undefined;
                        if (isValid(rigClass) && hunFace.test(rigClass.GetName())) hasHunFace = true;
                    }
                }
                if (!/SubTrack|CinematicShotTrack|LevelVisibilityTrack/.test(type)) continue;
                const sections = track.Sections;
                for (let j = 0; sections && j < sections.Num(); j++) {
                    const section = sections.Get(j);
                    if (!isValid(section) || section.IsActive?.() === false) continue;
                    if (type.includes('LevelVisibilityTrack')) {
                        const names = section.GetLevelNames?.();
                        for (let k = 0; names && k < names.Num(); k++) levelNames.add(names.Get(k));
                    } else {
                        scan(section.GetSequence?.() || section.SubSequence);
                    }
                }
            }
        }
        readTracks(scene.Tracks);
        const bindings = scene.ObjectBindings;
        for (let i = 0; bindings && i < bindings.Num(); i++) readTracks(bindings.Get(i).Tracks);
    }
    scan(sequence);

    const nearby = new Set();
    for (const pkg of packages) {
        const deps = $ref(UE.NewArray(UE.BuiltinName));
        const refs = $ref(UE.NewArray(UE.BuiltinName));
        registry.K2_GetDependencies(pkg, options, deps);
        registry.K2_GetReferencers(pkg, options, refs);
        for (const out of [deps, refs]) {
            const list = $unref(out);
            for (let i = 0; i < list.Num(); i++) nearby.add(list.Get(i));
        }
    }
    const worlds = getRegisteredWorlds(registry);
    const hits = [];
    for (let i = 0; i < worlds.Num(); i++) {
        const { AssetName, PackageName } = worlds.Get(i);
        if (nearby.has(PackageName) || levelNames.has(AssetName) || levelNames.has(PackageName)) hits.push(PackageName);
    }
    log(sequence.GetName() + ' scene dependencies: visibility=' + [...levelNames].join(',') +
        ' | world candidates=' + hits.slice(0, 24).join(',') + ' | hun face rig=' + hasHunFace);
    return hits;
}

exports.resolveCutsceneMap = function resolveCutsceneMap(path, isValid, log) {
    if (cutsceneMaps.has(path)) return cutsceneMaps.get(path);
    const sequence = UE.Object.Load(path);
    if (!isValid(sequence)) throw new Error('无法加载原版过场');
    const worlds = inspectSceneDependencies(sequence, isValid, log);
    const persistentMaps = [...new Set(worlds.map(mapName).filter(isPersistentMap))];
    if (persistentMaps.length !== 1) return undefined;
    cutsceneMaps.set(path, persistentMaps[0]);
    return persistentMaps[0];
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
        pending = cues.filter(disableNativeCue).sort((a, b) => a.start - b.start);
    } catch (error) { log(`Cutscene music setup: ${error}`); }
    if (!sections.size) return undefined;
    for (const cue of pending || []) {
        log(`Cutscene managed audio ${cue.name}: ${Math.round(cue.start)}-${Math.round(cue.end)}ms, native stop at section end=${cue.stopAtEnd}`);
    }
    const playing = new Map();

    function stopCue(id, cue, fade) {
        if (cue.story && isValid(music) && music.CurPlayingID_Story === id) {
            music.ClearMusic(fade, false, true);
        } else if (isValid(sound)) {
            sound.PBZStopPlayingID(id, fade);
        }
    }

    function playCue(cue, position) {
        const listener = sound.CurrentListenerComponent;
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
        log(`Cutscene global music fallback ${cue.name} at ${Math.round(position)}ms: playing ID=${id}`);
    }

    return {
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
            log(`Seq001-1 camera ${cameraName} at ${Math.round(position)}ms: music ${tracks.join(', ') || '(no active ID)'}${liveMusic}`);
        },
        finish() {
            for (const [id, cue] of playing) {
                try { stopCue(id, cue, 0.15); }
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

exports.startFullCutscene = function startFullCutscene(game, pawn, path, isValid, log) {
    if (!exports.isGrounded(pawn, isValid)) throw new Error('请等角色站稳后再播放完整过场');
    const movement = pawn.CharacterMovement;
    const landingTransform = pawn.GetTransform();
    const landingLevel = pawn.GetLevel();
    const landingMode = movement.MovementMode;
    const sequence = UE.Object.Load(path);
    if (!isValid(sequence)) throw new Error('无法加载原版过场');
    const name = sequence.GetName();
    const subsystems = UE.SubsystemBlueprintLibrary;
    const manager = subsystems.GetWorldSubsystem(game, UE.PBZLevelSequenceManager.StaticClass());
    if (isValid(manager) && manager.IsInSequence()) throw new Error('请等待当前游戏过场结束');
    const sound = subsystems.GetWorldSubsystem(game, UE.PBZSoundFXSubsystem.StaticClass());
    const musicClass = UE.MusicSubsystem?.StaticClass();
    const music = isValid(musicClass) ? subsystems.GetWorldSubsystem(game, musicClass) : undefined;
    const settings = new UE.MovieSceneSequencePlaybackSettings();
    settings.PlayRate = 1;
    settings.bDisableMovementInput = true;
    settings.bDisableLookAtInput = true;
    settings.bHidePlayer = true;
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

    function qualifiedTimeMs(time) {
        const rate = time?.Rate;
        if (!rate) return undefined;
        if (!(rate.Numerator > 0 && rate.Denominator > 0)) return undefined;
        return 1000 * (time.Time.FrameNumber.Value + time.Time.SubFrame) * rate.Denominator / rate.Numerator;
    }

    function restoreLanding() {
        if (!hasStarted || !isValid(pawn) || !isValid(movement) ||
            !isValid(game) || UE.GameplayStatics.GetPlayerPawn(game, 0) !== pawn || pawn.GetLevel() !== landingLevel) return;
        if (!pawn.K2_SetActorTransform(landingTransform, false, $ref(), true)) {
            throw new Error('无法恢复过场播放前的位置');
        }
        movement.StopMovementImmediately();
        if (!movement.IsMovingOnGround()) movement.SetMovementMode(landingMode, 0);
        log(name + ' restored pre-play location in current map');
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

    function restoreGameplayAudio() {
        if (previousSoundState === undefined || !isValid(sound)) return;
        if (isValid(manager) && manager.IsInSequence() && manager.GetCurrentSequenceSessionId() !== sessionId) return;
        sound.bInSequence = previousSoundState;
        if (!hasStarted || previousSoundState) return;
        try {
            sound.FadeInAllSoundExceptUI(0.15);
        } catch (error) { log(`${name} gameplay audio restore: ${error}`); }
        for (const method of ['OnPlayerRoomChanged', 'UpdateSpatialAudioVolumes', 'UpdateAllAmbState', 'UpdateDistanceRTPCs']) {
            try { sound[method]?.(); }
            catch (error) { log(`${name} gameplay audio ${method}: ${error}`); }
        }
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
                const controller = UE.GameplayStatics.GetPlayerController(game, 0);
                const localPlayer = isValid(controller) ? controller.Player : undefined;
                const settings = isValid(localPlayer) ? localPlayer.GetSharedSettings() : undefined;
                if (isValid(settings)) {
                    for (const { field, channel, getter } of replayMixParameters) {
                        if (!channel || restoredFields.has(field)) continue;
                        const value = settings[getter]();
                        if (!Number.isFinite(value)) continue;
                        sound.SetAudioVolume(UE.EAudioVolumeType[channel], value);
                        configured++;
                    }
                }
            } catch (error) { log(`${name} configured audio restore: ${error}`); }
        }
        log(`${name} restored gameplay mix: ${restoredFields.size}/${previousMix.length} captured parameters, ${configured} settings channels`);
    }

    function finish(reason) {
        if (finished) return;
        finished = true;
        const reasons = UE.EPBZSequenceFinalizeReason;
        try {
            if (isValid(player) && player.IsPlaying()) {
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
                    try { restoreLanding(); }
                    finally {
                        try { releaseStreamingSource(); }
                        finally { if (isValid(actor)) actor.K2_DestroyActor(); }
                    }
                } finally {
                    try { managedMusic?.finish(); }
                    finally { restoreGameplayAudio(); }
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
    try {
        streamLanding();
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
        if (name === 'Seq001-1') managedMusic = prepareReplayMusic(path, sound, music, previousMix, isValid, log);
        hasStarted = true;
        player.Play();
    } catch (error) {
        finish(UE.EPBZSequenceFinalizeReason.Abort);
        throw error;
    }
    return {
        usesNativeVoice: sessionId != null,
        startMs: qualifiedTimeMs(player.GetStartTime?.()) ?? 0,
        completeQte() {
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
            const playing = player.IsPlaying();
            const position = qualifiedTimeMs(player.GetCurrentTime());
            if (playing) {
                managedMusic?.update(position);
                const remainingMs = qualifiedTimeMs(player.GetEndTime()) - position;
                // Stop before Sequencer fires OnFinished so the replay uses the same exit as Esc.
                const stopWindowMs = Math.min(250, Math.max(80, intervalMs * 2));
                if (remainingMs >= 0 && remainingMs <= stopWindowMs) {
                    log(`${name} stopping replay explicitly at ${Math.round(remainingMs)}ms before native finish`);
                    return false;
                }
            }
            const camera = player.GetActiveCameraComponent();
            if (isValid(camera)) {
                if (!cameraConfirmed) {
                    cameraConfirmed = true;
                    log(name + ' full playback: bound original camera');
                }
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
            if (!cameraConfirmed && elapsed >= 2) throw new Error('当前地图未能绑定过场镜头');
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
