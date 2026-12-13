'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const headClassPath = '/HuaShira/Characters/Hero/Hero_Hun/Hun_CopyPose_Head.Hun_CopyPose_Head_C';
const clipPath = '/HuaShira/Animation/MetaHumanLipsync/Total/Chinese/Dlg_01-DDSD_GM_Hun_19.Dlg_01-DDSD_GM_Hun_19';
const clipStart = 0.34;
const clipEnd = 0.54;
const curveNames = ['CTRL_expressions_eyeBlinkL', 'CTRL_expressions_eyeBlinkR'];
const trackingCurves = ['Left', 'Right', 'Up', 'Down'].flatMap(direction =>
    ['L', 'R'].map(side => `CTRL_expressions_eyeLook${direction}${side}`));
const ownedEyeFilters = [curveNames, trackingCurves, [...trackingCurves, ...curveNames]];
const sides = ['L', 'R'];
const world = UE.ERelativeTransformSpace.RTS_World;
const local = UE.ERelativeTransformSpace.RTS_Component;
const rejectedHeads = new WeakSet();
const rejectedSharedBlinks = new WeakSet();
const lastFaceFailure = new WeakMap();
let source;

function reportFaceFailure(component, log, reason) {
    if (lastFaceFailure.get(component) === reason) return;
    lastFaceFailure.set(component, reason);
    log(`face playback waiting: ${reason}`);
}

function resetCurveFilter(component) {
    component.ResetAllowedAnimCurveEvaluation();
    if (component.FilteredAnimCurves.Num() === 0 && component.bFilteredAnimCurvesIsAllowList) {
        component.bFilteredAnimCurvesIsAllowList = false;
    }
}

function recoverEyeFilter(component, log) {
    if (!component.bFilteredAnimCurvesIsAllowList) return;
    const list = component.FilteredAnimCurves;
    const names = new Set();
    for (let i = 0; i < list.Num(); i++) names.add(list.Get(i));
    if (!ownedEyeFilters.some(filter => filter.length === list.Num() && filter.every(name => names.has(name)))) return;
    resetCurveFilter(component);
    if (!component.bFilteredAnimCurvesIsAllowList && component.FilteredAnimCurves.Num() === 0) {
        log('recovered leftover eye animation curve filter');
    }
}

function delta(a, b) {
    const qa = a.Rotation;
    const qb = b.Rotation;
    const dot = Math.abs(qa.X * qb.X + qa.Y * qb.Y + qa.Z * qb.Z + qa.W * qb.W);
    return {
        distance: Math.hypot(a.Translation.X - b.Translation.X, a.Translation.Y - b.Translation.Y, a.Translation.Z - b.Translation.Z),
        angle: Math.acos(Math.min(1, dot)) * 360 / Math.PI,
        scale: Math.hypot(a.Scale3D.X - b.Scale3D.X, a.Scale3D.Y - b.Scale3D.Y, a.Scale3D.Z - b.Scale3D.Z),
    };
}

function eyeGap(component, side) {
    const upper = component.GetBoneTransform(`FACIAL_${side}_EyelidUpperA2`, local).Translation;
    const lower = component.GetBoneTransform(`FACIAL_${side}_EyelidLowerA2`, local).Translation;
    return Math.hypot(upper.X - lower.X, upper.Y - lower.Y, upper.Z - lower.Z);
}

function getBlinkSource(isValid, log) {
    if (source !== undefined) return source;
    source = null;
    const clip = UE.Object.Load(clipPath);
    const headClass = UE.Class.Load(headClassPath);
    if (!isValid(clip) || !isValid(headClass) || clip.GetPlayLength() < clipEnd || clip.bEnableRootMotion || clip.Notifies.Num()) {
        log('native blink source rejected: unavailable, root motion, or animation notifies');
        return source;
    }
    const options = new UE.PBZAnimEvaluationOptions();
    options.bEvaluateCurves = true;
    options.bRetrieveAdditiveAsFullPose = true;
    for (let frame = 0; frame <= 12; frame++) {
        const pose = $ref(new UE.PBZAnimPose());
        UE.PBZAnimationLibrary.GetAnimPoseAtTime(clip, clipStart + frame * (clipEnd - clipStart) / 12, options, pose);
        const { BoneNames, LocalSpacePoses, RefLocalSpacePoses } = $unref(pose);
        if (!BoneNames.Num() || LocalSpacePoses.Num() !== BoneNames.Num() || RefLocalSpacePoses.Num() !== BoneNames.Num()) {
            log('native blink source rejected: missing reference bone poses');
            return source;
        }
        for (let i = 0; i < BoneNames.Num(); i++) {
            const name = BoneNames.Get(i);
            if (/eyelid|eyelash/i.test(name)) continue;
            const { distance, angle, scale } = delta(LocalSpacePoses.Get(i), RefLocalSpacePoses.Get(i));
            if (!(distance <= 0.05 && angle <= 0.5 && scale <= 0.005)) {
                log(`native blink source rejected: clip moves ${name} outside the eyelids`);
                return source;
            }
        }
    }
    const curves = UE.NewArray(UE.BuiltinName);
    for (const name of curveNames) curves.Add(name);
    source = { clip, headClass, curves };
    log('native blink source verified: selected clip interval has no non-eyelid bone motion');
    return source;
}

exports.getGazeCarrier = getBlinkSource;

exports.loadExpression = function loadExpression(path, isValid, allowHeadMotion = false, allowFacialBones = false) {
    const clip = UE.Object.Load(path);
    const headClass = UE.Class.Load(headClassPath);
    if (!isValid(clip) || !isValid(headClass) || clip.bEnableRootMotion || clip.Notifies.Num()) {
        throw new Error('这段资源无法作为独立表情播放');
    }
    const end = clip.GetPlayLength();
    if (!Number.isFinite(end) || end <= 0) throw new Error('表情片段时长无效');
    const options = new UE.PBZAnimEvaluationOptions();
    options.bEvaluateCurves = true;
    options.bRetrieveAdditiveAsFullPose = true;
    const names = new Set();
    let nativeHeadMotion = false;
    let hasFacialBones = false;
    const samples = allowHeadMotion ? Math.min(32, Math.max(5, Math.ceil(end * 12))) : 5;
    for (let sample = 0; sample < samples; sample++) {
        const out = $ref(new UE.PBZAnimPose());
        UE.PBZAnimationLibrary.GetAnimPoseAtTime(clip, end * 0.99 * sample / (samples - 1), options, out);
        const { BoneNames, LocalSpacePoses, RefLocalSpacePoses, CurveNames } = $unref(out);
        if (!BoneNames.Num() || LocalSpacePoses.Num() !== BoneNames.Num() || RefLocalSpacePoses.Num() !== BoneNames.Num()) {
            throw new Error('无法读取表情骨骼数据');
        }
        for (let i = 0; i < BoneNames.Num(); i++) {
            const bone = BoneNames.Get(i);
            if (/^FACIAL_/i.test(bone)) {
                hasFacialBones = true;
                continue;
            }
            const { distance, angle, scale } = delta(LocalSpacePoses.Get(i), RefLocalSpacePoses.Get(i));
            const headBone = allowHeadMotion && /^(?:head|neck_0[12])$/i.test(bone);
            if (headBone && angle > 0.5) nativeHeadMotion = true;
            if (!(distance <= 0.05 && (headBone || angle <= 0.5) && scale <= 0.005)) throw new Error(`片段包含身体动作（${bone}）`);
        }
        for (let i = 0; i < CurveNames.Num(); i++) {
            const name = CurveNames.Get(i);
            if (/^CTRL_expressions_/i.test(name)) names.add(name);
        }
    }
    if (!names.size && !(allowFacialBones && hasFacialBones)) throw new Error('片段没有可播放的面部表情数据');
    const curves = UE.NewArray(UE.BuiltinName);
    for (const name of names) curves.Add(name);
    return { clip, headClass, curves, start: 0, end, nativeHeadMotion };
};

function syncFaceHair(head, body, isValid, log, cleanup) {
    const owner = head.GetOwner();
    const name = obj => isValid(obj) ? obj.GetName() : '-';
    const hair = /brow|lash|眉|睫/i;
    let matched = 0;
    for (const groom of [false, true]) {
        const type = groom ? UE.GroomComponent : UE.SkeletalMeshComponent;
        if (!type) continue;
        const components = owner.K2_GetComponentsByClass(type.StaticClass());
        for (let i = 0; i < components.Num(); i++) {
            const part = components.Get(i);
            if (!isValid(part) || part === head || part === body) continue;
            const asset = groom ? part.GroomAsset : part.GetSkeletalMeshAsset();
            const id = name(part) + '/' + name(asset);
            const parent = part.GetAttachParent();
            const leader = groom ? undefined : part.LeaderPoseComponent;
            if (groom || hair.test(id) || parent === head || leader === head) {
                log('face hair ' + id + ' parent=' + name(parent) + (groom ?
                    ' binding=' + name(part.BindingAsset) : ' leader=' + name(leader)));
            }
            if (!hair.test(id) || !part.IsVisible() || part.bHiddenInGame) continue;
            matched++;
            if (groom) {
                if (parent !== head || part.bIsMainHair || !isValid(part.BindingAsset)) continue;
                part.ResetSimulation();
                cleanup.push(() => {
                    if (isValid(part) && part.GetAttachParent() === head) part.ResetSimulation();
                });
                log('face hair simulation reset: ' + id);
                continue;
            }
            if (leader !== head && leader !== body) continue;
            // Rebuild the follower bone map only when its facial bones exist on this head.
            let facial = false, compatible = true;
            const count = part.GetNumBones();
            for (let j = 0; j < count; j++) {
                const bone = part.GetBoneName(j);
                if (/^FACIAL_.*(?:brow|eyelid|lash)/i.test(bone)) facial = true;
                if (head.GetBoneIndex(bone) < 0 && (body.GetBoneIndex(bone) >= 0 || /^FACIAL_/i.test(bone))) {
                    compatible = false;
                    break;
                }
            }
            if (!facial || !compatible) continue;
            const tick = part.bFollowerShouldTickPose === true;
            cleanup.push(() => {
                if (isValid(part) && isValid(leader) && part.LeaderPoseComponent === head)
                    part.SetLeaderPoseComponent(leader, true, tick);
            });
            part.SetLeaderPoseComponent(head, true, tick);
            log('face hair following animated head: ' + id);
        }
    }
    log('face hair visible brow/lash components: ' + matched);
}

exports.openFaceGraph = function openFaceGraph(component, mesh, isValid, log, expression) {
    if ((!expression && rejectedHeads.has(component)) || component.bEnableAnimation === false || component.bNoSkeletonUpdate) {
        reportFaceFailure(component, log, 'head animation unavailable');
        return undefined;
    }
    const leader = component.LeaderPoseComponent;
    const initialGraph = component.GetAnimInstance();
    const copy = initialGraph?.AnimGraphNode_CopyPoseFromMesh;
    const sourceMesh = copy?.SourceMeshComponent;
    if (!isValid(leader) || !isValid(initialGraph) ||
        (!((isValid(sourceMesh) && sourceMesh === leader) || (copy?.bUseAttachedParent && component.GetAttachParent() === leader)))) {
        reportFaceFailure(component, log, `body pose link unavailable (leader=${isValid(leader)}, graph=${isValid(initialGraph)}, copy=${Boolean(copy)})`);
        return undefined;
    }
    if (component.GetAnimationMode() !== UE.EAnimationMode.AnimationBlueprint || component.GetDisableAnimCurves()) {
        reportFaceFailure(component, log, 'head animation mode or curve evaluation unavailable');
        return undefined;
    }
    recoverEyeFilter(component, log);
    if (component.bFilteredAnimCurvesIsAllowList || component.FilteredAnimCurves.Num() !== 0) {
        reportFaceFailure(component, log, `head animation mode or curve filter unavailable (allowlist=${component.bFilteredAnimCurvesIsAllowList}, curves=${component.FilteredAnimCurves.Num()})`);
        return undefined;
    }
    const anchors = ['Head', 'neck_02'].filter(bone => leader.GetBoneIndex(bone) >= 0 && component.GetBoneIndex(bone) >= 0);
    if (!anchors.includes('Head')) return undefined;
    const blink = expression || getBlinkSource(isValid, log);
    if (!blink) return undefined;
    const start = expression ? expression.start : clipStart;
    const end = expression ? expression.end : clipEnd;

    const originalClass = initialGraph.GetClass();
    const originalTick = component.IsComponentTickEnabled();
    const originalFollowerTick = component.bFollowerShouldTickPose === true;
    const hairCleanup = [];
    let graph;
    let montage;
    let prepared = false;
    let filtered = false;
    let baseline;
    let minimum;
    let settledFrames = 0;
    let peakLogged = false;

    function isAligned() {
        return anchors.every(bone => {
            const expected = leader.GetBoneTransform(bone, world);
            const { distance, angle, scale } = delta(component.GetBoneTransform(bone, world), expected);
            if (montage && expression?.nativeHeadMotion) {
                return distance <= (bone === 'Head' ? 12 : 4) && scale <= 0.05;
            }
            return distance <= 1.5 && angle <= 8 && scale <= 0.05;
        });
    }

    function isAlive() {
        return isValid(component) && isValid(leader) && component.GetSkeletalMeshAsset() === mesh &&
            (!prepared || (component.GetAnimInstance() === graph && !isValid(component.LeaderPoseComponent))) &&
            (settledFrames < 2 || isAligned());
    }

    function prepare() {
        if (!prepared) {
            prepared = true;
            component.SetAnimInstanceClass(blink.headClass);
            graph = component.GetAnimInstance();
            const newCopy = graph?.AnimGraphNode_CopyPoseFromMesh;
            if (!isValid(graph) || !newCopy || component.GetAttachParent() !== leader) {
                throw new Error('native blink slot graph has no confirmed body pose source');
            }
            newCopy.SourceMeshComponent = leader;
            component.SetLeaderPoseComponent(null, true, true);
            component.SetComponentTickEnabled(true);
            if (expression?.syncFaceHair) {
                try { syncFaceHair(component, leader, isValid, log, hairCleanup); }
                catch (error) { log('face hair sync failed: ' + error); }
            }
            return false;
        }
        if (!isAligned()) {
            reportFaceFailure(component, log, 'head pose has not aligned with the body');
            settledFrames = 0;
            return false;
        }
        if (++settledFrames < 2) return false;
        if (expression) return true;
        baseline = sides.map(side => eyeGap(component, side));
        minimum = [...baseline];
        return true;
    }

    function apply(weight) {
        if (!montage) {
            const slot = graph.AnimGraphNode_Slot?.SlotName;
            if (!slot || slot === 'None') throw new Error('native blink slot name is unavailable');
            if (blink.curves.Num()) {
                filtered = true;
                component.SetAllowedAnimCurvesEvaluation(blink.curves, true);
                const list = component.FilteredAnimCurves;
                if (!component.bFilteredAnimCurvesIsAllowList || list.Num() !== blink.curves.Num() ||
                    (!expression && ![list.Get(0), list.Get(1)].every(name => curveNames.includes(name)))) {
                    throw new Error('无法隔离原头模的面部动画曲线');
                }
            }
            if (expression?.configureMontage) {
                playProcedural(expression, slot);
            } else {
                montage = graph.PlaySlotAnimationAsDynamicMontage(blink.clip, slot, expression?.blendIn ?? 0.015,
                    0.02, expression?.playRate ?? 1, 1, -1, start);
            }
            if (!isValid(montage)) throw new Error(`native blink could not play the verified clip in slot ${slot}`);
            lastFaceFailure.delete(component);
            log(`${expression ? 'expression' : 'native blink'} clip playing: ${blink.clip.GetName()}, ${start}–${end} s`);
        }
        if (expression) return;
        sides.forEach((side, i) => { minimum[i] = Math.min(minimum[i], eyeGap(component, side)); });
        if (weight >= 0.95 && !peakLogged) {
            peakLogged = true;
            log(`native blink slot peak: eye curves=${curveNames.map(name => graph.GetCurveValue(name)).join('/')}`);
        }
        if (graph.Montage_GetPosition(montage) >= clipEnd) graph.Montage_Stop(0, montage);
    }

    function playProcedural(source, slot) {
        const settings = new UE.MontageBlendSettings();
        const blend = new UE.AlphaBlendArgs();
        blend.BlendTime = 0.012;
        settings.Blend = blend;
        let fadeIn = settings;
        if (source.faceBlendIn != null) {
            fadeIn = new UE.MontageBlendSettings();
            const args = new UE.AlphaBlendArgs();
            args.BlendTime = source.faceBlendIn;
            fadeIn.Blend = args;
        }
        const next = UE.AnimMontage.CreateSlotAnimationAsDynamicMontage_WithBlendSettings(source.clip, slot, fadeIn, settings, 1, 1, -1);
        if (!isValid(next)) throw new Error('无法创建临时扫视动画');
        source.configureMontage(next);
        if (!(graph.Montage_Play(next, source.playRate, UE.EMontagePlayReturnType.MontageLength, source.start, false) > 0)) {
            throw new Error('临时扫视动画没有开始播放');
        }
        montage = next;
    }

    function retarget(source) {
        if (!expression?.configureMontage || !isValid(graph)) return;
        playProcedural(source, graph.AnimGraphNode_Slot.SlotName);
    }

    function blinkWhileTracking(holdGaze) {
        if (rejectedSharedBlinks.has(component) || !isAlive() || !isValid(montage)) return undefined;
        const slot = graph.AnimGraphNode_Slot.SlotName;
        const baseGaps = sides.map(side => eyeGap(component, side));
        const minGaps = [...baseGaps];
        const allowed = UE.NewArray(UE.BuiltinName);
        for (let i = 0; i < holdGaze.curves.Num(); i++) allowed.Add(holdGaze.curves.Get(i));
        for (const name of curveNames) allowed.Add(name);
        let nativeMontage;
        let resumed = false;

        function resumeGaze() {
            if (resumed || !isValid(nativeMontage) || !isAlive()) return;
            resumed = true;
            retarget(holdGaze);
            component.SetAllowedAnimCurvesEvaluation(holdGaze.curves, true);
        }

        return {
            apply() {
                if (resumed) return;
                if (!nativeMontage) {
                    try {
                        component.SetAllowedAnimCurvesEvaluation(allowed, true);
                        nativeMontage = graph.PlaySlotAnimationAsDynamicMontage(blink.clip, slot, 0.015, 0.02, 1, 1, -1, clipStart);
                        if (!isValid(nativeMontage)) throw new Error('native montage unavailable');
                        // Preserve the segment's eyelid animation and add constant eye direction to the montage.
                        holdGaze.configureMontage(nativeMontage);
                        montage = nativeMontage;
                    } catch (error) {
                        rejectedSharedBlinks.add(component);
                        log(`shared native blink unavailable: ${error}`);
                        if (isValid(nativeMontage)) resumeGaze();
                        else {
                            component.SetAllowedAnimCurvesEvaluation(holdGaze.curves, true);
                            resumed = true;
                        }
                    }
                    return;
                }
                sides.forEach((side, i) => { minGaps[i] = Math.min(minGaps[i], eyeGap(component, side)); });
                if (graph.Montage_GetPosition(nativeMontage) >= clipEnd) resumeGaze();
            },
            finish(completed) {
                if (!isAlive()) return;
                resumeGaze();
                if (!completed) return;
                const closed = !rejectedSharedBlinks.has(component) && isValid(nativeMontage) &&
                    minGaps.every((gap, i) => baseGaps[i] - gap > 0.2);
                if (!closed) rejectedSharedBlinks.add(component);
                log(`shared native blink eyelid gap: ${baseGaps.map(x => x.toFixed(3)).join('/')}→${minGaps.map(x => x.toFixed(3)).join('/')} cm${closed ? '' : '; retrying with original playback'}`);
                return closed;
            },
        };
    }

    function finish(completed) {
        if (!prepared) return;
        prepared = false;
        try {
            if (isValid(graph) && isValid(montage)) graph.Montage_Stop(0, montage);
        } finally {
            try {
                if (isValid(component)) {
                    try {
                        if (filtered) resetCurveFilter(component);
                        if (component.GetAnimInstance() === graph || !isValid(component.GetAnimInstance())) component.SetAnimInstanceClass(originalClass);
                    } finally {
                        if (isValid(leader) && !isValid(component.LeaderPoseComponent)) component.SetLeaderPoseComponent(leader, true, originalFollowerTick);
                        component.SetComponentTickEnabled(originalTick);
                    }
                }
            } finally {
                for (const restore of hairCleanup.splice(0)) {
                    try { restore(); } catch (error) { log('face hair restore failed: ' + error); }
                }
            }
        }
        if (expression) return;
        if (completed && baseline && !minimum.every((gap, i) => baseline[i] - gap > 0.2)) rejectedHeads.add(component);
        if (baseline) log(`native blink slot eyelid gap: ${baseline.map(x => x.toFixed(3)).join('/')}→${minimum.map(x => x.toFixed(3)).join('/')} cm`);
        else log('native blink slot stopped before playback: original head configuration restored');
    }

    function seek(seconds) {
        if (!isValid(graph) || !isValid(montage)) return;
        const position = Math.max(start, Math.min(seconds, end - 0.001));
        if (Math.abs(graph.Montage_GetPosition(montage) - position) > 0.04) graph.Montage_SetPosition(montage, position);
    }

    function eyeRotations() {
        const math = UE.KismetMathLibrary;
        const head = component.GetBoneTransform('Head', local).Rotation;
        const inverse = math.Quat_Inversed(head);
        return sides.map(side => {
            const bone = [`FACIAL_${side}_Eye`, `FACIAL_${side}_Eyeball`].find(name => component.GetBoneIndex(name) >= 0);
            return bone ? math.Multiply_QuatQuat(inverse, component.GetBoneTransform(bone, local).Rotation) : undefined;
        });
    }

    function readFacePose() {
        const pose = {};
        for (const side of sides) {
            if (component.GetBoneIndex(`FACIAL_${side}_EyelidUpperA2`) >= 0 &&
                component.GetBoneIndex(`FACIAL_${side}_EyelidLowerA2`) >= 0) pose[`lid${side}Cm`] = eyeGap(component, side);
        }
        const jaw = 'FACIAL_C_Jaw';
        if (component.GetBoneIndex(jaw) >= 0) {
            const relative = UE.KismetMathLibrary.MakeRelativeTransform(component.GetBoneTransform(jaw, local),
                component.GetBoneTransform('Head', local));
            pose.jawPitch = UE.KismetMathLibrary.Quat_Rotator(relative.Rotation).Pitch;
        }
        return pose;
    }

    return { isAlive, prepare, apply, finish, seek, retarget, blinkWhileTracking, eyeRotations, readFacePose,
        montagePosition: () => graph.Montage_GetPosition(montage),
        montageCurves: () => montage.RawCurveData.FloatCurves,
        montageActive: () => isValid(graph) && isValid(montage) && graph.Montage_IsActive(montage),
        fadeOutMontage(seconds) {
            graph.Montage_SetPlayRate(montage, 0);
            graph.Montage_Resume(montage);
            graph.Montage_Stop(seconds, montage);
        },
        pauseMontage: paused => paused ? graph.Montage_Pause(montage) : graph.Montage_Resume(montage),
        setMontagePosition: seconds => graph.Montage_SetPosition(montage, seconds),
        setMontageRate: rate => graph.Montage_SetPlayRate(montage, rate),
        getCurveValue: name => isValid(graph) ? graph.GetCurveValue(name) : undefined,
        isPlaying: () => isValid(graph) && isValid(montage) && graph.Montage_IsPlaying(montage) };
};
