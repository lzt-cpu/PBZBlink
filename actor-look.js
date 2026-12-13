'use strict';

const UE = require('ue');
const shot = '/Game/PBZContent/Sequencer/GenerateSequencer/Seq134/cam01/Seq134_cam01_Main.Seq134_cam01_Main';
function* each(list) {
    if (list) for (let i = 0; i < list.Num(); i++) yield list.Get(i);
}

const prologue = '/Game/PBZContent/Sequencer/GenerateSequencer/Seq001-1/cam01/Seq001-1_cam01_Main.Seq001-1_cam01_Main';
const clothing = new Map([
    ['upper', ['CA_Hun_UpperCloth', 'CA_Hun_UpperCloth']],
    ['skirt', ['CA_Hun_Skirt', 'CA_Hun_Skirt_Climax']],
    ['cape', ['CA_Hun_Cape', 'CA_Hun_Cape_Climax']],
    ['scarf', ['meshScarf', 'meshScarf']],
]);
function templates(outfit = false) {
    const seq = UE.Object.Load(outfit ? prologue : shot);
    for (const ref of each(seq?.BindingReferences?.SortedReferences)) {
        const cls = ref.CustomBinding?.ActorTemplate?.GetClass();
        if (cls?.GetName() === (outfit ? 'BP_Seq_Hun_Climax_C' : 'BP_Seq_Hun_C')) {
            return [...each(cls.SimpleConstructionScript.AllNodes)].map(n => n.ComponentTemplate).filter(Boolean);
        }
    }
    throw Error('未找到过场主角模板');
}

exports.createLook = function (valid, log, getPawn) {
    const changes = new Map();
    function undo(key) {
        const list = changes.get(key);
        if (!list) return;
        changes.delete(key);
        for (const restore of list.reverse()) {
            try { restore(); } catch (e) { log('look restore ' + key + ': ' + e); }
        }
    }
    let stage = '';
    let skinStage = '';
    function reset() {
        for (const key of [...changes.keys()]) undo(key);
        stage = '';
        skinStage = '';
    }

    function setStage(value) {
        if (value === stage) return;
        if (!value) {
            undo('stage');
            stage = '';
            return;
        }
        const pawn = getPawn();
        if (!valid(pawn)) throw Error('请等待主角加载');
        const hair = [...each(pawn.K2_GetComponentsByClass(UE.MeshComponent.StaticClass()))]
            .find(c => c.GetName() === 'CA_Hun_Hair');
        if (!valid(hair)) throw Error('找不到主角原版头发');
        const name = 'MI_ZeroHun_HairCard_' + value;
        const material = UE.Object.Load('/Game/PBZContent/Characters/Hero/Hun_New_V2b/Material/Hun_Status/' + name + '.' + name);
        if (!valid(material)) throw Error('无法加载阶段发色');
        undo('stage');
        stage = '';
        const cleanup = [];
        changes.set('stage', cleanup);
        try {
            for (let i = 0; i < hair.GetNumMaterials(); i++) {
                const old = hair.GetMaterial(i);
                if (!valid(old) || !/MI_ZeroHun_HairCard_/i.test(old.GetName())) continue;
                const parent = old.Parent;
                const mid = hair.CreateDynamicMaterialInstance(i, material, 'None');
                cleanup.push(() => {
                    if (!valid(hair) || hair.GetMaterial(i) !== mid) return;
                    if (valid(old)) hair.SetMaterial(i, old);
                    else if (valid(parent)) hair.CreateDynamicMaterialInstance(i, parent, 'None');
                });
                if (!valid(mid) || mid.Parent !== material) throw Error('发色材质切换失败');
                if (old.GetName().startsWith('MID_')) mid.CopyParameterOverrides(old);
            }
            if (!cleanup.length) throw Error('当前发型没有可用的阶段材质');
            stage = value;
        } catch (e) {
            undo('stage');
            throw e;
        }
    }

    function resetClothes() {
        for (const key of clothing.keys()) undo(key);
    }
    function wear(key, parts) {
        const [name, source] = clothing.get(key);
        const part = parts.find(c => c.GetName() === name);
        const src = templates(true).find(c => c.GetName() === source + '_GEN_VARIABLE');
        if (!valid(part) || !valid(src)) throw Error('当前角色缺少对应服装组件');
        const scarf = key === 'scarf';
        const read = c => scarf ? c.GetSkeletalMeshAsset() : c.GetAsset();
        const old = read(part), next = read(src);
        if (!valid(old) || !valid(next)) throw Error('无法读取服装资源');
        const path = o => UE.KismetSystemLibrary.GetPathName(o);
        const oldPath = path(old);
        const oldMats = [...each(part.GetMaterials())].map(m => {
            const dynamic = !!m?.GetName().startsWith('MID_');
            const base = dynamic ? m.Parent : m;
            return { m, dynamic, asset: valid(base) ? path(base) : '' };
        });
        const mats = [...each(src.GetMaterials())];
        if (!mats.length || mats.some(m => !valid(m)) || mats.length !== oldMats.length)
            throw Error('服装材质槽不匹配');
        function swap(asset) {
            if (scarf) part.SetSkeletalMeshAsset(asset);
            else {
                part.SetAsset(asset);
                part.ForceNextUpdateTeleportAndReset();
            }
        }
        changes.set(key, [() => {
            if (!valid(part) || read(part) !== next) return;
            const original = valid(old) ? old : UE.Object.Load(oldPath);
            if (!valid(original)) throw Error('原服装资源不可用');
            swap(original);
            oldMats.forEach(({m, dynamic, asset}, i) => {
                if (valid(m)) part.SetMaterial(i, m);
                else if (asset && dynamic) part.CreateDynamicMaterialInstance(i, UE.Object.Load(asset), 'None');
                else part.SetMaterial(i, asset ? UE.Object.Load(asset) : null);
            });
        }]);
        try {
            swap(next);
            if (read(part) !== next) throw Error('服装模型切换失败');
            mats.forEach((m, i) => {
                const mid = part.CreateDynamicMaterialInstance(i, m, 'None');
                if (!valid(mid) || mid.Parent !== m) throw Error('服装材质切换失败');
            });
        } catch (e) {
            undo(key);
            throw e;
        }
    }

    function setSkinStage(value) {
        if (value === skinStage) return;
        let skin;
        if (value) {
            const name = 'MI_ZeroHun_Head_' + (value === 'Health' ? 'health' : value);
            skin = UE.Object.Load('/Game/PBZContent/Characters/Hero/Hun_New_V2b/Material/Hun_Status/' + name + '.' + name);
            if (!valid(skin)) throw Error('无法加载阶段皮肤');
        }
        undo('skin');
        skinStage = '';
        if (value) {
            set('skin', true, skin);
            skinStage = value;
        }
    }

    function set(key, enabled, skin) {
        if (!enabled) return undo(key);
        if (changes.has(key)) return;
        const pawn = getPawn();
        if (!valid(pawn)) throw Error('请等待主角加载');
        const parts = [...each(pawn.K2_GetComponentsByClass(UE.MeshComponent.StaticClass()))];
        if (clothing.has(key)) return wear(key, parts);
        const head = parts.find(c => c.GetSkeletalMeshAsset?.()?.GetName() === 'Hun_Head_New');
        if (!head) throw Error('当前头部与过场主角不匹配');
        const cleanup = [];
        changes.set(key, cleanup);
        try {
            if (key === 'skin') {
                const original = head.GetMaterial(0);
                if (!valid(original) || !valid(skin)) throw Error('无法读取皮肤材质');
                const parent = original.Parent;
                const parentPath = valid(parent) ? UE.KismetSystemLibrary.GetPathName(parent) : '';
                const mid = head.CreateDynamicMaterialInstance(0, skin, 'None');
                cleanup.push(() => {
                    if (!valid(head) || head.GetMaterial(0) !== mid) return;
                    if (valid(original)) head.SetMaterial(0, original);
                    else if (parentPath) head.CreateDynamicMaterialInstance(0, UE.Object.Load(parentPath), 'None');
                });
                if (!valid(mid) || mid.Parent !== skin) throw Error('皮肤材质切换失败');
                return;
            }
            const pattern = {brow: /^Hun_Brow_/, lash: /^Hun_Lash_/, hair: /^Normal_Hair_/}[key];
            const sources = templates().filter(c => c.GroomAsset && pattern.test(c.GroomAsset.GetName()));
            if (sources.length !== (key === 'hair' ? 6 : 1)) throw Error('过场毛发资源不完整');
            const transform = head.GetRelativeTransform();
            const identity = UE.KismetMathLibrary.MakeRelativeTransform(transform, transform);
            for (const src of sources) {
                if (src.BindingAsset?.TargetSkeletalMesh !== head.GetSkeletalMeshAsset()) throw Error('毛发绑定与头部不匹配');
                const g = pawn.AddComponentByClass(UE.GroomComponent.StaticClass(), true, identity, true);
                if (!valid(g)) throw Error('无法创建毛发组件');
                cleanup.push(() => { if (valid(pawn) && valid(g)) g.K2_DestroyComponent(pawn); });
                const snap = UE.EAttachmentRule.SnapToTarget;
                if (!g.K2_AttachToComponent(head, 'None', snap, snap, snap, false)) throw Error('挂接头部失败');
                g.bIsMainHair = src.bIsMainHair;
                g.SetGroomAsset(src.GroomAsset);
                g.SetBindingAsset(src.BindingAsset);
                g.SetMaterial(0, src.GetMaterial(0));
                pawn.FinishAddComponent(g, true, identity);
                if (g.GetAttachParent() !== head || g.BindingAsset !== src.BindingAsset || g.GroomAsset !== src.GroomAsset)
                    throw Error('过场毛发绑定失败');
                g.ResetSimulation();
            }
            if (key === 'hair') {
                const hair = parts.find(c => c.GetName() === 'CA_Hun_Hair');
                if (hair && !hair.bHiddenInGame) {
                    cleanup.push(() => { if (valid(hair)) hair.SetHiddenInGame(false, false); });
                    hair.SetHiddenInGame(true, false);
                }
            } else {
                const card = parts.find(c => c.GetName() === 'meshBrowLashCard');
                if (!card) throw Error('找不到原眉睫毛组件');
                const slot = key === 'brow' ? 0 : 1;
                for (let lod = 0; lod < card.GetNumLODs(); lod++) {
                    if (!card.IsMaterialSectionShown(slot, lod)) continue;
                    cleanup.push(() => { if (valid(card)) card.ShowMaterialSection(slot, slot, true, lod); });
                    card.ShowMaterialSection(slot, slot, false, lod);
                }
            }
        } catch (e) {
            undo(key);
            throw e;
        }
    }
    return { set, reset, resetClothes, has: key => changes.has(key), setStage, stage: () => stage,
        setSkinStage, skinStage: () => skinStage };
};
