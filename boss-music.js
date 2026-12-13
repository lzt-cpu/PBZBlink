'use strict';

const UE = require('ue');

exports.createBossMusic = function createBossMusic(isValid, log) {
    const listeners = new Map();
    const dead = new WeakSet();
    let level, owner, restoreAt = 0, nextCheck = 0, lastError;

    function detach(boss) {
        const callback = listeners.get(boss);
        listeners.delete(boss);
        try {
            if (isValid(boss)) boss.OnCharacterDie.Remove(callback);
        } catch (error) { log(`boss music detach: ${error}`); }
    }

    function stop() {
        for (const boss of listeners.keys()) detach(boss);
        level = owner = undefined;
        restoreAt = 0;
    }

    function watch(boss) {
        if (listeners.has(boss) || !boss.OnCharacterDie) return;
        const onDeath = () => {
            if (listeners.get(boss) !== onDeath) return;
            dead.add(boss);
            restoreAt = Date.now() + 2000;
            log('boss music: death received');
        };
        boss.OnCharacterDie.Add(onDeath);
        listeners.set(boss, onDeath);
    }

    function restore(game) {
        const library = UE.SubsystemBlueprintLibrary;
        const manager = library.GetWorldSubsystem(game, UE.PBZLevelSequenceManager.StaticClass());
        const music = library.GetWorldSubsystem(game, UE.MusicSubsystem.StaticClass());
        if (!isValid(music) || (isValid(manager) && manager.IsInSequence()) ||
            music.bDontInitMusic || isValid(music.CurPlayingEvent_Story)) return;
        for (const enemies of [music.EngagedEnemies, music.EngagedSpecialEnemies]) {
            for (let i = 0; i < enemies.Num(); i++) {
                const enemy = enemies.Get(i);
                if (isValid(enemy) && !dead.has(enemy)) return;
            }
        }
        // Resolve the current volume after any death cinematic or arena transition.
        music.UpdateGameplayMusic(true);
        restoreAt = 0;
        const volume = music.GetHighestPriorityMusicVolume();
        if (isValid(volume) && volume.bEnableMusicConfig && !volume.bUseCombatSetting &&
            !volume.bEnableTagOverride && !volume.bDelayedNoEnemyState) {
            const state = isValid(volume.NoEnemyStateValue) ? volume.NoEnemyStateValue : volume.StateValue;
            if (isValid(state)) music.SetMusicState(state, UE.EMusicType.AmbientMusic, true);
        }
        log(`boss music: restored volume=${isValid(volume) ? volume.GetName() : 'map default'}`);
    }

    function tick(game, player, now) {
        if (now < nextCheck) return;
        nextCheck = now + 500;
        try {
            if (!isValid(game) || !isValid(player)) return;
            const current = player.GetLevel();
            if (level !== current || owner !== player) {
                stop();
                level = current;
                owner = player;
            }
            if (UE.GameplayStatics.IsGamePaused(game)) return;
            const hud = UE.PBZHUDLayout.GetHUDLayout(game);
            if (!isValid(hud)) return;
            const handles = hud.RegisterBossHandles;
            const active = new Set();
            for (let i = 0; i < handles.GetMaxIndex(); i++) {
                if (!handles.IsValidIndex(i)) continue;
                const boss = handles.GetKey(i);
                if (!isValid(boss) || dead.has(boss)) continue;
                active.add(boss);
                watch(boss);
            }
            // Losing a health bar alone can mean retreat or a phase change.
            for (const boss of listeners.keys()) {
                if (!active.has(boss)) detach(boss);
            }
            if (active.size) restoreAt = 0;
            else if (restoreAt && now >= restoreAt) restore(game);
        } catch (error) {
            if (String(error) !== lastError) log(`boss music: ${error}`);
            lastError = String(error);
            nextCheck = now + 5000;
        }
    }

    return { tick, stop };
};
