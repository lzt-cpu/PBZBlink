'use strict';

const UE = require('ue');

exports.createMonsterRefresh = function createMonsterRefresh(getGame, getPlayer, isValid, log) {
    let timer;
    let busy = false;

    function rearmEncounters(game, player, actors) {
        const linked = new Set(), groups = new Set();
        for (let i = 0; i < actors.Num(); i++) {
            const actor = actors.Get(i);
            if (!isValid(actor) || actor.GetDistanceTo(player) > 15000) continue;
            const group = actor.MobGroup;
            if (!isValid(group) || groups.has(group)) continue;
            groups.add(group);
            const scripts = group.Scripts;
            for (let j = 0; j < scripts.Num(); j++) {
                const script = scripts.Get(j);
                if (isValid(script) && isValid(script.SequenceToPlay)) linked.add(script.SequenceToPlay);
            }
        }
        const { $ref, $unref } = require('puerts');
        const out = $ref(UE.NewArray(UE.Actor));
        UE.GameplayStatics.GetAllActorsOfClass(game, UE.LevelSequenceActor.StaticClass(), out);
        const sequences = $unref(out);
        let count = 0, nearby = 0;
        for (let i = 0; i < sequences.Num(); i++) {
            const trigger = sequences.Get(i);
            if (!isValid(trigger) || typeof trigger.ExecuteSeq !== 'function') continue;
            const combat = linked.has(trigger);
            if (!combat && trigger.GetDistanceTo(player) > 15000) continue;
            nearby++;
            log(`encounter trigger ${trigger.GetName()} enemy=${trigger.bSpawnEnemy} linked=${combat} completed=${trigger.bCompleted} quest=${isValid(trigger.BeginQuest)}`);
            if ((!combat && !trigger.bSpawnEnemy) || !trigger.bCompleted || isValid(trigger.BeginQuest)) continue;
            const playback = trigger.GetSequencePlayer?.();
            if (isValid(playback) && playback.IsPlaying()) continue;
            // Let the original overlap or group event start the sequence.
            trigger.ResetToDefaultState();
            if (isValid(trigger)) {
                trigger.bCompleted = false;
                count++;
            }
        }
        log(`encounter groups=${groups.size} linked=${linked.size} nearby=${nearby} rearmed=${count}`);
        return count;
    }

    function stop() {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        busy = false;
    }

    function refresh(onStatus) {
        if (busy) return '正在检查怪物生成情况';
        const game = getGame();
        const player = getPlayer();
        if (!isValid(game) || !isValid(player)) throw new Error('请先进入可操作的地图');
        if (UE.GameplayStatics.IsGamePaused(game)) throw new Error('请先解除暂停');
        const ai = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.SGameAIWorldSubsystem.StaticClass());
        if (!isValid(ai)) throw new Error('未找到地图 AI 子系统');
        const level = player.GetLevel();
        const before = new Map();
        const seen = new Set();
        let reset = 0, failed = 0;
        let rearmed = 0, musicUpdated = false;
        stop();
        busy = true;

        function check(seconds) {
            try {
                if (!isValid(player) || !isValid(ai) || player !== getPlayer() || player.GetLevel() !== level) {
                    stop();
                    onStatus?.('地图或角色已切换，已停止检查');
                    return;
                }
                const actors = ai.GetAllSpawners();
                let pending = 0, fighting = false;
                for (let i = 0; i < actors.Num(); i++) {
                    const actor = actors.Get(i);
                    if (!isValid(actor)) continue;
                    const key = UE.KismetSystemLibrary.GetPathName(actor);
                    const pawn = actor.SpawnedAI;
                    if (isValid(pawn) && pawn !== before.get(key)) {
                        const group = actor.MobGroup;
                        if (!seen.has(key)) log(`monster spawned id=${actor.SpawnerID} pawn=${pawn.GetName()} group=${isValid(group)}`);
                        seen.add(key);
                        if (isValid(group) && group.IsCombating) fighting = true;
                    }
                    if (actor.IsSpawning) pending++;
                }
                try {
                    const music = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.MusicSubsystem.StaticClass());
                    if (isValid(music)) {
                        const engaged = music.EngagedEnemies.Num() + music.EngagedSpecialEnemies.Num();
                        const battle = fighting || engaged > 0 || music.bInBattle;
                        const manager = UE.SubsystemBlueprintLibrary.GetWorldSubsystem(game, UE.PBZLevelSequenceManager.StaticClass());
                        const inScene = isValid(manager) && manager.IsInSequence();
                        if (!musicUpdated && seen.size && battle && !inScene && !music.bDontInitMusic &&
                            !isValid(music.CurPlayingEvent_Story)) {
                            musicUpdated = true;
                            music.UpdateGameplayMusic(false);
                            const volume = music.GetHighestPriorityMusicVolume();
                            if (isValid(volume) && volume.bEnableMusicConfig && isValid(volume.EnemyStateValue) &&
                                !volume.bUseCombatSetting && !volume.bEnableTagOverride) {
                                music.SetMusicState(volume.EnemyStateValue, UE.EMusicType.CombatMusic, true);
                            }
                            log(`encounter battle volume=${isValid(volume) ? volume.GetName() : '-'} event=${isValid(music.CurPlayingEvent_Gameplay) ? music.CurPlayingEvent_Gameplay.GetName() : '-'}`);
                        }
                        log(`encounter music +${seconds}s fighting=${fighting} engaged=${engaged} battle=${music.bInBattle} combatMusic=${music.bIsPlayingCombatMusic} updated=${musicUpdated}`);
                    }
                } catch (error) { log(`encounter music: ${error}`); }
                log(`monster +${seconds}s registered=${actors.Num()} reset=${reset} failed=${failed} new=${seen.size} pending=${pending}`);
                if (seconds < 90 && !(seconds >= 10 && musicUpdated)) timer = setTimeout(() => check(seconds + 2), 2000);
                else stop();
                if (seconds === 10) busy = false;
                if (seconds <= 10) onStatus?.(`重置演出触发器 ${rearmed} 个，检测到 ${seen.size} 个生成点出现新角色` +
                    (seconds < 10 ? '，检查中…' : seen.size ? '' : '，请离开区域再返回'));
            } catch (error) {
                stop();
                log(`monster check failed: ${error}`);
            }
        }

        try {
            const actors = ai.GetAllSpawners();
            const targets = [];
            for (let i = 0; i < actors.Num(); i++) {
                const actor = actors.Get(i);
                if (!isValid(actor)) continue;
                const pawn = actor.SpawnedAI;
                before.set(UE.KismetSystemLibrary.GetPathName(actor), pawn);
                if (isValid(pawn) || actor.IsSpawning || actor.IsSpawnPending?.()) continue;
                targets.push(actor);
            }
            // Clear AI death records before the native respawn pass. Leave spawning to streaming.
            ai.ResetSaveDatas();
            for (const actor of targets) {
                try {
                    if (!isValid(actor) || isValid(actor.SpawnedAI) || actor.IsSpawning) continue;
                    actor.DeleteSaveData?.();
                    actor.ShouldSpawn = true;
                    reset++;
                } catch (error) {
                    failed++;
                    log(`monster reset failed: ${error}`);
                }
            }
            try { rearmed = rearmEncounters(game, player, actors); }
            catch (error) { log(`encounter reset: ${error}`); }
            const respawn = typeof player['Respawn Refresh Monster'] === 'function';
            log(`monster respawn registered=${before.size} reset=${reset} playerEntry=${respawn}`);
            if (respawn) player['Respawn Refresh Monster']();
            if (isValid(ai) && isValid(player)) ai.TryUpdateActorInTriggerStateForAllTriggers(player);
            timer = setTimeout(() => check(2), 2000);
            return `已重置 ${reset} 个生成点，正在检查实际生成情况…`;
        } catch (error) {
            stop();
            log(`monster refresh failed: ${error}`);
            throw error;
        }
    }

    return { refresh, stop };
};
