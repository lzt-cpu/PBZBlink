'use strict';

const UE = require('ue');
const { $ref, $unref } = require('puerts');

const channels = [
    { name: '普通场景模型', cvar: 'r.StaticMeshLODDistanceScale', inverse: true },
    { name: '植被', cvar: 'foliage.LODDistanceScale', inverse: false },
    { name: 'Nanite 场景模型', cvar: 'r.Nanite.MaxPixelsPerEdge', inverse: true },
];
const factors = [0.5, 0.75, 1.25, 1.5, 2];
const near = (a, b) => Math.abs(a - b) <= Math.max(1e-6, Math.abs(b) * 1e-5);

exports.createSceneLod = function createSceneLod(getGame, isValid, log) {
    const overrides = new Map();
    const forcedMeshes = new Map();

    function currentValue(channel) {
        const value = UE.KismetSystemLibrary.GetConsoleVariableFloatValue(channel.cvar);
        return Number.isFinite(value) && value > 0 ? value : undefined;
    }

    const tag = channel => `PBZBlink.SceneLOD.${channel.cvar}`;

    function write(channel, value) {
        const game = getGame();
        if (!isValid(game)) throw new Error('请先进入游戏场景');
        const api = UE.PBZBlueprintFunctionLibrary;
        if (typeof api?.SetConsoleVariableTagged !== 'function' || typeof api?.UnsetConsoleVariablesWithTag !== 'function') {
            throw new Error('当前游戏未开放场景 LOD 写入接口');
        }
        api.SetConsoleVariableTagged(channel.cvar, String(value), tag(channel));
    }

    function read(channel) {
        const value = currentValue(channel);
        const override = overrides.get(channel);
        return { value, factor: override && near(value, override.applied) ? override.factor : undefined };
    }

    function set(channel, factor) {
        const value = currentValue(channel);
        const override = overrides.get(channel);
        const ownsValue = override && near(value, override.applied);
        if (factor === undefined) {
            if (override) {
                UE.PBZBlueprintFunctionLibrary.UnsetConsoleVariablesWithTag(tag(channel));
                log(`scene LOD ${channel.cvar} after removing override: ${currentValue(channel)}`);
            }
            overrides.delete(channel);
            return;
        }
        if (value === undefined) throw new Error(`当前游戏无法读取${channel.name}的 LOD`);
        if (!factors.includes(factor)) throw new Error('请选择面板中的细节倍率');
        const original = ownsValue ? override.original : value;
        const applied = Number((channel.inverse ? original / factor : original * factor).toPrecision(9));
        if (near(value, applied) && !ownsValue) return;
        if (!near(value, applied)) {
            write(channel, applied);
            const actual = currentValue(channel);
            if (!near(actual, applied)) {
                if (ownsValue) write(channel, override.applied);
                else UE.PBZBlueprintFunctionLibrary.UnsetConsoleVariablesWithTag(tag(channel));
                throw new Error(`${channel.name}的设置仍被游戏拒绝（实际值 ${actual ?? '不可读'}）`);
            }
        }
        overrides.set(channel, { original, applied, factor });
        log(`scene LOD ${channel.cvar}: ${original} -> ${applied} (${factor}x detail)`);
    }

    function probe() {
        const game = getGame();
        if (!isValid(game)) return undefined;
        const controller = UE.GameplayStatics.GetPlayerController(game, 0);
        if (!isValid(controller)) return undefined;
        const camera = controller.PlayerCameraManager;
        if (!isValid(camera)) return undefined;
        const start = camera.GetCameraLocation();
        const forward = UE.KismetMathLibrary.GetForwardVector(camera.GetCameraRotation());
        const end = new UE.Vector();
        end.X = start.X + forward.X * 30000;
        end.Y = start.Y + forward.Y * 30000;
        end.Z = start.Z + forward.Z * 30000;
        const ignored = UE.NewArray(UE.Actor);
        const pawn = controller.K2_GetPawn();
        if (isValid(pawn)) ignored.Add(pawn);
        const hit = $ref(new UE.HitResult());
        const color = new UE.LinearColor();
        if (!UE.KismetSystemLibrary.LineTraceSingle(game, start, end, UE.ETraceTypeQuery.TraceTypeQuery1,
            false, ignored, UE.EDrawDebugTrace.None, hit, true, color, color, 0)) return undefined;
        const component = $unref(hit)?.Component;
        if (!isValid(component)) return undefined;
        const mesh = component.StaticMesh;
        if (!isValid(mesh)) return { name: component.GetName() };
        const count = mesh.GetNumLODs?.();
        const forced = component.ForcedLodModel;
        return { component, name: mesh.GetName(), count, forced };
    }

    function forceMesh(target, level) {
        const component = target?.component;
        if (!isValid(component) || typeof component.SetForcedLodModel !== 'function' ||
            !Number.isInteger(component.ForcedLodModel)) throw new Error('请对准可调整的静态模型');
        const previous = forcedMeshes.get(component);
        const current = component.ForcedLodModel;
        if (level === undefined && (!previous || current !== previous.value)) {
            forcedMeshes.delete(component);
            return;
        }
        if (level !== undefined && (!Number.isInteger(level) || level < 0 || level >= target.count)) {
            throw new Error('此模型没有该 LOD 档位');
        }
        const next = level === undefined ? previous?.original ?? 0 : level + 1;
        component.SetForcedLodModel(next);
        if (component.ForcedLodModel !== next) throw new Error('此模型未接受强制 LOD');
        if (level === undefined) forcedMeshes.delete(component);
        else forcedMeshes.set(component, { original: previous?.value === current ? previous.original : current, value: next });
    }

    function stop() {
        for (const channel of overrides.keys()) {
            try { set(channel, undefined); }
            catch (error) { log(`scene LOD restore ${channel.cvar}: ${error}`); }
        }
        for (const [component, { original, value }] of forcedMeshes) {
            try {
                if (isValid(component) && component.ForcedLodModel === value) component.SetForcedLodModel(original);
            } catch (error) { log(`scene mesh LOD restore: ${error}`); }
        }
        forcedMeshes.clear();
    }

    return { channels, factors, read, set, probe, forceMesh, stop };
};
