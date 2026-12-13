'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');

exports.createReplayGround = function createReplayGround(isValid, log, notify) {
    let guard;

    function floor(pawn, movement) {
        const result = $ref(new UE.FindFloorResult());
        movement.K2_FindFloor(pawn.K2_GetActorLocation(), result);
        return $unref(result).bWalkableFloor;
    }

    function release() {
        if (!guard) return;
        const { movement, source, pawn } = guard;
        try { if (isValid(source) && isValid(pawn)) source.K2_DestroyComponent(pawn); }
        catch (error) { log('Replay floor stream cleanup: ' + error); }
        if (isValid(movement) && !movement.IsComponentTickEnabled()) movement.SetComponentTickEnabled(true);
        guard = undefined;
    }

    function begin(pawn, name, switching = false) {
        // During a same-world handoff the gameplay floor can still be streamed out.
        // Keep the original hold without enabling movement between the two shots.
        if (switching && guard?.ended != null && guard.pawn === pawn &&
            isValid(guard.movement) && guard.movement === pawn.CharacterMovement) {
            if (guard.movement.IsComponentTickEnabled()) guard.movement.SetComponentTickEnabled(false);
            guard = { pawn, movement: guard.movement, name, z: guard.z, source: guard.source };
            log(name + ' inherited replay ground hold');
            return;
        }
        if (guard?.ended != null && guard.pawn === pawn && floor(pawn, guard.movement)) release();
        if (guard) throw new Error('正在等待主角脚下的地面加载');
        const movement = pawn.CharacterMovement;
        if (!isValid(movement) || !movement.IsMovingOnGround() || !movement.IsComponentTickEnabled())
            throw new Error('请等主角站稳后再播放完整过场');
        if (!floor(pawn, movement)) throw new Error('未检测到可站立的地面，请等地图加载完成');
        const origin = pawn.GetTransform();
        const z = pawn.K2_GetActorLocation().Z;
        movement.StopMovementImmediately();
        movement.SetComponentTickEnabled(false);
        guard = { pawn, movement, name, z };
        try {
            const type = UE.WorldPartitionStreamingSourceComponent.StaticClass();
            const identity = UE.KismetMathLibrary.MakeRelativeTransform(origin, origin);
            guard.source = pawn.AddComponentByClass(type, false, identity, false);
            if (isValid(guard.source)) {
                guard.source.TargetState = UE.EStreamingSourceTargetState.Activated;
                guard.source.EnableStreamingSource();
            }
        } catch (error) { log('Replay pawn floor stream: ' + error); }
        log(name + ' replay ground hold z=' + z);
    }

    function tick(current, now) {
        if (!guard) return;
        const { pawn, movement, name, z, ended } = guard;
        if (pawn !== current || !isValid(pawn) || !isValid(movement) || pawn.CharacterMovement !== movement)
            return release();
        if (movement.IsComponentTickEnabled()) movement.SetComponentTickEnabled(false);
        if (ended == null || now < guard.next) return;
        guard.next = now + 100;
        try {
            const grounded = floor(pawn, movement);
            const height = pawn.K2_GetActorLocation().Z;
            if (grounded || !guard.warned || now - ended >= 10000)
                log(name + ' replay exit floor=' + grounded + ' z=' + height + ' deltaZ=' + (height - z));
            if (grounded) {
                if (guard.warned) notify('地面已加载，已恢复移动');
                return release();
            }
            if (now - ended >= 10000) {
                release();
                notify('等待地面超时，已解除移动锁定');
            } else if (!guard.warned) {
                guard.warned = true;
                notify('正在等待主角脚下的地面加载，暂时保持静止');
            }
        } catch (error) {
            release();
            log(name + ' replay ground check failed: ' + error);
        }
    }

    function finish() {
        if (!guard || guard.ended != null) return;
        guard.ended = Date.now();
        // Allow the gameplay camera and streaming source to take over from Sequencer.
        guard.next = guard.ended + 150;
    }
    return { begin, tick, finish, release, hasFloor: pawn => floor(pawn, pawn.CharacterMovement) };
};
