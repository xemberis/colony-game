import { EventEmitter } from 'eventemitter3';
import { describe, expect, it, vi } from 'vitest';
import { GameStore, STATE_EVENTS } from '../gameStore';
import type { TradeRouteDraft } from '../tradeRouteSystem';
import { serialize, deserialize } from '../saveLoad';

const mineralRoute: TradeRouteDraft = {
  name: '矿邑运锡石', mode: 'caravan', fromId: 'mining_town', toId: 'capital',
  outboundCargo: [{ resource: 'tin', amount: 20 }, { resource: 'stone', amount: 15 }],
  returnCargo: [{ resource: 'grain', amount: 30 }],
};

function setup(buildings: ReturnType<GameStore['getState']>['buildings'] = []) {
  const store = new GameStore(new EventEmitter(), { rngSeed: 17, grade: 2, npcCountries: [],
    buildings,
    resources: { grain: 500, wood: 100, gold: 100, people: 12 },
    populationClasses: { soldier: 5, farmer: 7, worker: 0, scholar: 0 } });
  const mine = store.getSettlements().find(s => s.id === 'mining_town')!;
  Object.assign(mine.localStockpile, { tin: 20, stone: 15 });
  expect(store.createTradeRoute(mineralRoute)).toBe(true);
  return store;
}

describe('cross-settlement freight through GameStore', () => {
  it('records actual copper only after the day following arrival and keeps it out of saved state', () => {
    const store = setup([{ defId: 'bld_smithy', status: 'working', position: { x: 0, y: 0 },
      tier: 2, constructionProgress: 100, modifiers: [] }]);
    const smithyOutput = () => store.getLastTownProduction()?.buildingDetails[0]?.actualOutput.bronze ?? 0;
    expect(store.getTradeRoutes()[0]).toMatchObject({ inTransit: { tin: 20, stone: 15 } });
    expect(store.getLastTownProduction()).toBeUndefined();
    for (let day = 1; day <= 4; day++) {
      store.tickDay();
      expect(smithyOutput()).toBe(0);
    }
    expect(store.getResources().tin).toBe(20);
    expect(store.getProductionForecast().buildingDetails[0]?.actualOutput.bronze).toBeGreaterThan(0);
    expect(store.getTradeRoutes()[0]).toMatchObject({ inTransit: { grain: 30 }, phase: 'return' });
    const before = store.getResources().bronze ?? 0;
    store.tickDay();
    expect(store.getLastCapitalBronzeDelta()).toBe((store.getResources().bronze ?? 0) - before);
    expect(smithyOutput()).toBeGreaterThan(0);
    expect(store.getLastTownProduction()?.buildingDetails[0]?.actualConsumption.tin).toBeGreaterThan(0);
    const capital = store.getLastTownProduction();
    expect(store.switchSettlement('mining_town')).toBe(true);
    expect(store.getLastTownProduction()?.buildingDetails).toEqual([]);
    expect(store.switchSettlement('capital')).toBe(true);
    expect(store.getLastTownProduction()).toBe(capital);

    const data = serialize(store.getState());
    expect(JSON.stringify(data)).not.toContain('actualOutput');
    const readBack = deserialize(data);
    store.replaceState(readBack);
    expect(store.getLastCapitalBronzeDelta()).toBeUndefined();
    expect(store.getLastTownProduction()).toBeUndefined();
    for (let day = 6; day <= 8; day++) store.tickDay();
    expect(store.getSettlements().find(town => town.id === 'mining_town')?.localStockpile.grain).toBe(30);
    expect(store.getLastTownProduction()).toBeDefined();
    expect(store.removeBuilding(store.getBuildings()[0]!)).toBe(true);
    expect(store.getLastTownProduction()?.buildingDetails).toEqual([]);
  });
  it('separates real incoming cargo, paused loads and overflow without copying the world or double-counting stock', () => {
    const store = setup();
    const capital = store.getSettlements().find(t => t.id === 'capital')!;
    const mine = store.getSettlements().find(t => t.id === 'mining_town')!;
    capital.localStockpile.tin = 9997.25;
    capital.localStockpile.stone = 10005;
    mine.localStockpile.tin = 12;
    expect(store.createTradeRoute(mineralRoute)).toBe(true);
    const snapshot = vi.spyOn(store, 'getState');
    const routes = vi.spyOn(store, 'getTradeRoutes');
    const ledger = store.getWarehouseLedger();
    expect(ledger.has('jiangnan_town')).toBe(false);
    expect(ledger.get('capital')).not.toHaveProperty('people');
    expect(ledger.get('capital')).not.toHaveProperty('influence');
    expect(ledger.get('capital')!.tin).toEqual({ stock: 9997.25, room: 1.75, incoming: 32, paused: 0, shortfall: 31 });
    expect(ledger.get('capital')!.stone).toEqual({ stock: 10005, room: -6, incoming: 15, paused: 0, shortfall: 21 });
    expect(ledger.get('mining_town')!.tin.stock).toBe(0);
    expect(ledger.get('mining_town')!.grain.incoming).toBe(0);
    ledger.get('capital')!.tin.stock = 20;
    expect(store.toggleTradeRoutePause('route-1')).toBe(true);
    expect(store.getWarehouseLedger().get('capital')!.tin)
      .toEqual({ stock: 9997.25, room: 1.75, incoming: 12, paused: 20, shortfall: 11 });
    expect(snapshot).not.toHaveBeenCalled();
    expect(routes).not.toHaveBeenCalled();
  });

  it('tracks the real destination on a return leg and recalculates the capacity of each town', () => {
    const store = setup();
    for (let i = 0; i < 4; i++) store.tickDay();
    const town = store.getSettlements().find(t => t.id === 'mining_town')!;
    const before = store.getWarehouseLedger().get('mining_town')!.grain;
    expect(before.incoming).toBe(30);
    expect(store.getWarehouseLedger().get('capital')!.tin).toMatchObject({ stock: 20, incoming: 0 });
    town.buildings.push({ defId: 'bld_granary', status: 'working' } as typeof town.buildings[number]);
    expect(store.getWarehouseLedger().get('mining_town')!.grain.room).toBe(before.room + 5000);
    expect(store.getWarehouseLedger().get('capital')!.tin.room).toBe(9979);
  });

  it('proposes the largest unlocked grain source and reports incoming active loads separately from paused routes', () => {
    const store = new GameStore(new EventEmitter(), { rngSeed: 17, grade: 3, gradeReached: 3, npcCountries: [],
      resources: { wood: 500, gold: 500, grain: 0, people: 32 } });
    expect(store.getCapitalGrainSupply()).toBeNull();
    const mine = store.getSettlements().find(t => t.id === 'mining_town')!;
    const south = store.getSettlements().find(t => t.id === 'jiangnan_town')!;
    mine.localStockpile.grain = 5703;
    south.localStockpile.grain = 9999;
    store.switchSettlement('mining_town');
    const before = store.getState();
    const supply = store.getCapitalGrainSupply()!;
    expect(supply).toMatchObject({ id: 'jiangnan_town', amount: 40, available: 9999, existing: 0, incoming: 0 });
    expect(store.getState()).toEqual(before);
    expect(store.createTradeRoute({ name: '入都粮运', mode: 'caravan', fromId: supply.id, toId: 'capital',
      outboundCargo: [{ resource: 'grain', amount: supply.amount }], returnCargo: [] })).toBe(true);
    expect(store.getCapitalGrainSupply()).toMatchObject({ incoming: 40, available: 9959, existing: 1, paused: 0 });
    expect(store.toggleTradeRoutePause('route-1')).toBe(true);
    expect(store.getCapitalGrainSupply()).toMatchObject({ incoming: 0, existing: 1, paused: 1 });
    expect(store.toggleTradeRoutePause('route-1')).toBe(true);
    const delivered = vi.fn();
    store.on(STATE_EVENTS.TRADE_ROUTE_DELIVERED, delivered);
    for (let day = 0; day < 4; day++) store.tickDay();
    expect(delivered.mock.calls[0]![0]).toMatchObject({ to: 'capital', cargo: { grain: 40 } });
    expect(store.getCapitalGrainSupply()).toMatchObject({ incoming: 0, existing: 1 });
    expect(store.getResources().grain).toBe(5703);
  });

  it('does not propose locked, fractional-only, or over-cap shipments', () => {
    const store = setup();
    const mine = store.getSettlements().find(t => t.id === 'mining_town')!;
    const capital = store.getSettlements().find(t => t.id === 'capital')!;
    mine.localStockpile.grain = 0.75;
    expect(store.getCapitalGrainSupply()).toBeNull();
    mine.localStockpile.grain = 70.25;
    capital.localStockpile.grain = 9997.25;
    expect(store.getCapitalGrainSupply()).toMatchObject({ amount: 1, available: 70 });
    capital.localStockpile.grain = 9998.5;
    expect(store.getCapitalGrainSupply()).toBeNull();
    capital.localStockpile.grain = 10000;
    expect(store.getCapitalGrainSupply()).toBeNull();
  });

  it('queues only actionable routes, clamps a vanishing last page and detaches all visible cargo', () => {
    const store = setup();
    expect(store.createTradeRoute(mineralRoute)).toBe(true);
    expect(store.createTradeRoute({ ...mineralRoute, outboundCargo: [] })).toBe(true);
    expect(store.getTradeRoutePage('all', 0, 1).counts).toEqual({ all: 3, paused: 0, unloading: 0, shortage: 1 });
    expect(store.getTradeRoutePage('shortage', 0, 3).rows[0]?.id).toBe('route-2');
    const first = store.getTradeRoutePage('all', 0, 1);
    first.rows[0]!.outboundCargo[0]!.amount = 999;
    first.rows[0]!.inTransit.tin = 999;
    expect(store.getTradeRoutes()[0]).toMatchObject({ outboundCargo: mineralRoute.outboundCargo, inTransit: { tin: 20 } });
    expect(store.toggleTradeRoutePause('route-2')).toBe(true);
    expect(store.getTradeRoutePage('shortage', 99, 1)).toMatchObject({ page: 0, pages: 1, rows: [], counts: { paused: 1, shortage: 0 } });
    expect(store.removeTradeRoute('route-3')).toBe(true);
    expect(store.getTradeRoutePage('all', 2, 1)).toMatchObject({ page: 1, pages: 2, rows: [{ id: 'route-2' }] });
  });

  it('keeps over-cap debits and fractional settlement balances exact across save, pause and partial delivery', () => {
    const store = new GameStore(new EventEmitter(), { rngSeed: 17, grade: 3, gradeReached: 3, npcCountries: [],
      resources: { wood: 12365, gold: 500, grain: 1000, people: 60 } });
    const reload = () => store.replaceState(deserialize(JSON.parse(JSON.stringify(serialize(store.getState())))));
    Object.assign(store.getSettlements().find(t => t.id === 'mining_town')!.localStockpile, { wood: 9997.5, tin: 15.5 });
    const draft: TradeRouteDraft = { ...mineralRoute, fromId: 'capital', toId: 'mining_town',
      outboundCargo: [{ resource: 'wood', amount: 10 }], returnCargo: [] };
    expect(store.createTradeRoute(draft)).toBe(true);
    expect(store.getTreasuryResources()).toMatchObject({ wood: 12335, gold: 485 });
    expect(store.switchSettlement('mining_town')).toBe(true);
    expect(store.toggleTradeRoutePause('route-1')).toBe(true);
    reload();
    store.tickDay();
    expect(store.getTradeRoutes()[0]).toMatchObject({ paused: true, daysRemaining: 4, inTransit: { wood: 10 } });
    expect(store.toggleTradeRoutePause('route-1')).toBe(true);
    for (let i = 0; i < 5; i++) store.tickDay();
    reload();
    expect(store.getResources().wood).toBe(9998.5);
    expect(store.getTradeRoutes()[0]).toMatchObject({ daysRemaining: 0, inTransit: { wood: 9 } });
    const blocked = store.previewTradeRouteRemoval('route-1')!;
    expect(blocked).toMatchObject({ fee: { wood: 10, gold: 7 }, local: { wood: 9 }, shortfall: { wood: 2355 } });
    const before = store.getState();
    expect(store.removeTradeRoute('route-1', blocked)).toBe(false);
    expect(store.getState()).toEqual(before);
    expect(store.createTradeRoute({ ...mineralRoute, toId: 'jiangnan_town',
      outboundCargo: [{ resource: 'tin', amount: 10 }] })).toBe(true);
    reload();
    expect(store.getResources().tin).toBe(5.5);
    expect(store.getTradeRoutes()[1]).toMatchObject({ inTransit: { tin: 10 } });
  });

  it('quotes the actual return warehouse, full-crate fallback and fee, rejecting a stale split without side effects', () => {
    const store = setup();
    const id = store.getTradeRoutes()[0]!.id;
    const mine = store.getSettlements().find(t => t.id === 'mining_town')!;
    const first = store.previewTradeRouteRemoval(id)!;
    mine.localStockpile.tin = 9997.5;
    const before = store.getState();
    const changed = vi.fn();
    store.on(STATE_EVENTS.TRADE_ROUTE_CHANGED, changed);
    expect(store.removeTradeRoute(id, first)).toBe(false);
    const latest = store.previewTradeRouteRemoval(id)!;
    expect(latest).toMatchObject({ sourceId: 'mining_town', local: { tin: 1, stone: 15 },
      diverted: { tin: 19 }, shortfall: {}, fee: { wood: 10, gold: 7 } });
    expect(changed).not.toHaveBeenCalled();
    expect(store.getState()).toEqual(before);
    expect(store.removeTradeRoute(id, latest)).toBe(true);
    expect(changed).toHaveBeenCalledOnce();
    expect(mine.localStockpile).toMatchObject({ tin: 9998.5, stone: 15 });
    expect(store.getTreasuryResources()).toMatchObject({ tin: 19, wood: 90, gold: 92 });
    expect(store.previewTradeRouteRemoval(id)).toBeNull();
  });

  it('does not remove a return trip using the outbound quote, even with the same route id', () => {
    const store = setup();
    const id = store.getTradeRoutes()[0]!.id;
    const first = store.previewTradeRouteRemoval(id)!;
    for (let day = 0; day < 4; day++) store.tickDay();
    expect(store.removeTradeRoute(id, first)).toBe(false);
    const current = store.previewTradeRouteRemoval(id)!;
    expect(current).toMatchObject({ phase: 'return', sourceId: 'capital', local: { grain: 30 } });
    expect(store.removeTradeRoute(id, current)).toBe(true);
  });

  it('uses the same fresh plan for preview and commit without mutating either ledger in preview', () => {
    const store = setup();
    const changed = vi.fn();
    store.on(STATE_EVENTS.TRADE_ROUTE_CHANGED, changed);
    const before = store.getState();
    const id = before.tradeRoutes[0]!.id;
    const create = store.previewTradeRoute(mineralRoute);
    expect(create).toMatchObject({ ok: true, route: { inTransit: {} } });
    const reroute = store.previewTradeRoute({ ...mineralRoute, mode: 'canal' }, id);
    expect(reroute).toMatchObject({ ok: true, route: { inTransit: { tin: 20, stone: 15 } } });
    expect(store.previewTradeRoute(mineralRoute, 'missing')).toEqual({ ok: false, reason: 'route_missing' });
    expect(store.previewTradeRoute({ ...mineralRoute, fromId: 'jiangnan_town' })).toMatchObject({ ok: false, reason: 'settlement_locked' });
    expect(changed).not.toHaveBeenCalled();
    expect(store.getState()).toEqual(before);
    expect(store.rerouteTradeRoute(id, { ...mineralRoute, mode: 'canal' })).toBe(true);
    expect(store.getTradeRoutes()[0]).toEqual(reroute.ok && reroute.route);
    expect(changed).toHaveBeenCalledOnce();
  });

  it('delivers tin and stone to the treasury, then actually returns grain to the mining warehouse', () => {
    const store = setup();
    const delivered = vi.fn();
    store.on(STATE_EVENTS.TRADE_ROUTE_DELIVERED, delivered);
    expect(store.switchSettlement('mining_town')).toBe(true);
    expect(store.getResources()).toMatchObject({ tin: 0, stone: 0 });
    for (let day = 0; day < 4; day++) store.tickDay();
    expect(store.getTreasuryResources()).toMatchObject({ tin: 20, stone: 15 });
    expect(store.getTradeRoutes()[0]).toMatchObject({ phase: 'return', inTransit: { grain: 30 } });
    for (let day = 0; day < 4; day++) store.tickDay();
    expect(store.getResources().grain).toBe(30);
    expect(delivered.mock.calls.map(([payload]) => [payload.to, payload.cargo])).toEqual([
      ['capital', { tin: 20, stone: 15 }], ['mining_town', { grain: 30 }],
    ]);
  });

  it('reserves crew and guards, releases both on pause and rolls back a failed reroute', () => {
    const store = setup();
    const id = store.getTradeRoutes()[0]!.id;
    expect(store.getEmployedLabor()).toBe(2);
    expect(store.getIdleLabor()).toBe(10);
    expect(store.hasLaborForPlacement(11)).toBe(false);
    expect(store.toggleEscort(id)).toBe(true);
    expect(store.getDeployableSoldiers()).toBe(0);
    expect(store.toggleTradeRoutePause(id)).toBe(true);
    expect(store.getDeployableSoldiers()).toBe(5);
    expect(store.getIdleLabor()).toBe(12);
    const before = store.getState();
    expect(store.rerouteTradeRoute(id, { ...mineralRoute, fromId: 'jiangnan_town' })).toBe(false);
    expect(store.getState()).toEqual(before);
    expect(store.rerouteTradeRoute(id, { ...mineralRoute, mode: 'canal' })).toBe(true);
    expect(store.getTradeRoutes()[0]).toMatchObject({ id, tripDays: 3, inTransit: { tin: 20, stone: 15 } });
    expect(store.getEmployedLabor()).toBe(3);
    expect(store.removeTradeRoute(id)).toBe(true);
    expect(store.getEmployedLabor()).toBe(0);
    expect(store.getSettlements().find(s => s.id === 'mining_town')!.localStockpile).toMatchObject({ tin: 20, stone: 15 });
  });
});
