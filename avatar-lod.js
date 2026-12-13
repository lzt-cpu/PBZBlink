'use strict';

const UE = require('ue');
const headName = /head|face|eyelash|eyebrow|teeth|tongue|(?:^|_)eyes?(?:_|$)/i;
const refreshMs = 750;

exports.createAvatarLod = function createAvatarLod(isValid, log) {
    let pawn;
    const look = require('./actor-look').createLook(isValid, log, () => pawn);
    const settings = require('./avatar-settings').createSettings(look, log);
    let requested = settings.state.level ?? undefined;
    let headOnly = settings.state.headOnly;
    let nextRefresh = 0;
    let refreshError;
    const overrides = new Map();

    function collect() {
        if (!isValid(pawn)) return { meshes: [] };
        const meshes = [];
        const components = pawn.K2_GetComponentsByClass(UE.SkeletalMeshComponent.StaticClass());
        for (let i = 0; i < components.Num(); i++) {
            const component = components.Get(i);
            if (!isValid(component)) continue;
            const asset = component.GetSkeletalMeshAsset();
            if (!isValid(asset) || typeof component.SetForcedLOD !== 'function' ||
                typeof component.GetForcedLOD !== 'function') continue;
            const count = component.GetNumLODs?.();
            if (!(count > 0)) continue;
            const name = asset.GetName();
            meshes.push({ component, count, head: headName.test(name), face: /head|face/i.test(name) });
        }
        const syncClass = UE.LODSyncComponent?.StaticClass();
        const sync = isValid(syncClass) ? pawn.GetComponentByClass(syncClass) : undefined;
        return { meshes, sync: isValid(sync) && Number.isInteger(sync.ForcedLOD) ? sync : undefined };
    }

    function maxLod({ meshes, sync }, onlyHead) {
        const counts = meshes.filter(mesh => !onlyHead || mesh.head).map(mesh => mesh.count);
        if (!onlyHead && sync) counts.push(sync.CurrentNumLODs || 0, sync.NumLODs || 0);
        return Math.max(0, ...counts) - 1;
    }

    function release(component, entry) {
        overrides.delete(component);
        try {
            if (isValid(component) && entry.read() === entry.value) entry.write(entry.original);
        } catch (error) { log(`avatar LOD restore: ${error}`); }
    }

    function resetOverrides() {
        for (const [component, entry] of overrides) release(component, entry);
    }

    function setOverride(component, read, write, value) {
        try {
            const prior = overrides.get(component);
            const current = read();
            if (!Number.isInteger(current)) return false;
            if (current !== value) write(value);
            if (read() !== value) return false;
            overrides.set(component, { read, write, value, original: prior && current === prior.value ? prior.original : current });
            return true;
        } catch (error) {
            log(`avatar LOD override: ${error}`);
            return false;
        }
    }

    function reconcile(snapshot) {
        const { meshes, sync } = snapshot;
        const limit = maxLod(snapshot, headOnly);
        const controlled = new Set();
        const syncedMeshes = new Set();
        const syncCount = sync && (sync.CurrentNumLODs > 0 ? sync.CurrentNumLODs : sync.NumLODs);
        const syncMax = syncCount > 0 ? syncCount - 1 : limit;
        if (!headOnly && sync && syncMax >= 0 &&
            setOverride(sync, () => sync.ForcedLOD, value => { sync.ForcedLOD = value; }, Math.min(requested, syncMax))) {
            controlled.add(sync);
            const synced = sync.SubComponents;
            for (let i = 0; synced && i < synced.Num(); i++) syncedMeshes.add(synced.Get(i));
        }
        for (const { component, count, head } of meshes) {
            if ((headOnly && !head) || syncedMeshes.has(component)) continue;
            // The mesh API uses 1 for LOD 0 and 0 for automatic selection.
            const value = Math.min(requested + 1, count);
            if (setOverride(component, () => component.GetForcedLOD(), lod => component.SetForcedLOD(lod), value)) {
                controlled.add(component);
            }
        }
        for (const [component, entry] of overrides) {
            if (!controlled.has(component)) release(component, entry);
        }
    }

    function read(onlyHead = headOnly) {
        const snapshot = collect();
        const head = snapshot.meshes.find(mesh => mesh.face) ?? snapshot.meshes.find(mesh => mesh.head);
        const body = snapshot.meshes.find(mesh => mesh.component === pawn?.Mesh);
        return {
            requested, headOnly, max: maxLod(snapshot, onlyHead),
            head: head?.component.GetPredictedLODLevel?.(),
            body: body?.component.GetPredictedLODLevel?.(),
            applied: overrides.size > 0,
            notice: settings.notice(),
        };
    }

    function set(level, onlyHead) {
        const snapshot = collect();
        const max = maxLod(snapshot, onlyHead);
        if (level !== undefined && (!Number.isInteger(level) || level < 0 || level > max)) {
            throw new Error(max < 0 ? '当前没有可调整的角色网格' : `当前可选 LOD 0～${max}`);
        }
        if (headOnly !== onlyHead || level === undefined) resetOverrides();
        requested = level;
        headOnly = onlyHead;
        if (requested !== undefined) reconcile(snapshot);
        settings.setLod(requested, headOnly);
        nextRefresh = Date.now() + refreshMs;
    }

    function tick(nextPawn, now) {
        if (nextPawn !== pawn) {
            look.reset();
            resetOverrides();
            pawn = nextPawn;
            settings.queue(now);
            nextRefresh = 0;
        }
        if (isValid(pawn)) settings.restore(now);
        if (requested === undefined || now < nextRefresh) return;
        nextRefresh = now + refreshMs;
        try {
            reconcile(collect());
            refreshError = undefined;
        } catch (error) {
            const message = String(error);
            if (message !== refreshError) log(`avatar LOD refresh: ${message}`);
            refreshError = message;
        }
    }

    return { read, set, tick, look: settings.look, stop() { look.reset(); resetOverrides(); } };
};
