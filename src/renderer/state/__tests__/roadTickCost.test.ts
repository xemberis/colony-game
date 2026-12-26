import { expect, it } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import type { BuildingInstance } from '../../data/schema';
import { BALANCE } from '../../data/balanceConfig';
import { GameStore } from '../gameStore';

it('settles a working road network in under 0.2 ms per day', () => {
  const width = 48, height = 40;
  const buildings: BuildingInstance[] = [];
  const add = (defId: string, x: number, y: number) => buildings.push({
    defId, position: { x, y }, status: 'working', tier: 1, constructionProgress: 100, modifiers: [],
  });
  add('bld_granary', 0, 0);
  add('bld_quarry', 1, 8);
  add('bld_willow_pavilion', 8, 8);
  for (let x = 4; x < width - 2; x += 3) {
    add('bld_farm', x, 1);
    add('bld_house', x, 4);
  }
  const store = new GameStore(new EventEmitter(), {
    buildings, resources: { ...BALANCE.startingResources, stone: 200 },
    worldMap: { width, height, seed: 42, resourceNodes: [],
      tiles: Array.from({ length: width * height }, () => ({ buildable: true, terrain: 'plain' })) },
  });
  const stroke = Array.from({ length: width }, (_, x) => ({ x, y: 3 }));
  expect(store.placeRoadBatch(stroke, 2)).toMatchObject({ ok: true, changed: width });
  for (let i = 0; i < 300; i++) store.tickDay();
  const network = store.getRoadNetwork();
  const elegance = store.getCityEleganceSummary();
  const days = 720;
  const start = performance.now();
  for (let i = 0; i < days; i++) store.tickDay();
  const perDay = (performance.now() - start) / days;
  process.stdout.write(`[roadTickCost] ${buildings.length} buildings, ${days} days, ${perDay.toFixed(4)} ms/day\n`);
  expect(store.getCurrentDay()).toBe(1020);
  expect(store.getRoadNetwork()).toBe(network);
  expect(store.getCityEleganceSummary()).toBe(elegance);
  expect(perDay).toBeLessThan(.2);
});
