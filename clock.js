'use strict';

const defaultInterval = 8000;
const minimumInterval = 1000;
const closeMs = 65;
const closedUntil = 94;
const duration = 205;
const settleMs = 50;
const preparationTimeout = 500;
const ease = x => x * x * (3 - 2 * x);

exports.defaultInterval = defaultInterval;
exports.minimumInterval = minimumInterval;

exports.createBlinkClock = function createBlinkClock(getFace) {
    let nextAt;
    let active;
    let interval = defaultInterval;

    function setIntervalMs(milliseconds, now) {
        if (!Number.isSafeInteger(milliseconds) || milliseconds < minimumInterval || !Number.isSafeInteger(now + milliseconds)) {
            throw new RangeError(`请输入至少 ${minimumInterval / 1000} 秒的有效间隔`);
        }
        interval = milliseconds;
        nextAt = now + interval;
    }

    function reset() {
        const previous = active;
        active = undefined;
        nextAt = undefined;
        if (previous) previous.face.finish();
    }

    function tick(now) {
        if (active) {
            if (!active.face.isAlive() || (active.start === undefined && now - active.requestedAt > preparationTimeout)) {
                const previous = active;
                active = undefined;
                nextAt = now + 1000;
                previous.face.finish();
                return;
            }
            if (active.start === undefined) {
                if (!active.face.prepare()) return;
                active.start = now;
            }
            const elapsed = now - active.start;
            if (elapsed >= duration + settleMs) {
                const previous = active;
                active = undefined;
                if (previous.face.finish(true) === false) {
                    nextAt = now + 1000;
                    return;
                }
                return true;
            }
            const weight = elapsed < closeMs ? ease(elapsed / closeMs) :
                elapsed <= closedUntil ? 1 : ease(Math.max(0, duration - elapsed) / (duration - closedUntil));
            active.face.apply(weight);
            return;
        }
        if (nextAt === undefined) nextAt = now + interval;
        if (now < nextAt) return;
        const face = getFace(now);
        if (!face) {
            nextAt = now + 1000;
            return;
        }
        nextAt = now + interval;
        active = { face, requestedAt: now };
    }

    return {
        tick, reset, setIntervalMs,
        isActive: () => Boolean(active),
        isDue: now => nextAt === undefined || now >= nextAt,
        getIntervalMs: () => interval,
    };
};
