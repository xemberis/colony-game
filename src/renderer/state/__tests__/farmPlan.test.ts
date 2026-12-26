import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { BALANCE } from '../../data/balanceConfig';
import { getBuildingDef } from '../../data/buildingRegistry';
import type { WorldMap } from '../../data/mapSchema';
import type { BuildingInstance } from '../../data/schema';
import { GameStore, type GameState, type IEventEmitter } from '../gameStore';
import { deserialize, serialize } from '../saveLoad';

const farm = getBuildingDef('bld_farm')!;
const bounds = { width: 20, height: 20 };
const world = (): WorldMap => ({
  ...bounds, seed: 1, resourceNodes: [], roads: Array<number>(400).fill(0),
  tiles: Array.from({ length: 400 }, () => ({ terrain: 'plain', buildable: true })),
});
const building = (defId: string, x: number, y: number): BuildingInstance => ({
  defId, position: { x, y }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
});
const makeStore = (initial?: Partial<GameState>) => new GameStore(new EventEmitter() as unknown as IEventEmitter, {
  worldMap: world(), resources: { ...BALANCE.startingResources }, ...initial,
});

describe('备粮试算', () => {
  it('居民口粮以整仓计入人口、供需、备粮三处，实际库存扣量相同', () => {
    const store = makeStore();
    for (let i = 0; i < 4; i++) {
      const before = store.getResources().grain!;
      store.tickDay();
      const charge = before - store.getResources().grain!;
      expect(store.getPopulationStatus().grainCharge).toBe(charge);
      expect(store.getDailyRates().grain?.consumed).toBe(charge);
      expect(store.getFarmPlan()).toMatchObject({ charge, dailyUse: charge, workshops: 0, net: -charge });
    }
    expect(store.getResources()).toMatchObject({ people: 24, grain: 176 });
    expect(store.getPopulationStatus()).toMatchObject({ grainCharge: 20, grainDays: 8.8, shortageDays: 0 });
    expect(store.getFarmPlan()).toMatchObject({ daysLeft: 9, settledNet: -20 });
  });

  it('多阶层口粮先合计再取整，附加供养独立扣整仓', () => {
    const store = makeStore({ resources: { people: 5, grain: 15, cloth: 8 },
      populationClasses: { farmer: 4, worker: 1, soldier: 0, scholar: 0 } });
    expect(store.getPopulationStatus()).toMatchObject({ grainCharge: 5, grainDays: 3 });
    expect(store.getDailyRates().cloth?.consumed).toBe(1);
    expect(store.getFarmPlan()).toMatchObject({ charge: 5, dailyUse: 5 });
  });

  it('连续四日缺粮存读档后保留计数，第五日减员，供粮恢复后清零', () => {
    const store = makeStore({ resources: { grain: 0, people: 24 } });
    for (let i = 0; i < 4; i++) store.tickDay();
    const loaded = makeStore();
    loaded.replaceState(deserialize(serialize(store.getState())));
    expect(loaded.getPopulationStatus()).toMatchObject({ shortageDays: 4, total: 24 });
    loaded.tickDay();
    expect(loaded.getPopulationStatus()).toMatchObject({ shortageDays: 5, total: 23 });
    loaded.addResource('grain', 120);
    loaded.tickDay();
    expect(loaded.getPopulationStatus().shortageDays).toBe(0);
  });

  it('计算补田与缺口，不改变存档、资源或时间', () => {
    const store = makeStore();
    const before = store.getState();
    const plan = store.getFarmPlan();
    expect(plan.count).toBe(2);
    expect(plan).toMatchObject({ needed: 2, wood: 40, labor: 8, pending: 0, stock: 250 });
    expect(plan.after).toBeCloseTo(plan.net + 2 * plan.output);
    expect(plan.after).toBeGreaterThanOrEqual(0);
    expect(store.getFarmPlan(1).after).toBeLessThan(0);
    expect(store.getFarmPlan(6)).toMatchObject({ missingWood: 40, missingLabor: 4 });
    expect(store.getFarmPlan(NaN).count).toBe(2);
    expect(store.getState()).toEqual(before);
  });

  it('在建田按原址预演，尚未付款的蓝图不计入收成，完工后不重复计算', () => {
    const store = makeStore();
    const expected = store.previewFarmYield(1, 1).output;
    expect(store.placeBuilding(farm, 1, 1, bounds).ok).toBe(true);
    expect(store.placeBlueprint(farm, 5, 1, bounds).ok).toBe(true);
    const before = store.getFarmPlan(0);
    expect(before).toMatchObject({ pending: 1, produced: 0, needed: 1, availableWood: 60, idleLabor: 16 });
    expect(before.after - before.net).toBeCloseTo(expected);
    store.tickDay();
    const after = store.getFarmPlan(0);
    expect(after.pending).toBe(0);
    expect(after.produced).toBeCloseTo(expected);
    expect(after.after).toBeCloseTo(after.net);
    expect(after.charge).toBe(Math.ceil(store.getDailyRates().grain!.consumed));
  });

  it.each(['sandbox', 'story'] as const)('%s 选址使用原有路网，邻接、沿河、农户需求与修正叠加后等于真实日产', mode => {
    const map = world();
    map.tiles[2 * bounds.width + 1] = { terrain: 'river', buildable: false };
    map.roads![10 * bounds.width + 10] = 1;
    const store = makeStore({ mode, worldMap: map, buildings: [building('bld_well', 5, 2)] });
    store.addModifier({ id: 'test_yield', name: '样例', category: 'economy', stackable: true,
      effects: [{ target: 'country_grain_output', op: 'mul', value: 1.2 }],
      visualBadge: null, remainingDays: -1, description: '', descPlain: '' });
    const field = store.getRoadNetwork();
    const site = store.previewFarmYield(2, 2);
    expect(store.getRoadNetwork()).toBe(field);
    expect(site.access.roadStatus).toBe('disconnected');
    expect(site.output).toBeCloseTo(store.getFarmPlan().output * 1.35 * 1.3 * (mode === 'story' ? .8 : .65));
    expect(store.placeBuilding(farm, 2, 2, bounds).ok).toBe(true);
    store.tickDay();
    expect(store.getProductionForecast().buildingDetails[1]?.actualOutput.grain).toBeCloseTo(site.output);
  });

  it('分邑使用本地库存及地利，王都供养只计一次，建设可用王都木料', () => {
    const store = makeStore({ grade: 3 });
    expect(store.switchSettlement('mining_town')).toBe(true);
    const mine = store.getFarmPlan(1);
    expect(mine).toMatchObject({ stock: 0, charge: 0, needed: 0, availableWood: 80, idleLabor: 20 });
    expect(store.switchSettlement('jiangnan_town')).toBe(true);
    expect(store.getFarmPlan(1).output / mine.output).toBeCloseTo(1.6 / .65);
    expect(store.switchSettlement('capital')).toBe(true);
    expect(store.getFarmPlan().charge).toBeGreaterThan(0);
  });

  it('旧开局档的空户籍按总人口补齐，已有户籍不覆盖', () => {
    const snapshot = serialize(makeStore().getState());
    snapshot.state.populationClasses = { farmer: 0, worker: 0, soldier: 0, scholar: 0 };
    expect(deserialize(snapshot).populationClasses.farmer).toBe(snapshot.state.resources.people);
    snapshot.state.populationClasses = { farmer: 18, worker: 2, soldier: 0, scholar: 0 };
    expect(deserialize(snapshot).populationClasses).toEqual(snapshot.state.populationClasses);
  });
});
