import { expect, it } from 'vitest';
import type { BuildingInstance } from '../../data/schema';
import { productionTick } from '../domains/constructionDomain';
import { dailyRatesSnapshot } from '../domains/resourceDomain';

it('settles and forecasts a large town with a mix of working and inactive buildings', () => {
  const types = ['bld_house', 'bld_farm', 'bld_farm', 'bld_well', 'bld_market', 'bld_quarry', 'bld_woodcutter', 'bld_farm'];
  const buildings: BuildingInstance[] = Array.from({ length: 768 }, (_, i) => ({
    defId: types[i % types.length]!, position: { x: (i % 32) * 3, y: Math.floor(i / 32) * 3 },
    status: i % 17 === 0 ? 'paused' : 'working', tier: 1, constructionProgress: 100, modifiers: [],
  }));
  const resources = { grain: 500, gold: 500, wood: 100 };
  const populationClasses = { farmer: 0, worker: 0, soldier: 0, scholar: 0 };
  const simulate = () => {
    const forecast = dailyRatesSnapshot({ buildings, resources, populationClasses, activeModifiers: [] });
    const result = productionTick(buildings, resources, [], {});
    return { forecast, result };
  };
  for (let i = 0; i < 5; i++) simulate();
  const samples = [];
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    const { forecast, result } = simulate();
    samples.push(performance.now() - start);
    expect(result.detail.grain!.net + (result.fractionalCarry.grain ?? 0)).toBeCloseTo(forecast.grain!.net, 7);
    expect(result.detail.grain!.net).toBeGreaterThan(0);
    expect(result.buildingDetails).toHaveLength(buildings.length);
  }
  const median = samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
  process.stdout.write(`[productionCost] ${buildings.length} buildings, forecast + settlement ${median.toFixed(3)} ms (median)\n`);
  expect(median).toBeLessThan(20);
});
