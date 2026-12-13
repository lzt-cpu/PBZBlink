'use strict';

const UE = require('ue');
const { argv, $ref, $unref } = require('puerts');
const { createBlinkClock } = require('./clock');
const { openFaceGraph, loadExpression } = require('./face-graph');
const { getExpressions } = require('./expression-catalog');
const { createIntervalPanel } = require('./panel');
const { resolveDialogue, startDialogue, getSeq134Dialogue, getFullCutsceneSubtitles } = require('./dialogue');
const { startCutscene, startFullCutscene, attachNativePlayback, getPlayerMap, resolveCutsceneMap, travelToCutscene,
    isGrounded, cutsceneGroup, tickReplayAudio, tickMapAudit, saveMapAudit } = require('./cutscene-playback');
const { createIdleGaze } = require('./idle-gaze');
const { createAvatarLod } = require('./avatar-lod');
const { createSceneLod } = require('./scene-lod');
const { createSeq134CurveBridge } = require('./seq134-curve-bridge');
const { createMonsterRefresh } = require('./monster-refresh');
const { GameplayStatics, KismetSystemLibrary } = UE;
const log = message => console.log(`[PBZBlink] ${message}`);

let game;
let player;
let enabled = true;
let bWasDown = false;
let panelKeyWasDown = false;
let escapeWasDown = false;
let status;
let statusTimer;
let errorMessage = '';
let probedFace = false;
let autoPlayChecked = false;
let expression;
let cutsceneTravel;
let blockNative = false;
let skipOwner;

function restoreNativeSequences() {
    if (!skipOwner) return;
    if (isValid(skipOwner)) {
        try {
            skipOwner.SetForceSkipAllSequence(false);
            if (skipOwner.GetForceSkipAllSequence()) throw new Error('原生跳过开关仍然开启');
        } catch (error) {
            log('Native sequence restore failed: ' + error);
            return;
        }
    }
    skipOwner = undefined;
    log('Native sequence skip restored');
}

function blockNativeSequences() {
    if (!blockNative) return;
    const pipeline = UE.SubsystemBlueprintLibrary.GetGameInstanceSubsystem(game, UE.EventPipelineGameInstance.StaticClass());
    if (!isValid(pipeline)) throw new Error('原生剧情系统未就绪');
    // Only revert changes made by this mod.
    if (pipeline.GetForceSkipAllSequence()) return;
    skipOwner = pipeline;
    pipeline.SetForceSkipAllSequence(true);
    if (!pipeline.GetForceSkipAllSequence()) throw new Error('游戏未启用原生剧情跳过开关');
    log('Native sequence skip enabled for replay');
}

function setBlockNative(value) {
    blockNative = Boolean(value);
    if (!blockNative) return restoreNativeSequences();
    if (cutsceneTravel || (expression?.fullPath && !expression.cutscene.native)) {
        try { blockNativeSequences(); }
        catch (error) {
            blockNative = false;
            restoreNativeSequences();
            throw error;
        }
    }
}
let preBlinkEyePose;
let eyeContactActive = false;

function isValid(object) {
    if (object == null) return false;
    try {
        return KismetSystemLibrary.IsValid(object);
    } catch (error) {
        if (/invalid object/i.test(String(error))) return false;
        throw error;
    }
}

function probeControlRigs(label, outer) {
    try {
        const rigs = UE.ControlRig.FindControlRigs(outer, null);
        log(`face probe ${label} control rigs=${rigs.Num()}`);
        for (let index = 0; index < rigs.Num(); index++) {
            const rig = rigs.Get(index);
            if (!isValid(rig)) continue;
            const hierarchy = rig.GetHierarchy();
            const controls = isValid(hierarchy) ? hierarchy.GetControlKeys(false) : undefined;
            const names = [];
            for (let control = 0; controls && control < Math.min(controls.Num(), 20); control++) {
                names.push(controls.Get(control).Name);
            }
            log(`face probe ${label} rig ${rig.GetName()} ${rig.GetClass().GetName()} controls=${controls?.Num() ?? 0} sample=${names.join(',')}`);
        }
    } catch (error) { log(`face probe ${label} rigs failed: ${error}`); }
}

function probeCurveNames(label, graph) {
    if (!isValid(graph)) return;
    try {
        const out = $ref(UE.NewArray(UE.BuiltinName));
        graph.GetAllCurveNames(out);
        const names = [];
        const values = $unref(out);
        for (let index = 0; index < values.Num(); index++) {
            const name = values.Get(index);
            if (/^CTRL_(?:expressions_|.*(?:jaw|brow|mouth|eye|lip|tongue))/i.test(name)) names.push(name);
        }
        log(`face probe ${label} graph=${graph.GetClass().GetName()} curves=${values.Num()} facialSample=${names.slice(0, 36).join(',')}`);
    } catch (error) { log(`face probe ${label} curves failed: ${error}`); }
}

function probePostCurveNodes(post) {
    if (!isValid(post)) return;
    for (const suffix of ['', '_1', '_2', '_3', '_4', '_5', '_6']) {
        try {
            const node = post[`AnimGraphNode_ModifyCurve${suffix}`];
            if (!node) continue;
            const names = [];
            for (let index = 0; index < Math.min(node.CurveNames?.Num?.() ?? 0, 12); index++) names.push(node.CurveNames.Get(index));
            log(`face probe post modify curve${suffix}: mode=${node.ApplyMode}, alpha=${node.Alpha}, curves=${node.CurveMap?.Num?.() ?? 0}, names=${names.join(',')}`);
        } catch (error) { log(`face probe post modify curve${suffix} failed: ${error}`); }
    }
}

function findFace(source) {
    const components = player.K2_GetComponentsByClass(UE.SkeletalMeshComponent.StaticClass());
    for (let i = 0; i < components.Num(); i++) {
        const component = components.Get(i);
        if (!isValid(component) || !component.IsVisible() || component.bHiddenInGame) continue;
        const mesh = component.GetSkeletalMeshAsset();
        if (!isValid(mesh) || !/head|face/i.test(mesh.GetName())) continue;
        const blink = openFaceGraph(component, mesh, isValid, log, source);
        if (blink) return blink;
    }
    return undefined;
}

const gaze = createIdleGaze(findFace, isValid, log);
const avatarLod = createAvatarLod(isValid, log);
const idleBody = require('./idle-body').createIdleBody(isValid, log);
const replayGround = require('./replay-ground').createReplayGround(isValid, log, showStatus);
const sceneLod = createSceneLod(() => game, isValid, log);
const seq134CurveBridge = createSeq134CurveBridge(isValid, log, findFace);
const idleFace = { interval: 10, clip: undefined, since: 0, ended: 0 };
const idleStore = require('./idle-face-store').createStore(idleFace, log);
function setIdleFace(clip) {
    if (expression?.idle || (clip && expression?.seq134)) stopExpression();
    idleFace.clip = clip;
    idleFace.ended = idleFace.since = 0;
}

function tickIdleFace(now) {
    const clip = idleFace.clip;
    if (!clip) return;
    if (expression && !expression.idle) {
        idleFace.since = 0;
        return;
    }
    try {
        const manager = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.PBZLevelSequenceManager.StaticClass());
        const anim = isValid(player.Mesh) ? player.Mesh.GetAnimInstance() : undefined;
        if (cutsceneTravel || (isValid(manager) && manager.IsInSequence()) || !isValid(anim) || anim.PlayerInLevelSeq) {
            idleFace.since = 0;
            if (expression?.idle) stopExpression();
            return;
        }
        if (expression) return;
        if (!idleFace.since) idleFace.since = now;
        if (now - idleFace.since < 500 || now - idleFace.ended < idleFace.interval * 1000) return;
        playExpression(clip);
    } catch (error) {
        setIdleFace(undefined);
        log('idle face stopped: ' + error);
        showStatus('待机表情已停用 ' + String(error.message || error));
    }
}
const monsterRefresh = createMonsterRefresh(() => game, () => player, isValid, log);
const bossMusic = require('./boss-music').createBossMusic(isValid, log);
const clock = createBlinkClock(now => {
    preBlinkEyePose = gaze.sharedBlinkPose(now);
    const sharedBlink = gaze.blinkWithTrackingPose(now, preBlinkEyePose);
    if (sharedBlink) return sharedBlink;
    gaze.reset();
    return findFace();
});
const blinkFile = UE.KismetSystemLibrary.GetProjectDirectory().replace(/[\\/]+$/, '') +
    '/PBZModLoader/PBZBlink-blink.json';
try {
    if (UE.BlueprintPathsLibrary.FileExists(blinkFile)) {
        const out = $ref('');
        if (!UE.EasyCsv.LoadStringFromLocalFile(blinkFile, out)) throw Error('读取失败');
        const saved = JSON.parse($unref(out).replace(/^\uFEFF/, ''));
        if (saved.version !== 1 || typeof saved.enabled !== 'boolean') throw Error('配置无效');
        clock.setIntervalMs(saved.intervalMs, Date.now());
        enabled = saved.enabled;
    }
} catch (error) { log('blink load: ' + error); }
function saveBlink() {
    try {
        const json = JSON.stringify({ version: 1, enabled, intervalMs: clock.getIntervalMs() });
        if (!UE.EasyCsv.SaveStringToFileWithFullPath(json, blinkFile)) throw Error('写入失败');
    } catch (error) {
        log('blink save: ' + error);
        throw Error('眨眼设置已生效，但未能保存到本地');
    }
}
function setBlinkEnabled(value) {
    if (enabled === value) return;
    enabled = value;
    clock.reset();
    saveBlink();
}
const intervalPanel = createIntervalPanel(clock.getIntervalMs, milliseconds => {
    clock.setIntervalMs(milliseconds, Date.now());
    saveBlink();
    log(`blink interval applied: ${clock.getIntervalMs()} ms`);
}, () => getExpressions(isValid, log), playExpression, stopFromPanel, isValid, log, gaze, avatarLod, sceneLod,
    monsterRefresh.refresh, {
        idleBody,
        blinkEnabled: () => enabled,
        setBlinkEnabled,
        idleFace,
        setIdleFace(clip) {
            idleStore.save(clip);
            setIdleFace(clip);
        },
        setIdleInterval: idleStore.interval,
        returnFull,
        blocksNative: () => blockNative,
        setBlockNative,
        traveling: () => Boolean(cutsceneTravel),
        fullProgress(path) {
            if (cutsceneTravel && cutsceneTravel.clip.path === path) return {
                loading: cutsceneTravel.stream ? '正在原地加载过场场景' :
                    cutsceneTravel.loadingEnded ? '已抵达，正在等待主角就绪' : '正在加载过场地图',
                queued: cutsceneTravel.position,
            };
            if (!expression?.fullPath || expression.fullPath !== path) return;
            const scene = expression.cutscene;
            return { duration: scene.durationMs, position: expression.fullPosition, paused: scene.isPaused(), held: scene.heldAtEnd(),
                loading: scene.loadingStage(), ready: scene.ready(), queued: expression.pendingSeek };
        },
        pauseFull(path, value) {
            const playback = expression;
            if (!playback?.fullPath || playback.fullPath !== path) throw new Error('请先播放所选过场');
            playback.cutscene.setPaused(value);
            for (const voice of playback.activeVoices || []) {
                try { voice.pauseVoice?.(value); } catch (error) { log('Cutscene voice pause: ' + error); }
            }
        },
        seekFull(path, fraction) {
            if (cutsceneTravel?.clip.path === path) cutsceneTravel.position = fraction;
            const playback = expression;
            if (!playback?.fullPath || playback.fullPath !== path) return;
            if (!playback.cutscene.ready()) playback.pendingSeek = fraction;
            else seekFullPlayback(playback, fraction);
        },
        duration: seq134CurveBridge.duration,
        isPaused: seq134CurveBridge.isPaused,
        getBlendOut: seq134CurveBridge.getBlendOut,
        setBlendOut: seq134CurveBridge.setBlendOut,
        getBlendIn: seq134CurveBridge.getBlendIn,
        setBlendIn: seq134CurveBridge.setBlendIn,
        position: seq134CurveBridge.position,
        seek(clip, position, speed) {
            if (seq134CurveBridge.position(clip.name) !== undefined) {
                this.adjust(clip.name, position);
                return;
            }
            if (cutsceneTravel || (expression && !expression.seq134)) {
                throw new Error('请先停止当前过场或台词');
            }
            const hold = !expression || seq134CurveBridge.isPaused();
            playExpression({ ...clip, position, speed });
            if (hold) this.setPaused(clip.name, true);
            return hold ? '已定格' : '正在播放';
        },
        setPaused(name, paused) {
            seq134CurveBridge.setPaused(name, paused);
            if (expression?.idle) expression.idle = false;
            if (paused && expression?.seq134) stopSeq134Dialogue(expression);
        },
        adjust(name, position, speed) {
            if (!seq134CurveBridge.adjust(name, position, speed)) return;
            if (expression?.idle) expression.idle = false;
            if (expression?.seq134 && (position != null || speed !== expression.speed)) {
                if (speed != null) expression.speed = speed;
                stopSeq134Dialogue(expression);
                expression.nextCue = 0;
            }
        },
    });

function seekFullPlayback(playback, fraction) {
    const target = playback.cutscene.seek(fraction);
    stopSeq134Dialogue(playback);
    playback.fullPosition = target - playback.cutscene.startMs;
    playback.seekTarget = target;
    playback.nextCue = 0;
    while (playback.cues[playback.nextCue]?.end <= target) playback.nextCue++;
}

const isPrologue = map => /^PBZ_(?:WP_ZhuLinGuWu|ZhuLinGuWu_WP)$/i.test(map);

function connectPrologue(manager, clip, position) {
    const scene = attachNativePlayback(manager, clip, isValid, log);
    if (!scene) return false;
    stopExpression();
    expression = { cutscene: scene, startedAt: Date.now(), cues: [], nextCue: 0,
        fullPath: clip.path, fullPosition: (scene.positionMs() ?? scene.startMs) - scene.startMs };
    if (position != null) seekFullPlayback(expression, position);
    return true;
}

function returnFull() {
    if (!cutsceneTravel && !expression?.fullPath) return '当前没有正在加载或播放的过场';
    endPlayback();
    return '已退出过场';
}

function stopFromPanel() {
    if (expression?.seq134 && seq134CurveBridge.fadeOut(Date.now())) {
        stopSeq134Dialogue(expression);
        return;
    }
    endPlayback();
}

function endPlayback() {
    clearCutsceneTravel();
    stopExpression();
}

function unloadReplayLevel(level) {
    if (!level || !isValid(level)) return;
    try {
        level.SetShouldBeVisible(false);
        level.SetShouldBeLoaded(false);
        level.SetIsRequestingUnloadAndRemoval(true);
    } catch (error) { log('Replay level cleanup: ' + error); }
}

function clearCutsceneTravel() {
    const trip = cutsceneTravel;
    cutsceneTravel = undefined;
    unloadReplayLevel(trip?.stream);
    if (trip) restoreNativeSequences();
    if (!trip?.onLoadingEnded || !isValid(trip.game)) return;
    try { trip.game.OnEndLoadingScreen.Remove(trip.onLoadingEnded); }
    catch (error) { log(`cutscene loading listener cleanup: ${error}`); }
}

function stopExpression(audioTransfer) {
    const previous = expression;
    if (previous?.idle) idleFace.ended = Date.now();
    expression = undefined;
    if (!previous) return;
    if (previous.seq134) {
        try { seq134CurveBridge.stop(); }
        catch (error) { log(`Seq134 stop: ${error}`); }
        finally { stopSeq134Dialogue(previous); }
        return;
    }
    if (previous.fullPath) {
        restoreNativeSequences();
        try { stopSeq134Dialogue(previous); }
        catch (error) { log('Cutscene subtitle cleanup: ' + error); }
        try { previous.cutscene.finish(undefined, audioTransfer); }
        finally {
            unloadReplayLevel(previous.stream);
            replayGround.finish();
        }
        return;
    }
    try { previous.face?.finish(); }
    finally {
        try { previous.cutscene?.finish(); }
        finally {
            try { stopSeq134Dialogue(previous); }
            finally {
                try { previous.stopVoice?.(); }
                finally { previous.hideSubtitle?.(); }
            }
        }
    }
}

function stopSeq134Dialogue(playback) {
    const line = playback.activeLine;
    playback.activeLine = undefined;
    const voices = playback.activeVoices;
    playback.activeVoices = undefined;
    try {
        for (const voice of voices || []) {
            try { if (!voice.voiceEnded) voice.stopVoice?.(); }
            catch (error) { log('Cutscene voice stop: ' + error); }
        }
    } finally {
        line?.hideSubtitle?.();
    }
}

function tickSeq134Dialogue(playback, elapsed) {
    if (elapsed === undefined) return;
    const now = Date.now();
    for (const voice of playback.activeVoices || []) {
        if (!voice.checkVoice || now < voice.checkVoiceAt) continue;
        try { voice.checkVoice(); }
        catch (error) { log(`cutscene voice position check: ${error}`); }
        finally { voice.checkVoice = undefined; }
    }
    const active = playback.activeLine;
    if (active?.hideSubtitle && elapsed >= active.end) {
        active.hideSubtitle();
        active.hideSubtitle = undefined;
    }
    const cues = playback.cues;
    if (playback.nextCue >= cues.length || cues[playback.nextCue].start > elapsed) return;
    playback.activeVoices = (playback.activeVoices || []).filter(voice => !voice.voiceEnded || voice.checkVoice);
    while (cues[playback.nextCue]?.start <= elapsed) {
        const cue = cues[playback.nextCue++];
        if (elapsed >= cue.end) {
            if (playback.cutscene && cue.playVoice) log(`Cutscene voice fallback expired: ${cue.line.key}`);
            continue;
        }
        try {
            // Native voice events cannot seek or follow a variable animation rate.
            const playVoice = cue.playVoice && !(playback.seekTarget > cue.start + 150) && (!playback.seq134 ||
                (playback.speed === 1 && elapsed - cue.start < 100));
            const dialogue = playVoice ? resolveDialogue(cue.line.key, isValid, log, cue.line) :
                { text: cue.line.text };
            const state = { end: cue.end };
            if (dialogue.text) {
                playback.activeLine?.hideSubtitle?.();
                playback.activeLine = state;
            }
            try { startDialogue(game, player, dialogue, isValid, state, log, Boolean(playback.cutscene)); }
            finally { if (state.stopVoice) playback.activeVoices.push(state); }
            if (playback.cutscene && cue.playVoice) {
                log(`Cutscene voice fallback ${state.stopVoice ? 'started' : 'unavailable'}: ${cue.line.key}`);
            }
        } catch (error) {
            log(`cutscene dialogue ${cue.line.key}: ${error}`);
        }
    }
}

function playExpression({ path, name, label, line, group, faceOnly, faceSection, seq134, extracted, fullCutscene, travelMap, position, speed, idle }) {
    if (!isValid(player) || GameplayStatics.IsGamePaused(game)) throw new Error('请在可操作的场景里播放');
    gaze.reset();
    preBlinkEyePose = undefined;
    if (!idle) eyeContactActive = false;
    if (fullCutscene) {
        idleBody.release();
        if (cutsceneTravel) return '正在加载过场地图，加载完成后自动播放';
        const target = travelMap ?? resolveCutsceneMap(fullCutscene.path, game, isValid, log);
        if (isPrologue(getPlayerMap(player, isValid)) && (!expression?.fullPath || expression.cutscene.native) &&
            (!target || isPrologue(target))) {
            const manager = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.PBZLevelSequenceManager.StaticClass());
            if (isValid(manager) && manager.IsInSequence()) {
                if (expression?.cutscene?.native && expression.fullPath === fullCutscene.path && expression.cutscene.ready()) {
                    seekFullPlayback(expression, 0);
                    expression.cutscene.setPaused(false);
                    return '正在重播原生序章';
                }
                if (connectPrologue(manager, fullCutscene)) return '已连接原生序章进度条';
                throw new Error('原生剧情尚未就绪或与所选过场不符');
            }
        }
        if (target === undefined) throw new Error('无法确认原场景，请在下拉框指定目标地图');
        log(`${fullCutscene.name} playback map: current=${getPlayerMap(player, isValid)}, target=${target || 'stay'}`);
        const reuse = travelMap == null && expression?.fullPath === fullCutscene.path &&
            expression.streamTarget === target && expression.stream && isValid(expression.stream) &&
            expression.stream.IsLevelVisible() ? expression.stream : undefined;
        const changeMap = !reuse && target && getPlayerMap(player, isValid).toLowerCase() !== target.toLowerCase();
        const switching = !changeMap && Boolean(expression?.fullPath);
        const audioTransfer = switching ? {} : undefined;
        if (reuse) {
            log(fullCutscene.name + ' reusing streamed scene -> ' + target);
            expression.stream = undefined;
        }
        try {
            stopExpression(audioTransfer);
            clock.reset();
        } catch (error) {
            unloadReplayLevel(reuse);
            throw error;
        }
        if (changeMap) {
            const trip = { clip: fullCutscene, target, game, position, deadline: Date.now() + 120000 };
            trip.onLoadingEnded = () => {
                if (cutsceneTravel !== trip) return;
                trip.loadingEnded = true;
                log(`${trip.clip.name} travel: loading screen ended`);
            };
            cutsceneTravel = trip;
            try {
                blockNativeSequences();
                if (travelMap == null) {
                    trip.onLoadingEnded = undefined;
                    trip.stream = travelToCutscene(game, fullCutscene, target, isValid, log, true);
                } else {
                    game.OnEndLoadingScreen.Add(trip.onLoadingEnded);
                    trip.direct = travelToCutscene(game, fullCutscene, target, isValid, log) === 'direct';
                }
            } catch (error) {
                clearCutsceneTravel();
                throw error;
            }
            const status = trip.stream ? '正在原地加载过场场景' : '正在加载过场地图，加载完成后自动播放';
            showStatus(status);
            return status;
        }
        let cutscene;
        try {
            replayGround.begin(player, fullCutscene.name, switching);
            cutscene = startFullCutscene(game, player, fullCutscene.path, isValid, log, position, audioTransfer);
            blockNativeSequences();
        }
        catch (error) {
            unloadReplayLevel(reuse);
            restoreNativeSequences();
            try { cutscene?.finish(); } catch (cleanup) { log('Replay cleanup: ' + cleanup); }
            audioTransfer?.restore?.();
            replayGround.finish();
            throw error;
        }
        let cues = [];
        try { cues = getFullCutsceneSubtitles(fullCutscene.path, isValid, log, cutscene.usesNativeVoice); }
        catch (error) { log(`${fullCutscene.name} full subtitles: ${error}`); }
        expression = { cutscene, startedAt: Date.now(), cues, nextCue: 0,
            stream: reuse, streamTarget: reuse ? target : undefined,
            fullPath: fullCutscene.path, fullPosition: cutscene.initialMs - cutscene.startMs };
        if (position > 0) {
            const target = cutscene.initialMs;
            expression.seekTarget = target;
            while (cues[expression.nextCue]?.end <= target) expression.nextCue++;
        }
        const status = `正在加载完整过场 ${fullCutscene.name}`;
        showStatus(status);
        return status;
    }
    if (seq134 || extracted) {
        stopExpression();
        clock.reset();
        seq134CurveBridge.play(Date.now(), name, extracted, position, speed, idle);
        let cues = [];
        try { if (seq134 && !idle) cues = getSeq134Dialogue(name, isValid, log); }
        catch (error) { log(`Seq134 subtitle timeline: ${error}`); }
        expression = { seq134: true, idle: !!idle, name: label, cues, nextCue: 0, speed: speed ?? 1 };
        if (!idle) showStatus(`正在播放面部动画 ${label}`);
        return;
    }
    if (group === cutsceneGroup) {
        idleBody.release();
        stopExpression();
        clock.reset();
        const cutscene = startCutscene(player, path, findFace, isValid, log);
        expression = { cutscene, startedAt: Date.now() };
        showStatus(`正在播放原版过场动画 ${label}`);
        return;
    }
    let dialogue;
    if (!faceOnly) {
        try { dialogue = resolveDialogue(path, isValid, log, line); }
        catch (error) { log(`dialogue lookup: ${error}`); }
    }
    const allowDialogueOnly = hasDialogue(dialogue);
    let source;
    if (path) {
        try { source = loadExpression(path, isValid, false, Boolean(faceOnly)); }
        catch (error) {
            if (!allowDialogueOnly) throw error;
            log(`${group}表情加载失败 ${path} ${error}`);
        }
    }
    let faceDuration;
    if (source && faceSection) {
        const end = Math.min(source.end, faceSection.end);
        const { start, rate } = faceSection;
        if (!(start >= 0 && end > start && rate > 0)) throw new Error('这段过场的面部轨时间范围无效');
        source = { ...source, start, end, playRate: rate };
        faceDuration = 1000 * (end - start) / rate;
    }
    stopExpression();
    clock.reset();
    const face = source ? findFace(source) : undefined;
    if (!face && !allowDialogueOnly) throw new Error('当前片段无法在主角身上播放');
    expression = { face, name: `${group} ${label}`, dialogue, allowDialogueOnly, faceDuration, queuedAt: Date.now(), started: false };
}

function hasDialogue(dialogue) {
    return Boolean(dialogue?.text || isValid(dialogue?.event));
}

function tickExpression(now) {
    const playback = expression;
    if (playback.seq134) {
        if (seq134CurveBridge.update(now)) {
            const elapsed = seq134CurveBridge.elapsed(now);
            if (!seq134CurveBridge.isFading() && !seq134CurveBridge.isPaused()) tickSeq134Dialogue(playback, elapsed);
        } else stopExpression();
        return;
    }
    if (playback.cutscene) {
        const elapsed = now - playback.startedAt;
        if (!playback.cutscene.update(elapsed / 1000)) {
            const remaining = playback.cues?.slice(playback.nextCue).filter(cue => cue.playVoice) || [];
            if (remaining.length) log('Cutscene voice fallback unreached: ' +
                remaining.map(cue => cue.line.key + '@' + (cue.start / 1000).toFixed(2)).join(', '));
            stopExpression();
        } else {
            if (playback.fullPath && !playback.cutscene.ready()) return;
            if (playback.fullPath && playback.cutscene.heldAtEnd() && !playback.endVoicePaused) {
                playback.endVoicePaused = true;
                for (const voice of playback.activeVoices || []) {
                    try { voice.pauseVoice?.(true); } catch (error) { log('Cutscene voice pause: ' + error); }
                }
            } else if (playback.fullPath && !playback.cutscene.heldAtEnd()) playback.endVoicePaused = false;
            if (playback.pendingSeek != null) {
                seekFullPlayback(playback, playback.pendingSeek);
                playback.pendingSeek = undefined;
            }
            const position = playback.cutscene.positionMs?.();
            if (playback.fullPath && Number.isFinite(position)) playback.fullPosition = position - playback.cutscene.startMs;
            if (playback.cues?.length && !playback.cutscene.isPaused?.()) tickSeq134Dialogue(playback, position);
        }
        return;
    }
    if (!playback.started) {
        if (playback.face) {
            try {
                if (!playback.face.isAlive() || now - playback.queuedAt > 500) throw new Error('主角头模未就绪');
                if (!playback.face.prepare()) return;
                playback.face.apply(0);
            } catch (error) {
                if (!playback.allowDialogueOnly) throw error;
                playback.face.finish();
                playback.face = undefined;
                log(`${playback.name}使用台词播放 ${error}`);
            }
        }
        playback.started = true;
        playback.startedAt = now;
        if (playback.dialogue) {
            try { startDialogue(game, player, playback.dialogue, isValid, playback, log); }
            catch (error) { log(`dialogue playback: ${error}`); }
        }
        const seconds = playback.dialogue?.event?.MaximumDuration;
        const textDuration = 1200 + (playback.dialogue?.text?.length || 0) * 100;
        playback.endAt = now + (Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 + 500 : Math.max(3000, textDuration));
        showStatus(playback.face ? `正在播放 ${playback.name}` : `正在播放台词 ${playback.name}`);
    } else if (playback.face) {
        if (now - playback.startedAt >= (playback.faceDuration ?? Infinity) || !playback.face.isAlive()) stopExpression();
        else if (!playback.face.isPlaying()) {
            if (playback.allowDialogueOnly && playback.stopVoice && !playback.voiceEnded && now < playback.endAt) {
                playback.face.finish();
                playback.face = undefined;
            } else stopExpression();
        }
    } else if (playback.voiceEnded || now >= playback.endAt) {
        stopExpression();
    }
}

let heldContact, nextContactAt = 0;
function sampledContact(now, controller, body, allowed) {
    // Check facing each tick, but share one sampling deadline across both face players.
    const direction = allowed ? cameraEyeDirection(controller, body) : undefined;
    if (!direction) {
        heldContact = undefined;
        return undefined;
    }
    if (!eyeContactActive || !heldContact || now >= nextContactAt) {
        const period = gaze.getSettings().interval * 1000;
        nextContactAt = eyeContactActive && heldContact && now < nextContactAt + period ?
            nextContactAt + period : now + period;
        heldContact = direction;
        log(`eye sample ${now} ${expression?.idle ? 'idle' : 'normal'} x=${direction.x.toFixed(3)} y=${direction.y.toFixed(3)}`);
    }
    return heldContact;
}

function cameraEyeDirection(controller, body) {
    if (!isValid(controller) || !isValid(body)) return undefined;
    const camera = controller.PlayerCameraManager;
    if (!isValid(camera) || body.GetBoneIndex('Head') < 0) return undefined;
    const head = body.GetBoneTransform('Head', UE.ERelativeTransformSpace.RTS_World).Translation;
    const location = camera.GetCameraLocation();
    const x = location.X - head.X;
    const y = location.Y - head.Y;
    const z = location.Z - head.Z;
    const along = axis => x * axis.X + y * axis.Y + z * axis.Z;
    const forward = along(player.GetActorForwardVector());
    const right = along(player.GetActorRightVector());
    const horizontalDistance = Math.hypot(forward, right);
    const facingThreshold = eyeContactActive ? Math.cos(65 * Math.PI / 180) : Math.cos(55 * Math.PI / 180);
    if (horizontalDistance < 1 || forward / horizontalDistance < facingThreshold) return undefined;
    const scale = Math.max(30, forward * 0.65);
    // Tracking inputs use screen-space signs. Actor right and up correspond to negative inputs.
    return { x: -right / scale, y: -along(player.GetActorUpVector()) / scale };
}

function clearStatus() {
    if (statusTimer !== undefined) clearTimeout(statusTimer);
    statusTimer = undefined;
    const previous = status;
    status = undefined;
    if (previous && isValid(previous.viewport) && isValid(previous.widget)) {
        previous.viewport.RemoveWidget(previous.widget);
    }
}

function showStatus(message = enabled ? `主角定时眨眼已开启（每 ${clock.getIntervalMs() / 1000} 秒）` : '主角定时眨眼已关闭') {
    log(message);
    try {
        clearStatus();
        const viewport = UE.SubsystemBlueprintLibrary.GetEngineSubsystem(UE.GameViewportSubsystem.StaticClass());
        if (!isValid(viewport)) return;
        const widget = new UE.TextBlock(game);
        widget.SetText(UE.KismetTextLibrary.Conv_StringToText(message));
        widget.SetVisibility(UE.ESlateVisibility.HitTestInvisible);
        const offsets = new UE.Margin();
        offsets.Left = 24;
        offsets.Top = 64;
        offsets.Right = 440;
        offsets.Bottom = 36;
        const slot = new UE.GameViewportWidgetSlot();
        slot.Offsets = offsets;
        slot.ZOrder = 1000001;
        slot.bAutoRemoveOnWorldRemoved = true;
        if (!viewport.AddWidget(widget, slot)) return;
        status = { viewport, widget };
        statusTimer = setTimeout(() => {
            try { clearStatus(); } catch (error) { log(String(error)); }
        }, 2000);
    } catch (error) {
        log(`could not display status: ${error}`);
    }
}

function inputKey(name) {
    const key = new UE.Key();
    key.KeyName = name;
    return key;
}

const [b, panelKey, leftAlt, rightAlt, escapeKey] = ['B', 'E', 'LeftAlt', 'RightAlt', 'Escape'].map(inputKey);

function tick() {
    game = argv.getByName('GameInstance');
    const controller = isValid(game) ? GameplayStatics.GetPlayerController(game, 0) : undefined;
    const nextPlayer = isValid(controller) ? controller.K2_GetPawn() : undefined;
    if (skipOwner && !cutsceneTravel && !expression?.fullPath) restoreNativeSequences();
    replayGround.tick(nextPlayer, Date.now());
    if (idleBody.enabled()) idleBody.tick(nextPlayer,
        !isValid(game) || cutsceneTravel || expression?.cutscene || GameplayStatics.IsGamePaused(game));
    const now = Date.now();
    avatarLod.tick(nextPlayer, now);
    idleStore.flush(now);
    tickReplayAudio(nextPlayer, now);
    bossMusic.tick(game, nextPlayer, now);
    intervalPanel.checkController(controller);
    if (isValid(controller)) {
        const down = controller.IsInputKeyDown(b);
        const panelKeyDown = controller.IsInputKeyDown(panelKey);
        const escapeDown = controller.IsInputKeyDown(escapeKey);
        const togglePressed = down && !bWasDown;
        const panelPressed = panelKeyDown && !panelKeyWasDown;
        const escapePressed = escapeDown && !escapeWasDown;
        bWasDown = down;
        panelKeyWasDown = panelKeyDown;
        escapeWasDown = escapeDown;
        if (escapePressed && (expression || cutsceneTravel)) {
            endPlayback();
            return;
        }
        if (controller.IsInputKeyDown(leftAlt) || controller.IsInputKeyDown(rightAlt)) {
            if (panelPressed && !controller.bShowMouseCursor && !GameplayStatics.IsGamePaused(game)) {
                intervalPanel.open(game, controller);
            } else if (togglePressed) {
                try { setBlinkEnabled(!enabled); showStatus(); }
                catch (error) { showStatus(String(error.message || error)); }
            }
        }
    } else {
        bWasDown = false;
        panelKeyWasDown = false;
        escapeWasDown = false;
    }
    if (nextPlayer !== player) {
        idleFace.since = 0;
        if (!expression?.cutscene?.native) stopExpression();
        gaze.reset();
        eyeContactActive = false;
        clock.reset();
        preBlinkEyePose = undefined;
        player = nextPlayer;
    }
    if (!probedFace && isValid(player)) {
        probedFace = true;
        try { log('Seq134 playback world: ' + KismetSystemLibrary.GetPathName(player.GetLevel())); }
        catch (error) { log('Seq134 playback world unavailable: ' + error); }
        try {
            probeControlRigs('player', player);
            const parts = player.K2_GetComponentsByClass(UE.SkeletalMeshComponent.StaticClass());
            for (let i = 0; i < parts.Num(); i++) {
                const part = parts.Get(i);
                const mesh = isValid(part) ? part.GetSkeletalMeshAsset() : undefined;
                if (!isValid(mesh) || !/head|face/i.test(mesh.GetName())) continue;
                const post = part.GetPostProcessInstance();
                const leader = part.LeaderPoseComponent;
                probeControlRigs('head', part);
                probeControlRigs('body', leader);
                probeCurveNames('head', part.GetAnimInstance());
                probeCurveNames('post', post);
                probePostCurveNodes(post);
                log(`native post-process disabled=${part.GetDisablePostProcessBlueprint()}, threshold=${part.PostProcessAnimBPLODThreshold}, LOD=${part.GetPredictedLODLevel()}, visible=${part.WasRecentlyRendered(0.3)}, graph=${post?.GetClass().GetName()}`);
                log(`face evaluation: curveDisabled=${part.GetDisableAnimCurves()}, posePaused=${part.bPauseAnims}, componentTick=${part.IsComponentTickEnabled()}, animationEnabled=${part.bEnableAnimation}, skeletonUpdate=${!part.bNoSkeletonUpdate}, leader=${isValid(leader) ? leader.GetName() : '(none)'}`);
                if (isValid(leader) && typeof leader.GetAnimInstance === 'function') {
                    const instance = leader.GetAnimInstance();
                    const lidBones = ['L', 'R'].map(side => leader.GetBoneIndex(`FACIAL_${side}_EyelidUpperA2`));
                    log(`face leader: graph=${isValid(instance) ? instance.GetClass().GetName() : '(none)'}, eyelid bones L/R=${lidBones.join('/')}`);
                }
                if (isValid(post)) {
                    log(`native graph settings: scaling=${post['Expression Scaling']}, rigLOD=${post.AnimGraphNode_RigLogic?.LODThreshold}`);
                }
            }
        } catch (error) { log(`post-process scan: ${error}`); }
    }
    if (cutsceneTravel) {
        const trip = cutsceneTravel;
        if (now >= trip.deadline) {
            clearCutsceneTravel();
            log(`${trip.clip.name} travel timed out: loading screen ended=${Boolean(trip.loadingEnded)}`);
            showStatus('过场地图加载超时');
        } else if (trip.stream) {
            const level = trip.stream;
            if (!isValid(level) || game !== trip.game) {
                clearCutsceneTravel();
                showStatus('过场场景加载失效，已取消播放');
                return;
            }
            if (!level.IsLevelVisible() || !isValid(player) || game.IsLoadingLevel) return;
            trip.stream = undefined;
            clearCutsceneTravel();
            try {
                playExpression({ fullCutscene: trip.clip, travelMap: '', position: trip.position });
                if (expression?.fullPath !== trip.clip.path) throw new Error('未启动所选过场');
                expression.stream = level;
                expression.streamTarget = trip.target;
            } catch (error) {
                unloadReplayLevel(level);
                log('Streamed replay: ' + error);
                showStatus('原地播放失败，已卸载过场场景');
            }
            return;
        } else if (isPrologue(trip.target) && isValid(game) &&
            isPrologue(getPlayerMap(player, isValid))) {
            const manager = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.PBZLevelSequenceManager.StaticClass());
            if (isValid(manager) && manager.IsInSequence()) {
                const activeName = manager.GetCurrentSequence()?.GetName();
                if (!blockNative && trip.clip.name === 'Seq004-2' && activeName === 'Seq001-1' &&
                    !game.IsLoadingLevel && !trip.replacedIntro) {
                    const intro = manager.ActiveSessionPlayer;
                    if (!isValid(intro) || (!intro.IsPlaying() && !intro.IsPaused())) return;
                    const session = manager.GetCurrentSequenceSessionId();
                    const wasPlaying = intro.IsPlaying();
                    if (wasPlaying) intro.Pause();
                    try {
                        const released = manager.FinalizeSequenceSession(session, UE.EPBZSequenceFinalizeReason.Superseded);
                        log('Seq004-2 replacing prologue intro: ' + released);
                        if (!released) throw new Error('无法退出原生序章，已取消重复播放');
                        if (isValid(intro) && (intro.IsPlaying() || intro.IsPaused())) intro.Stop();
                        if (isValid(intro) && (intro.IsPlaying() || intro.IsPaused())) throw new Error('原生序章仍在播放');
                        trip.replacedIntro = true;
                    } catch (error) {
                        clearCutsceneTravel();
                        log('Seq004-2 intro handoff failed: ' + error);
                        showStatus('原生序章未能退出，已取消播放 Seq004-2');
                    } finally {
                        if (!trip.replacedIntro && wasPlaying && isValid(intro) && intro.IsPaused()) intro.Play();
                    }
                    return;
                }
                if (!trip.nativeDeadline) {
                    trip.nativeDeadline = now + 10000;
                    log(trip.clip.name + ' prologue native playback: ' + manager.GetCurrentSequence()?.GetName());
                }
                if (!game.IsLoadingLevel && connectPrologue(manager, trip.clip, trip.position || undefined)) {
                    clearCutsceneTravel();
                    showStatus('已连接原生序章进度条');
                    return;
                }
                if (now < trip.nativeDeadline) return;
                clearCutsceneTravel();
                showStatus('未匹配到原生播放器，可重新点击播放尝试连接');
                return;
            }
            if (game.IsLoadingLevel || GameplayStatics.IsGamePaused(game) || !isGrounded(player, isValid)) {
                trip.prologueWait = undefined;
                return;
            }
            trip.prologueWait ??= now + (blockNative || trip.replacedIntro ? 500 : 5000);
            if (now < trip.prologueWait) return;
        }
        if (cutsceneTravel === trip && (trip.direct || trip.loadingEnded) && isValid(game) && game === trip.game && !game.IsLoadingLevel &&
            getPlayerMap(player, isValid).toLowerCase() === trip.target.toLowerCase() &&
            !GameplayStatics.IsGamePaused(game) && isGrounded(player, isValid) && replayGround.hasFloor(player)) {
            trip.readyAt ??= now + 750;
            if (now >= trip.readyAt) {
                clearCutsceneTravel();
                try { playExpression({ fullCutscene: trip.clip, travelMap: trip.target, position: trip.position }); }
                catch (error) {
                    log(`${trip.clip.name} playback after travel: ${error}`);
                    showStatus('过场启动失败，已停在当前地图');
                }
            }
            return;
        } else {
            trip.readyAt = undefined;
            return;
        }
    }
    if (expression?.cutscene?.native) {
        tickExpression(now);
        return;
    }
    if (expression?.cutscene?.completeQte?.()) return;
    if (expression?.cutscene?.completeQte && isValid(player) && GameplayStatics.IsGamePaused(game)) return;
    if (!isValid(player) || GameplayStatics.IsGamePaused(game)) {
        stopExpression();
        gaze.reset();
        preBlinkEyePose = undefined;
        eyeContactActive = false;
        clock.reset();
        return;
    }
    if (!autoPlayChecked) {
        autoPlayChecked = true;
        const marker = UE.KismetSystemLibrary.GetProjectDirectory().replace(/[\\/]+$/, '') +
            '/PBZModLoader/Seq134-AutoPlay.flag';
        if (UE.BlueprintPathsLibrary?.FileExists?.(marker)) {
            playExpression({ name: 'Seq134_cam08_Main_Control', label: 'Seq134 · 镜头08', group: 'Seq134 面部',
                seq134: true, line: {} });
        }
    }
    tickIdleFace(now);
    if (expression) {
        tickExpression(now);
        if (expression?.seq134) {
            const settings = gaze.getSettings();
            const input = sampledContact(now, controller, player.Mesh,
                expression.idle && settings.eyeContact && settings.amplitude > 0);
            eyeContactActive = !!input;
            seq134CurveBridge.trackEyes(now, gaze.contactTarget(input), settings.speed);
        }
        return;
    }
    tickMapAudit(game, isValid, log);
    const { eyeContact, amplitude } = gaze.getSettings();
    const body = player.Mesh;
    const animation = isValid(body) ? body.GetAnimInstance() : undefined;
    const movement = player.CharacterMovement;
    const canMoveEyes = amplitude > 0 && isValid(animation) && !animation.PlayerInLevelSeq && isValid(movement);
    const contact = sampledContact(now, controller, body, canMoveEyes && eyeContact && !movement.IsFalling());
    if (Boolean(contact) !== eyeContactActive) {
        log(contact
            ? `camera eye contact: on (${contact.x.toFixed(3)}, ${contact.y.toFixed(3)})`
            : 'camera eye contact: off');
    }
    eyeContactActive = Boolean(contact);
    if (!eyeContactActive) {
        if (gaze.isActive()) gaze.reset();
        preBlinkEyePose = undefined;
    }
    if (enabled) clock.tick(now);
    if (!eyeContactActive) return;
    if (!clock.isActive()) {
        try {
            gaze.tick(now, contact, preBlinkEyePose, 'contact');
            if (gaze.isActive()) preBlinkEyePose = undefined;
            gazeError = '';
        } catch (error) {
            const message = String(error);
            let failure = message;
            try { gaze.reset(); } catch (cleanupError) { failure += ` / cleanup: ${cleanupError}`; }
            if (failure !== gazeError) log(`eye tracking: ${failure}`);
            gazeError = failure;
        }
    }
}

let gazeError = '';

const timer = setInterval(() => {
    try {
        tick();
        errorMessage = '';
    } catch (error) {
        if (skipOwner && cutsceneTravel) {
            clearCutsceneTravel();
            showStatus('过场加载异常，已取消自动播放');
        }
        if (expression) {
            const full = Boolean(expression.fullPath);
            try { stopExpression(); } catch (cleanupError) { log(String(cleanupError)); }
            showStatus(full ? '过场播放失败，' + String(error.message || error) : '表情播放失败');
        }
        try { clock.reset(); } catch (cleanupError) { log(String(cleanupError)); }
        try { gaze.reset(); } catch (cleanupError) { log(String(cleanupError)); }
        const message = String(error);
        if (message !== errorMessage) log(message);
        errorMessage = message;
    }
}, 16);

exports.stop = function stop() {
    clearInterval(timer);
    idleStore.flush();
    saveMapAudit();
    restoreNativeSequences();
    clearCutsceneTravel();
    idleBody.set(false);
    bossMusic.stop();
    monsterRefresh.stop();
    try { clock.reset(); }
    finally {
        try { gaze.reset(); } catch (error) { log(String(error)); }
        try { stopExpression(); } catch (error) { log(String(error)); }
        try { replayGround.release(); } catch (error) { log(String(error)); }
        try { avatarLod.stop(); } catch (error) { log(String(error)); }
        try { sceneLod.stop(); } catch (error) { log(String(error)); }
        try { intervalPanel.close(); } catch (error) { log(String(error)); }
        try { clearStatus(); } catch (error) { log(String(error)); }
    }
};
log(`ready: Alt+B to toggle, Alt+E for interval and cinematic expressions, blink interval ${clock.getIntervalMs()} ms, enabled=${enabled}`);
