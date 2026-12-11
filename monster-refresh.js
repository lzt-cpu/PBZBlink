'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');
const scanBatchSize = 32;

exports.createMonsterRefresh = function createMonsterRefresh(getGame, getPlayer, isValid, log) {
    let timer;
    let running = false;
    let revision = 0;

    function clearTimer() {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
    }

    function worldSubsystem(game) {
        try {
            const subsystem = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(
                game, UE.SGameAIWorldSubsystem.StaticClass());
            if (isValid(subsystem)) return subsystem;
        } catch (error) {
            log(`monster refresh subsystem: ${error}`);
        }
        return undefined;
    }

    function allSpawners(game) {
        const subsystem = worldSubsystem(game);
        if (subsystem && typeof subsystem.GetAllSpawners === 'function') {
            return subsystem.GetAllSpawners();
        }
        const actors = $ref(UE.NewArray(UE.Actor));
        UE.GameplayStatics.GetAllActorsWithInterface(
            game, UE.SGameAISpawnerInterface.StaticClass(), actors);
        return $unref(actors);
    }

    function mapNameOf(player) {
        try {
            return UE.KismetSystemLibrary.GetPathName(player.GetLevel()) || '当前地图';
        } catch (_) {}
        return '当前地图';
    }

    function stillCurrent(run, game, player, mapName) {
        return run === revision && isValid(game) && isValid(player) &&
            !UE.GameplayStatics.IsGamePaused(game) && mapNameOf(player) === mapName;
    }

    function notify(onStatus, message) {
        if (typeof onStatus !== 'function') return;
        try { onStatus(message); }
        catch (error) { log(`monster refresh status: ${error}`); }
    }

    function finish(run, message, notifyStatus) {
        if (run !== revision) return;
        running = false;
        clearTimer();
        notify(notifyStatus, message);
    }

    function resetBatch(run, game, player, mapName, spawners, total, index, reset, notifyStatus) {
        if (!stillCurrent(run, game, player, mapName)) {
            finish(run, '地图已切换，怪物状态刷新已取消', notifyStatus);
            return;
        }

        const end = Math.min(index + scanBatchSize, total);
        for (let cursor = index; cursor < end; cursor++) {
            try {
                const spawner = spawners.Get(cursor);
                if (!isValid(spawner)) continue;
                try { spawner.DeleteSaveData?.(); } catch (_) {}
                spawner.ShouldSpawn = true;
                reset++;
            } catch (error) {
                log(`monster state reset: ${error}`);
            }
        }

        if (end < total) {
            if (end % 128 === 0) notify(notifyStatus, `正在重置怪物状态 ${end}/${total}`);
            timer = setTimeout(() => {
                timer = undefined;
                resetBatch(run, game, player, mapName, spawners, total, end, reset, notifyStatus);
            }, 0);
            return;
        }

        try {
            const subsystem = worldSubsystem(game);
            if (subsystem && typeof subsystem.TryUpdateActorInTriggerStateForAllTriggers === 'function') {
                subsystem.TryUpdateActorInTriggerStateForAllTriggers(player);
            }
        } catch (error) {
            log(`monster trigger recheck: ${error}`);
        }

        log(`monster state reset: map=${mapName}, spawners=${reset}`);
        finish(run, `已重置全图 ${reset} 个怪物状态，等待游戏按区域重新生成`, notifyStatus);
    }

    function begin(run, game, player, mapName, notifyStatus) {
        if (!stillCurrent(run, game, player, mapName)) {
            finish(run, '刷新已取消', notifyStatus);
            return;
        }

        let spawners;
        try {
            spawners = allSpawners(game);
        } catch (error) {
            finish(run, `无法读取怪物生成器：${error}`, notifyStatus);
            return;
        }

        try {
            const subsystem = worldSubsystem(game);
            if (subsystem && typeof subsystem.ResetSaveDatas === 'function') subsystem.ResetSaveDatas();
        } catch (error) {
            log(`monster global state reset: ${error}`);
        }

        let total = 0;
        try { total = spawners?.Num?.() ?? 0; } catch (_) {}
        if (!total) {
            finish(run, '当前地图没有怪物生成器', notifyStatus);
            return;
        }

        notify(notifyStatus, `正在重置全图 ${total} 个怪物状态`);
        timer = setTimeout(() => {
            timer = undefined;
            resetBatch(run, game, player, mapName, spawners, total, 0, 0, notifyStatus);
        }, 0);
    }

    function refresh(onStatus) {
        const game = getGame();
        const player = getPlayer();
        if (!isValid(game) || !isValid(player)) throw new Error('请在可操作的地图中刷新怪物');
        if (UE.GameplayStatics.IsGamePaused(game)) throw new Error('游戏暂停时无法刷新怪物');
        if (running) return '怪物状态正在刷新，请稍候';

        clearTimer();
        running = true;
        const run = ++revision;
        const mapName = mapNameOf(player);
        notify(onStatus, '正在准备重置全图怪物状态');
        timer = setTimeout(() => {
            timer = undefined;
            begin(run, game, player, mapName, onStatus);
        }, 0);
        return '已开始重置全图怪物状态';
    }

    function stop() {
        revision++;
        running = false;
        clearTimer();
    }

    return { refresh, stop };
};
