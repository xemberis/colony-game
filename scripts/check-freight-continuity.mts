/** Compare three independent 16×16 town economies without using the filesystem or browser storage. */
import assert from 'node:assert/strict';
import { EventEmitter } from 'eventemitter3';
import { SETTLEMENT_DEFS, type SettlementId, type SettlementState } from '../src/renderer/data/settlements';
import { getBuildingDef } from '../src/renderer/data/buildingRegistry';
import { GameStore, STATE_EVENTS } from '../src/renderer/state/gameStore';
import { generateMap } from '../src/renderer/state/mapGen';
import { serialize, deserialize } from '../src/renderer/state/saveLoad';
import type { TradeRouteDraft } from '../src/renderer/state/tradeRouteSystem';

const towns: SettlementId[] = ['capital', 'mining_town', 'jiangnan_town'];
function start() {
  const settlements = towns.map((id, i): SettlementState => {
    const def = SETTLEMENT_DEFS[id];
    const worldMap = generateMap({ width: 16, height: 16, seed: 520 + i, biome: def.biome });
    worldMap.tiles = worldMap.tiles.map(() => ({ terrain: 'plain', buildable: true }));
    worldMap.resourceNodes = [];
    return { id, name: def.name, biome: def.biome, worldMap, unlocked: true, buildings: [],
      productionCarry: {}, localStockpile: { wood: 230, stone: 220, grain: 100, gold: 30 } };
  });
  const store = new GameStore(new EventEmitter(), {
    rngSeed: 19, grade: 3, gradeReached: 3, mode: 'sandbox', npcCountries: [], settlements,
    resources: { wood: 900, gold: 900, grain: 700, stone: 600, people: 60 },
  });
  store.startNewGameNpcs(19);
  for (const town of store.getSettlements()) {
    assert(store.switchSettlement(town.id));
    ['farm', 'woodcutter', 'farm', 'house'].forEach((name, i) => {
      const def = getBuildingDef('bld_' + name);
      assert(def && store.placeBuilding(def, i * 3, 0, town.worldMap).ok, name);
    });
  }
  towns.forEach((id, i) => assert(store.createTradeRoute({
    name: '邑运' + i, mode: 'caravan', fromId: id, toId: towns[(i + 1) % towns.length]!,
    outboundCargo: [{ resource: 'wood', amount: 6 }], returnCargo: [{ resource: 'grain', amount: 5 }],
  })));
  assert(store.switchSettlement('capital'));
  return store;
}

function ledger(store: GameStore) {
  return {
    day: store.getCurrentDay(), people: store.getPopulationStatus(), grade: store.getGrade(),
    routes: store.getTradeRoutes(), stocks: store.getSettlements().map(town => ({
      id: town.id, stock: town.localStockpile, buildings: town.buildings, productionCarry: town.productionCarry,
    })),
  };
}

function reload(store: GameStore) {
  const json = JSON.stringify(serialize(store.getState()));
  store.replaceState(deserialize(JSON.parse(json)));
}

const reference = start(), visiting = start(), resumed = start();
const recovered = start();
let restores = 0;
for (let day = 1; day <= 360; day++) {
  const active = towns[day % towns.length]!;
  assert(visiting.switchSettlement(active));
  assert(resumed.switchSettlement(active));
  for (const store of [reference, visiting, resumed, recovered]) store.tickDay();
  if (day === 12) {
    assert(recovered.switchSettlement('mining_town'));
    const blob = JSON.parse(JSON.stringify(serialize(recovered.getState())));
    delete blob.state.buildings;
    delete blob.state.resources;
    blob.state.worldMap = null;
    recovered.replaceState(deserialize(blob));
    assert.equal(recovered.getActiveSettlementId(), 'mining_town');
    assert.equal(recovered.getState().worldMap.width, 16);
    assert.equal(recovered.getState().buildings.length, 4);
    reload(recovered);
  }
  if (day % 17 === 0) { reload(resumed); restores++; }
  assert.equal(resumed.getActiveSettlementId(), active);
  const expected = ledger(reference);
  assert.deepEqual(ledger(visiting), expected, 'switching towns altered day ' + day);
  assert.deepEqual(ledger(resumed), expected, 'restored ledger diverged on day ' + day);
  assert.deepEqual(ledger(recovered), expected, 'recovered town diverged on day ' + day);
}

// Reuse the same economy. The two branches differ by one voluntary route.
const plan = resumed.getCapitalGrainSupply();
assert(plan && plan.available >= 40 && plan.id === 'jiangnan_town');
assert.equal(resumed.getTreasuryResources().grain, 0);
const draft: TradeRouteDraft = { name: '入都供粮', mode: 'caravan', fromId: plan.id, toId: 'capital',
  outboundCargo: [{ resource: 'grain', amount: plan.amount }], returnCargo: [] };
const quote = resumed.previewTradeRoute(draft);
assert(quote.ok && quote.route && quote.route.inTransit.grain === plan.amount);
assert.deepEqual(ledger(resumed), ledger(reference), 'preview changed the ledger');
assert(resumed.createTradeRoute(draft));
const routeId = quote.route.id;
let received = 0;
resumed.on(STATE_EVENTS.TRADE_ROUTE_DELIVERED, payload => {
  if (payload.id === routeId && payload.to === 'capital') received += payload.cargo.grain ?? 0;
});
for (let day = 1; day <= quote.route.tripDays; day++) {
  if (day === 2) reload(resumed);
  reference.tickDay();
  resumed.tickDay();
  if (day < quote.route.tripDays) assert.equal(received, 0);
}
assert.equal(received, plan.amount);
assert.equal(resumed.getPopulationStatus().shortageDays, 0);
assert(reference.getPopulationStatus().shortageDays > 0);
console.log({ days: 360, restores, stock: visiting.getSettlements().map(t => t.localStockpile.grain),
  firstDelivery: received, day: resumed.getCurrentDay(), grainAfterDelivery: resumed.getTreasuryResources().grain,
  shortageDays: [reference.getPopulationStatus().shortageDays, resumed.getPopulationStatus().shortageDays] });
