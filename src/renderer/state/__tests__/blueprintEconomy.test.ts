import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { BUILDINGS } from '../../data/buildings';
import { getBuildingDef } from '../../data/buildingRegistry';
import { RESOURCE_IDS } from '../../data/resourceRegistry';
import type { BuildingInstance, BuildingStatus } from '../../data/schema';
import { GameStore, type GameState, type IEventEmitter } from '../gameStore';
import { computeProductionTick } from '../productionSystem';
import { settleOfflineReward } from '../offlineReward';
import { computeClassNeedState } from '../classNeeds';
import { canStartProject } from '../megaProjectSystem';
import { HISTORIAN_ADVICES } from '../historianSystem';

function building(defId: string, status: BuildingStatus = 'blueprint', x = 2, y = 0): BuildingInstance {
  return { defId, status, position: { x, y }, tier: 1, constructionProgress: 0, modifiers: [] };
}

function storeWith(buildings: BuildingInstance[], overrides: Partial<GameState> = {}): GameStore {
  return new GameStore(new EventEmitter() as unknown as IEventEmitter, {
    currentDay: 10,
    resources: { people: 40, grain: 1000, wood: 200, gold: 100, hemp: 100, charcoal: 100 },
    buildings,
    ...overrides,
  });
}

// Include every definition so future passive bonuses and recipes inherit this regression guard.
const blueprints = () => BUILDINGS.map((def, index) => building(def.id, 'blueprint', index * 4 + 2));

describe('M1-B blueprint economy isolation', () => {
  it('reserves no labor or strata, grants no housing, storage, services, grade or unlocks', () => {
    const existing = [building('bld_farm', 'working', 0), building('bld_market', 'constructing', 20)];
    const base = storeWith(structuredClone(existing));
    const planned = storeWith([...structuredClone(existing), ...blueprints()]);

    expect(base.getEmployedLabor()).toBeGreaterThan(0);
    expect(planned.getEmployedLabor()).toBe(base.getEmployedLabor());
    expect(planned.getIdleLabor()).toBe(base.getIdleLabor());
    expect(planned.getClassOccupation()).toEqual(base.getClassOccupation());
    expect(planned.getIdleByClass()).toEqual(base.getIdleByClass());
    expect(planned.getHousingCap()).toBe(base.getHousingCap());
    expect(planned.getGradeProgress()).toEqual(base.getGradeProgress());
    expect(planned.getAvailableUnitTypesForUi()).toEqual(base.getAvailableUnitTypesForUi());
    for (const id of RESOURCE_IDS) expect(planned.getResourceCap(id)).toBe(base.getResourceCap(id));
    for (const def of BUILDINGS) {
      expect(planned.getBuildingUnlockInfo(def)).toEqual(base.getBuildingUnlockInfo(def));
    }
    for (const cls of ['farmer', 'worker', 'soldier', 'scholar'] as const) {
      expect(computeClassNeedState(cls, planned.getBuildings(), { grain: 100, rite: 100 }))
        .toEqual(computeClassNeedState(cls, base.getBuildings(), { grain: 100, rite: 100 }));
    }
  });

  it('adds neither output, raw-material demand, upkeep nor adjacency to rates and forecast', () => {
    const existing = [building('bld_farm', 'working', 0), building('bld_loom_house', 'working', 20)];
    const base = storeWith(structuredClone(existing));
    const plannedBuildings = blueprints();
    // A planned well is close enough to the farm to catch accidental adjacency bonuses.
    plannedBuildings.find(b => b.defId === 'bld_well')!.position = { x: 2, y: 0 };
    const planned = storeWith([...structuredClone(existing), ...plannedBuildings]);
    expect(planned.getDailyRates()).toEqual(base.getDailyRates());
    const forecast = planned.getProductionForecast();
    const original = base.getProductionForecast();
    expect(forecast.deltas).toEqual(original.deltas);
    expect(forecast.detail).toEqual(original.detail);
    expect(forecast.fractionalCarry).toEqual(original.fractionalCarry);
    expect(forecast.buildingDetails.slice(0, existing.length)).toEqual(original.buildingDetails);
    for (const detail of forecast.buildingDetails.slice(existing.length)) {
      expect(detail.actualOutput).toEqual({});
      expect(detail.actualConsumption).toEqual({});
      expect(detail.shortageResource).toBeNull();
    }
    expect(settleOfflineReward(86_400_001, 1, planned.getBuildings(), []))
      .toEqual(settleOfflineReward(86_400_001, 1, base.getBuildings(), []));
  });

  it('cannot supply a working downstream processor with planned upstream production', () => {
    const kiln = building('bld_charcoal_kiln', 'working', 20);
    const result = computeProductionTick(
      [kiln, building('bld_woodcutter')], getBuildingDef, [], {}, () => 1,
      { resources: { wood: 0 }, definitions: BUILDINGS },
    );
    expect(result.deltas.charcoal ?? 0).toBe(0);
    expect(result.deltas.wood ?? 0).toBe(0);
    expect(result.buildingDetails[0]!.inputSupplyRatio).toBe(0);
    expect(result.buildingDetails[0]!.shortageResource).toBe('wood');
  });

  it('does not advance construction, change daily simulation or earn construction points', () => {
    const existing = [building('bld_farm', 'working', 0)];
    const base = storeWith(structuredClone(existing));
    const planned = storeWith([...structuredClone(existing), ...blueprints()]);
    expect(planned.getScoreCard()).toEqual(base.getScoreCard());
    base.tickDay();
    planned.tickDay();
    const plannedState = structuredClone(planned.getState());
    expect(plannedState.buildings.slice(existing.length).every(b => b.status === 'blueprint' && b.constructionProgress === 0)).toBe(true);
    expect(plannedState.buildings).toBe(plannedState.settlements[0]!.buildings);
    plannedState.buildings.splice(existing.length);
    expect(plannedState).toEqual(base.getState());
  });

  it('does not trigger the five-building adjacency hint; constructing buildings still count', () => {
    const seenJitHints = HISTORIAN_ADVICES.filter(a => a.id !== 'hist_10_no_adjacency').map(a => a.id);
    const planned = storeWith([building('bld_farm', 'working', 0), ...blueprints()], { seenJitHints: [...seenJitHints] });
    planned.tickDay();
    expect(planned.getState().seenJitHints).not.toContain('hist_10_no_adjacency');
    const constructing = Array.from({ length: 4 }, (_, index) => building('bld_house', 'constructing', index * 5 + 10));
    const active = storeWith([building('bld_farm', 'working', 0), ...constructing], { seenJitHints: [...seenJitHints] });
    active.tickDay();
    expect(active.getState().seenJitHints).toContain('hist_10_no_adjacency');
  });

  it('cannot satisfy mega-project prerequisites until committed, retaining existing constructing behavior', () => {
    const temple = building('bld_grand_temple');
    expect(canStartProject('proj_nine_cauldrons', [temple], []))
      .toEqual({ ok: false, reason: 'missing_prerequisite' });
    expect(storeWith([temple]).startMegaProject('proj_nine_cauldrons')).toBe(false);
    temple.status = 'constructing';
    expect(canStartProject('proj_nine_cauldrons', [temple], [])).toEqual({ ok: true });
    expect(storeWith([temple]).startMegaProject('proj_nine_cauldrons')).toBe(true);
  });
});
