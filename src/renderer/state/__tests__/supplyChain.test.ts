import { describe, it, expect } from 'vitest';
import { producersFor } from '../supplyChain';
import type { BuildingDef } from '../../data/schema';
import type { ResourceId } from '../../data/resourceRegistry';

/**
 * P1 信息可视化 · 供应链提示纯函数测试：产家筛选与日产降序。
 */

function def(id: string, name: string, output: { resource: ResourceId; perDay: number }[]): BuildingDef {
  return {
    id, name, category: '民生', tier: 1, cost: {}, constructionTime: 1,
    output, upkeep: {}, size: { width: 1, height: 1 },
    assetKey: id, upgradeRequires: [], badgeRules: [], description: '', descPlain: '',
  };
}

describe('producersFor — 因果链数据源', () => {
  it('只返回产出该资源的建筑，按单栋日产降序', () => {
    const defs = [
      def('a', '甲', [{ resource: 'cloth', perDay: 2 }]),
      def('b', '乙', [{ resource: 'cloth', perDay: 6 }]),
      def('c', '丙', [{ resource: 'grain', perDay: 9 }]),
    ];
    const r = producersFor('cloth', defs);
    expect(r.map(p => p.defId)).toEqual(['b', 'a']);
    expect(r[0]!.perDay).toBe(6);
  });

  it('无产家返回空表', () => {
    const defs = [def('a', '甲', [{ resource: 'grain', perDay: 9 }])];
    expect(producersFor('rite', defs)).toEqual([]);
  });

  it('多产出建筑取该资源第一条 output 的日产', () => {
    const defs = [def('a', '甲', [
      { resource: 'grain', perDay: 5 },
      { resource: 'cloth', perDay: 3 },
    ])];
    const r = producersFor('cloth', defs);
    expect(r).toHaveLength(1);
    expect(r[0]!.perDay).toBe(3);
  });
});

import { supplyChainRatios } from '../supplyChain';
import type { BuildingInstance } from '../../data/schema';
import type { BuildingProductionDetail } from '../productionSystem';

function instance(defId: string, status: BuildingInstance['status'] = 'working'): BuildingInstance {
  return { defId, status, position: { x: 0, y: 0 }, tier: 1, constructionProgress: 100, modifiers: [] };
}
function output(actualOutput: BuildingProductionDetail['actualOutput']): BuildingProductionDetail {
  return { buildingIndex: 0, logisticsFactor: 1, roadStatus: 'unrestricted', inputSupplyRatio: 1, shortageResource: null, limitingResource: null, actualOutput, actualConsumption: {} };
}
describe('supplyChainRatios — 满产需求与共用原料', () => {
  const upstream = def('hemp', '麻田', [{ resource: 'hemp', perDay: 3 }]);
  const loom = { ...def('loom', '织官', [{ resource: 'cloth', perDay: 4 }]), consumes: { hemp: 2 } };
  it('缺料停产仍显示满产日需，按基础日产向上取整建议', () => {
    const rows = supplyChainRatios([instance('loom'), instance('loom')], [upstream, loom], [output({}), output({})]);
    expect(rows[0]).toMatchObject({ downstreamCount: 2, satisfaction: 0 });
    expect(rows[0]!.inputs[0]).toMatchObject({ upstreamCount: 0, produced: 0, demand: 4, totalDemand: 4, suggested: { defId: 'hemp', count: 2 } });
  });
  it('读取实际地形/民足折算日产，排除施工与蓝图', () => {
    const rows = supplyChainRatios([instance('hemp'), instance('loom'), instance('loom', 'blueprint'), instance('hemp', 'constructing')], [upstream, loom], [output({ hemp: 1 }), output({}), output({}), output({ hemp: 99 })]);
    expect(rows[0]).toMatchObject({ downstreamCount: 1, satisfaction: 0.5 });
    expect(rows[0]!.inputs[0]).toMatchObject({ upstreamCount: 1, produced: 1, demand: 2, suggested: { count: 1 } });
  });
  it('多条链共用燃料计总需求，不能重复当作足额供货', () => {
    const fuel = def('fuel', '炭窑', [{ resource: 'charcoal', perDay: 2 }]);
    const pottery = { ...def('bld_pottery_kiln', '陶窑', [{ resource: 'gold', perDay: 2 }]), consumes: { charcoal: 2 } };
    const forge = { ...def('forge', '冶铁', [{ resource: 'bronze', perDay: 4 }]), consumes: { charcoal: 2 } };
    const rows = supplyChainRatios([instance('fuel'), instance('bld_pottery_kiln'), instance('forge')], [fuel, pottery, forge], [output({ charcoal: 2 }), output({}), output({})]);
    expect(rows.map(r => r.satisfaction)).toEqual([0.5, 0.5]);
    expect(rows[0]!.inputs[0]!.totalDemand).toBe(4);
  });
  it('无下游视为无须补建，无产家不推荐，输入不变', () => {
    const defs = [loom];
    const before = JSON.stringify(defs);
    expect(supplyChainRatios([], defs, [])[0]).toMatchObject({ satisfaction: 1, inputs: [{ suggested: null }] });
    expect(supplyChainRatios([instance('loom')], defs, [output({})])[0]!.inputs[0]!.suggested).toBeNull();
    expect(JSON.stringify(defs)).toBe(before);
  });
});

import { BUILDINGS } from '../../data/buildings';
describe('supplyChainRatios — 原料库存与完整产链', () => {
  it('库存支撑当日供货十成，同时保留零日产配比预警', () => {
    const loom = { ...def('loom', '织官', [{ resource: 'cloth', perDay: 4 }]), consumes: { hemp: 2 } };
    const row = supplyChainRatios([instance('loom')], [loom], [output({ cloth: 4 })])[0]!;
    expect(row.currentSupplyRatio).toBe(1);
    expect(row.satisfaction).toBe(0);
  });
  it('同资源产家优先已解锁，数量按被选产家计算', () => {
    const fast = def('fast', '大麻田', [{ resource: 'hemp', perDay: 20 }]);
    const slow = def('slow', '小麻田', [{ resource: 'hemp', perDay: 1 }]);
    const loom = { ...def('loom', '织官', [{ resource: 'cloth', perDay: 4 }]), consumes: { hemp: 2 } };
    const row = supplyChainRatios([instance('loom')], [fast, slow, loom], [output({})], d => d.id !== 'fast')[0]!;
    expect(row.inputs[0]!.suggested).toMatchObject({ defId: 'slow', count: 2 });
  });
  it('覆盖麻布、木炭、炭陶、锡铜、锡炭冶铁、铜钱礼器全部配方', () => {
    const rows = supplyChainRatios([], BUILDINGS, []);
    const inputsFor = (id: string) => rows.find(r => r.defId === id)!.inputs.map(i => i.resource).sort();
    expect(inputsFor('bld_loom_house')).toEqual(['hemp']);
    expect(inputsFor('bld_charcoal_kiln')).toEqual(['wood']);
    expect(inputsFor('bld_pottery_kiln')).toEqual(['charcoal']);
    expect(inputsFor('bld_smithy')).toEqual(['tin']);
    expect(inputsFor('bld_iron_forge')).toEqual(['charcoal', 'tin']);
    expect(inputsFor('bld_ancestor_shrine')).toEqual(['bronze', 'gold']);
    expect(inputsFor('bld_brewery')).toEqual(['grain']);
    expect(rows).toHaveLength(7);
  });
});
