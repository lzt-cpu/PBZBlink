'use strict';

exports.createIdleBody = function createIdleBody(isValid, log) {
    let enabled = false;
    let held;
    let standing;
    let since = 0;
    let status = '';
    let nextReport = 0;

    function report(message, anim, montage) {
        if (status === message && Date.now() < nextReport) return;
        status = message;
        nextReport = Date.now() + 10000;
        log(`idle body: ${message} state=${anim?.StateMachineState} montage=${montage || '-'} paused=${held?.bPauseAnims}`);
    }

    function release() {
        standing = undefined;
        if (held && isValid(held) && held.bPauseAnims) held.bPauseAnims = false;
        held = undefined;
    }

    function reason(pawn, anim, montage) {
        const movement = pawn.CharacterMovement;
        if (!isValid(movement) || !movement.IsMovingOnGround()) return '等待落地';
        if (anim.PlayerInLevelSeq || anim.bOnBoat || anim.bIsCrouching) return '特殊动作中';
        if (anim.GameplayTag_IsInCombat || anim.CombatMontageActive) return '战斗中';
        const v = pawn.GetVelocity();
        const a = movement.GetCurrentAcceleration();
        const input = pawn.GetPendingMovementInputVector();
        if (Math.hypot(v.X, v.Y, v.Z) > 2 || Math.hypot(a.X, a.Y, a.Z) > 1 ||
            Math.hypot(input.X, input.Y, input.Z) > 0.01) return '移动中';
        if (montage && !/idle|待机/i.test(montage)) return '其他动作中';
    }

    function tick(pawn, blocked) {
        if (!enabled) return;
        try {
            const body = !blocked && isValid(pawn) ? pawn.Mesh : undefined;
            if (standing && standing !== body) release();
            const anim = isValid(body) ? body.GetAnimInstance() : undefined;
            if (!isValid(anim)) {
                release();
                return report(blocked ? '过场或游戏暂停' : '等待主角');
            }
            const active = anim.GetCurrentActiveMontage();
            const montage = isValid(active) ? active.GetName() : '';
            const skip = reason(pawn, anim, montage);
            if (skip) {
                release();
                return report(skip, anim, montage);
            }
            if (!standing) {
                standing = body;
                since = Date.now();
            }
            if (Date.now() - since < 350) return report('等待站稳', anim, montage);
            if (!body.bPauseAnims) {
                held = body;
                body.bPauseAnims = true;
            }
            report(body.bPauseAnims ? '身体已定格' : '未能定格', anim, montage);
        } catch (error) {
            enabled = false;
            release();
            log('idle body disabled: ' + error);
        }
    }

    return {
        tick, release,
        status: () => enabled ? status : '',
        enabled: () => enabled,
        set(value) {
            enabled = Boolean(value);
            status = '';
            if (!enabled) release();
            log('idle body hold: ' + enabled);
        },
    };
};
