'use strict';

const UE = require('ue');

exports.createFaceCurveInjector = function createFaceCurveInjector(isValid, log) {
    let graph;
    let slots = [];

    function clear() {
        if (!isValid(graph)) return;
        for (const { property, names, values, mode } of slots) {
            const node = graph[property];
            node.ApplyMode = mode;
            for (let i = 0; i < values.length; i++) {
                if (node.CurveNames.Get(i) === names[i]) node.CurveValues.Set(i, values[i]);
            }
        }
    }

    function bind(instance) {
        if (!isValid(instance)) throw new Error('face post-process graph unavailable');
        if (instance === graph) return;
        clear();
        graph = instance;
        slots = [];
        for (const suffix of ['', '_1', '_2', '_3', '_4', '_5', '_6']) {
            const property = 'AnimGraphNode_ModifyCurve' + suffix;
            const node = instance[property];
            const count = node?.CurveNames?.Num() ?? 0;
            if (!count || node.CurveValues?.Num() !== count) continue;
            const names = [];
            const values = [];
            for (let i = 0; i < count; i++) {
                names.push(node.CurveNames.Get(i));
                values.push(node.CurveValues.Get(i));
            }
            slots.push({ property, names, values, mode: node.ApplyMode });
        }
        log('face curve injection configured ' + slots.reduce((count, slot) => count + slot.names.length, 0) + ' curve slots');
    }

    function apply(values) {
        if (!isValid(graph)) return 0;
        let count = 0;
        for (const { property, names } of slots) {
            const node = graph[property];
            node.ApplyMode = UE.EModifyCurveApplyMode.Add;
            const curveValues = node.CurveValues;
            for (let i = 0; i < names.length; i++) {
                const value = values[names[i]];
                if (!Number.isFinite(value)) continue;
                curveValues.Set(i, value);
                count++;
            }
        }
        return count;
    }

    return {
        bind,
        apply,
        clear,
        hasCurve: name => slots.some(slot => slot.names.includes(name)),
        getCurveValue: name => isValid(graph) ? graph.GetCurveValue(name) : undefined,
        isBound: () => isValid(graph) && slots.length > 0,
    };
};
