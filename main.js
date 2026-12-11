'use strict';

const UE = require('ue');
const { argv, $ref, $unref } = require('puerts');
const { createBlinkClock, defaultInterval } = require('./clock');
const { openFaceGraph, loadExpression } = require('./face-graph');
const { getExpressions } = require('./expression-catalog');
const { createIntervalPanel } = require('./panel');
const { resolveDialogue, startDialogue, getSeq134Dialogue, getFullCutsceneSubtitles } = require('./dialogue');
const { startCutscene, startFullCutscene, getPlayerMap, resolveCutsceneMap, travelToCutscene,
    isGrounded, cutsceneGroup } = require('./cutscene-playback');
const { createIdleGaze } = require('./idle-gaze');
const { createAvatarLod } = require('./avatar-lod');
const { createSceneLod } = require('./scene-lod');
const { createSeq134FaceExport } = require('./seq134-face-export');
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
const sceneLod = createSceneLod(() => game, isValid, log);
const seq134FaceExport = createSeq134FaceExport(isValid, log);
const seq134CurveBridge = createSeq134CurveBridge(isValid, log, findFace);
const monsterRefresh = createMonsterRefresh(() => game, () => player, isValid, log);
const clock = createBlinkClock(now => {
    preBlinkEyePose = gaze.sharedBlinkPose(now);
    const sharedBlink = gaze.blinkWithTrackingPose(now, preBlinkEyePose);
    if (sharedBlink) return sharedBlink;
    gaze.reset();
    return findFace();
});
const intervalPanel = createIntervalPanel(clock.getIntervalMs, milliseconds => {
    clock.setIntervalMs(milliseconds, Date.now());
    log(`blink interval applied: ${clock.getIntervalMs()} ms`);
}, () => getExpressions(isValid, log), playExpression, endPlayback, isValid, log, gaze, avatarLod, sceneLod,
    monsterRefresh.refresh);

function endPlayback() {
    clearCutsceneTravel();
    stopExpression();
}

function clearCutsceneTravel() {
    const trip = cutsceneTravel;
    cutsceneTravel = undefined;
    if (!trip || !isValid(trip.game)) return;
    try { trip.game.OnEndLoadingScreen.Remove(trip.onLoadingEnded); }
    catch (error) { log(`cutscene loading listener cleanup: ${error}`); }
}

function stopExpression() {
    const previous = expression;
    expression = undefined;
    if (!previous) return;
    if (previous.cutscene || previous.seq134) {
        try {
            intervalPanel.setPlaybackTime(undefined);
            if (status?.playbackClock) clearStatus();
        } catch (error) { log(`cutscene clock cleanup: ${error}`); }
    }
    if (previous.seq134) {
        try { seq134CurveBridge.stop(); }
        catch (error) { log(`Seq134 stop: ${error}`); }
        finally { stopSeq134Dialogue(previous); }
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
        for (const voice of voices || []) if (!voice.voiceEnded) voice.stopVoice?.();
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
            const dialogue = cue.playVoice ? resolveDialogue(cue.line.key, isValid, log, cue.line) :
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

function playExpression({ path, name, label, line, group, faceOnly, faceSection, seq134, fullCutscene, travelMap }) {
    if (!isValid(player) || GameplayStatics.IsGamePaused(game)) throw new Error('请在可操作的场景里播放');
    gaze.reset();
    preBlinkEyePose = undefined;
    eyeContactActive = false;
    if (fullCutscene) {
        if (cutsceneTravel) return '正在传送，抵达后自动播放';
        const target = travelMap ?? resolveCutsceneMap(fullCutscene.path, isValid, log);
        if (target === undefined) throw new Error('无法确认原场景，请在下拉框指定目标地图');
        stopExpression();
        clock.reset();
        if (target && getPlayerMap(player, isValid).toLowerCase() !== target.toLowerCase()) {
            const trip = { clip: fullCutscene, target, game, deadline: Date.now() + 120000 };
            trip.onLoadingEnded = () => {
                if (cutsceneTravel !== trip) return;
                trip.loadingEnded = true;
                log(`${trip.clip.name} travel: loading screen ended`);
            };
            cutsceneTravel = trip;
            try {
                game.OnEndLoadingScreen.Add(trip.onLoadingEnded);
                travelToCutscene(game, fullCutscene, target, isValid, log);
            } catch (error) {
                clearCutsceneTravel();
                throw error;
            }
            showStatus('正在传送到过场地图，抵达后自动播放');
            return '正在传送，抵达后自动播放';
        }
        const cutscene = startFullCutscene(game, player, fullCutscene.path, isValid, log);
        let cues = [];
        try { cues = getFullCutsceneSubtitles(fullCutscene.path, isValid, log, cutscene.usesNativeVoice); }
        catch (error) { log(`${fullCutscene.name} full subtitles: ${error}`); }
        expression = { cutscene, startedAt: Date.now(), cues, nextCue: 0 };
        const status = `正在播放完整过场 ${fullCutscene.name}`;
        showStatus(status);
        return status;
    }
    if (seq134) {
        stopExpression();
        clock.reset();
        seq134CurveBridge.play(Date.now(), name);
        let cues = [];
        try { cues = getSeq134Dialogue(name, isValid, log); }
        catch (error) { log(`Seq134 subtitle timeline: ${error}`); }
        expression = { seq134: true, name: label, cues, nextCue: 0 };
        showStatus(`正在播放 Seq134 面部动画 ${label}`);
        return;
    }
    if (group === cutsceneGroup) {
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

function updatePlaybackClock(playback, elapsed) {
    if (!Number.isFinite(elapsed)) return;
    const seconds = Math.floor(Math.max(0, elapsed) / 1000);
    const inPanel = intervalPanel.setPlaybackTime(seconds);
    if (inPanel) {
        if (status?.playbackClock) clearStatus();
    } else if (playback.clockSeconds !== seconds || playback.clockInPanel !== inPanel) {
        const message = `已播放 ${seconds} 秒`;
        if (status?.playbackClock && isValid(status.widget)) {
            status.widget.SetText(UE.KismetTextLibrary.Conv_StringToText(message));
        } else {
            showStatus(message, true);
        }
    }
    playback.clockSeconds = seconds;
    playback.clockInPanel = inPanel;
}

function tickExpression(now) {
    const playback = expression;
    if (playback.seq134) {
        if (seq134CurveBridge.update(now)) {
            const elapsed = seq134CurveBridge.elapsed(now);
            updatePlaybackClock(playback, elapsed);
            tickSeq134Dialogue(playback, elapsed);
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
            const position = playback.cutscene.positionMs?.();
            updatePlaybackClock(playback, Number.isFinite(position) ? position - playback.cutscene.startMs : elapsed);
            if (playback.cues?.length) tickSeq134Dialogue(playback, position);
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

function cameraEyeDirection(controller, body) {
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

function showStatus(message = enabled ? `主角定时眨眼已开启（每 ${clock.getIntervalMs() / 1000} 秒）` : '主角定时眨眼已关闭', playbackClock = false) {
    if (!playbackClock) log(message);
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
        status = { viewport, widget, playbackClock };
        if (!playbackClock) {
            statusTimer = setTimeout(() => {
                try { clearStatus(); } catch (error) { log(String(error)); }
            }, 2000);
        }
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
    const now = Date.now();
    avatarLod.tick(nextPlayer, now);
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
                enabled = !enabled;
                clock.reset();
                showStatus();
            }
        }
    } else {
        bWasDown = false;
        panelKeyWasDown = false;
        escapeWasDown = false;
    }
    if (nextPlayer !== player) {
        stopExpression();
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
            showStatus('过场地图传送未完成');
        } else if (trip.loadingEnded && isValid(game) && game === trip.game && !game.IsLoadingLevel &&
            getPlayerMap(player, isValid).toLowerCase() === trip.target.toLowerCase() &&
            !GameplayStatics.IsGamePaused(game) && isGrounded(player, isValid)) {
            trip.readyAt ??= now + 750;
            if (now >= trip.readyAt) {
                clearCutsceneTravel();
                try { playExpression({ fullCutscene: trip.clip, travelMap: trip.target }); }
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
    if (expression) {
        tickExpression(now);
        return;
    }
    seq134FaceExport(now);
    const { eyeContact, amplitude } = gaze.getSettings();
    const body = player.Mesh;
    const animation = isValid(body) ? body.GetAnimInstance() : undefined;
    const movement = player.CharacterMovement;
    const canMoveEyes = amplitude > 0 && isValid(animation) && !animation.IsAnyMontagePlaying() && isValid(movement);
    const contact = canMoveEyes && eyeContact && !movement.IsFalling() ?
        cameraEyeDirection(controller, body) : undefined;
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
        if (expression) {
            try { stopExpression(); } catch (cleanupError) { log(String(cleanupError)); }
            showStatus('表情播放失败');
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
    clearCutsceneTravel();
    try { clock.reset(); }
    finally {
        try { gaze.reset(); } catch (error) { log(String(error)); }
        try { stopExpression(); } catch (error) { log(String(error)); }
        try { avatarLod.stop(); } catch (error) { log(String(error)); }
        try { sceneLod.stop(); } catch (error) { log(String(error)); }
        try { monsterRefresh.stop(); } catch (error) { log(String(error)); }
        try { intervalPanel.close(); } catch (error) { log(String(error)); }
        try { clearStatus(); } catch (error) { log(String(error)); }
    }
};
log(`ready: Alt+B to toggle, Alt+E for interval and cinematic expressions, default ${defaultInterval} ms, blink enabled by default`);
