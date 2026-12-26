/** Compare save capture without writing to a profile. Timings are descriptive only. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'eventemitter3';
import { SETTLEMENT_DEFS, type SettlementState } from '../src/renderer/data/settlements';
import { GameStore } from '../src/renderer/state/gameStore';
import { generateMap } from '../src/renderer/state/mapGen';
import { serialize, deserialize } from '../src/renderer/state/saveLoad';

const now = 1_800_000_000_000;
function median(samples: number[]): number {
  return Number(samples.sort((a, b) => a - b)[Math.floor(samples.length / 2)]!.toFixed(2));
}
for (const size of [80, 160]) {
  const settlements = Object.values(SETTLEMENT_DEFS).map((def, i): SettlementState => ({
    id: def.id, name: def.name, biome: def.biome, unlocked: true, buildings: [], productionCarry: {},
    worldMap: generateMap({ width: size, height: size, seed: 322 + i, biome: def.biome }),
    localStockpile: { wood: 900, grain: 750, stone: 450 },
  }));
  const store = new GameStore(new EventEmitter(), {
    settlements, grade: 3, gradeReached: 3, resources: { wood: 3000, grain: 3000, gold: 3000, people: 300 },
  });
  for (let i = 0; i < 25; i++) assert(store.createTradeRoute({
    name: '运粮' + i, fromId: 'capital', toId: i % 2 ? 'mining_town' : 'jiangnan_town',
    mode: 'caravan', outboundCargo: [{ resource: 'grain', amount: 10 }], returnCargo: [],
  }));
  const prior = () => JSON.stringify(serialize({ ...store.getState(), lastSeenTimestamp: now }, now));
  const capture = () => store.captureSaveJson(now);
  const bytes = capture();
  assert(prior() === bytes, 'Save JSON changed');
  const loaded = deserialize(JSON.parse(bytes));
  assert.equal(loaded.settlements.length, 3);
  assert.equal(loaded.tradeRoutes.length, 25);
  const baseline: number[] = [], current: number[] = [];
  for (let i = 0; i < 9; i++) {
    const pair = [prior, capture];
    if (i % 2) pair.reverse();
    for (const run of pair) {
      const start = performance.now();
      const result = run();
      (run === prior ? baseline : current).push(performance.now() - start);
      assert(result === bytes, 'Non-deterministic capture');
    }
  }
  console.log({ size, bytes: Buffer.byteLength(bytes), previousMs: median(baseline), captureMs: median(current) });
}
