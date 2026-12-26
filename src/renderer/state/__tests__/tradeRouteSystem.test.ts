import { describe, it, expect } from 'vitest';
import type { SettlementState, SettlementId } from '../../data/settlements';
import type { ResourceBag } from '../../data/resourceRegistry';
import { makeRosterNpcStates } from '../../data/npcCountries';
import { createTradeRoute, tickTradeRoutes, removeTradeRoute, setTradeRoutePaused, setTradeRouteEscort,
  clearTradeRouteRaid, computeTradeRouteRisk, isValidTradeRoute, type TradeRouteContext, type TradeRouteDraft,
  type TradeRoute } from '../tradeRouteSystem';
const town = (id: SettlementId, localStockpile: ResourceBag): SettlementState => ({ id, name: id,
  biome: id === 'capital' ? 'heartland' : 'mining', unlocked: true, buildings: [], localStockpile,
  productionCarry: {}, worldMap: { width: 1, height: 1, tiles: [{ terrain: 'river', buildable: false }], resourceNodes: [], seed: 1 } });
const draft: TradeRouteDraft = { name: '矿邑运锡', mode: 'caravan', fromId: 'mining_town', toId: 'capital',
  outboundCargo: [{ resource: 'tin', amount: 20 }, { resource: 'stone', amount: 15 }], returnCargo: [{ resource: 'grain', amount: 30 }] };
function context(): TradeRouteContext {
  const capital = town('capital', { wood: 200, gold: 200, grain: 100 });
  return { settlements: [capital, town('mining_town', { tin: 100, stone: 100 })], resources: capital.localStockpile,
    availableLabor: 10, availableSoldiers: 10, militaryPower: 0, worldWariness: 0, day: 1, rng: () => 1 };
}
function route(ctx = context()): TradeRoute {
  const result = createTradeRoute(draft, ctx, 'r1');
  if (!result.ok || !result.route) throw Error('create failed');
  return result.route;
}
describe('trade route pure lifecycle', () => {
  it('reserves outbound immediately and charges the documented construction cost', () => {
    const ctx = context(); const before = structuredClone(ctx.settlements);
    const result = createTradeRoute(draft, ctx, 'r1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.stockDeltas).toEqual({ mining_town: { tin: -20, stone: -15 } });
    expect(result.resourceDeltas).toEqual({ wood: -20, gold: -15 });
    expect(result.route?.inTransit).toEqual({ tin: 20, stone: 15 });
    expect(ctx.settlements).toEqual(before);
  });
  it('requires unlocked endpoints, valid cargo, capacity and available labor', () => {
    const ctx = context();
    expect(createTradeRoute({ ...draft, toId: draft.fromId }, ctx, 'r').ok).toBe(false);
    expect(createTradeRoute({ ...draft, outboundCargo: [{ resource: 'tin', amount: 41 }] }, ctx, 'r').ok).toBe(false);
    expect(createTradeRoute({ ...draft, outboundCargo: [{ resource: 'tin', amount: NaN }] }, ctx, 'r').ok).toBe(false);
    expect(createTradeRoute(draft, { ...ctx, availableLabor: 1 }, 'r').ok).toBe(false);
    ctx.settlements[1]!.unlocked = false;
    expect(createTradeRoute(draft, ctx, 'r').ok).toBe(false);
  });
  it('counts capital construction and cargo cumulatively', () => {
    const ctx = context();
    ctx.resources = { wood: 30, gold: 100 };
    ctx.settlements[0]!.localStockpile = ctx.resources;
    const result = createTradeRoute({ ...draft, fromId: 'capital', toId: 'mining_town', outboundCargo: [{ resource: 'wood', amount: 20 }] }, ctx, 'r');
    expect(result.ok && result.route?.inTransit).toEqual({ wood: 10 });
  });
  it('allows a canal with a high wood reserve and charges fixed construction cost', () => {
    const ctx = context(); ctx.settlements[0]!.worldMap.tiles[0]!.terrain = 'plain';
    const result = createTradeRoute({ ...draft, mode: 'canal' }, ctx, 'r');
    expect(result.ok && result.resourceDeltas).toEqual({ wood: -35, gold: -25 });
  });
  it('delivers after exact trip duration and starts the return phase', () => {
    const ctx = context(); let current = route(ctx);
    for (let i = 0; i < 3; i++) { const tick = tickTradeRoutes([current], ctx); expect(tick.deliveries).toEqual([]); current = tick.routes[0]!; }
    const tick = tickTradeRoutes([current], ctx);
    expect(tick.stockDeltas.capital).toEqual({ tin: 20, stone: 15, grain: -30 });
    expect(tick.routes[0]!).toMatchObject({ phase: 'return', daysRemaining: 4, inTransit: { grain: 30 } });
    const returning = tickTradeRoutes(tick.routes, ctx);
    expect(returning.stockDeltas.capital).toBeUndefined();
    expect(returning.routes[0]!.inTransit).toEqual({ grain: 30 });
  });
  it('holds overflow in escrow and retries without another raid roll', () => {
    const ctx = context(); ctx.worldWariness = 60; ctx.settlements[0]!.localStockpile.tin = 9995;
    const r = { ...route(), daysRemaining: 1 }; let rolls = 0;
    ctx.rng = () => { rolls++; return 1; };
    const tick = tickTradeRoutes([r], ctx);
    expect(tick.routes[0]!.inTransit).toEqual({ tin: 16 });
    expect(tick.stockDeltas.capital).toEqual({ tin: 4, stone: 15 });
    ctx.settlements[0]!.localStockpile.tin = 9900;
    const retry = tickTradeRoutes(tick.routes, ctx);
    expect(retry.stockDeltas.capital).toEqual({ tin: 16, grain: -30 });
    expect(rolls).toBe(1);
  });
  it('cumulatively allocates capacity and upkeep across multiple routes', () => {
    const ctx = context(); ctx.settlements[0]!.localStockpile.tin = 9990;
    const r = { ...route(), daysRemaining: 1 };
    const tick = tickTradeRoutes([r, { ...r, id: 'r2' }], ctx);
    expect(tick.stockDeltas.capital?.tin).toBe(9);
    expect(tick.routes[0]!.inTransit.tin).toBe(11);
    expect(tick.routes[1]!.inTransit.tin).toBe(20);
    expect(tick.resourceDeltas).toEqual({});
  });
  it('unloads only whole units into a fractional legacy stockpile and preserves a reloadable route', () => {
    const ctx = context();
    ctx.settlements[0]!.localStockpile.tin = 9995.5;
    const tick = tickTradeRoutes([{ ...route(), daysRemaining: 1 }], ctx);
    expect(tick.stockDeltas.capital?.tin).toBe(3);
    expect(tick.routes[0]!.inTransit).toEqual({ tin: 17 });
    expect(isValidTradeRoute(tick.routes[0])).toBe(true);
  });
  it('pauses without upkeep, cargo movement or RNG consumption', () => {
    const ctx = context(); ctx.rng = () => { throw Error('unexpected RNG'); };
    const r = setTradeRoutePaused(route(), true);
    expect(tickTradeRoutes([r], ctx)).toMatchObject({ routes: [r], stockDeltas: {}, resourceDeltas: {} });
  });
  it('raids freeze cargo and expire or can be cleared by military', () => {
    const ctx = context(); ctx.worldWariness = 60; ctx.rng = () => 0;
    const tick = tickTradeRoutes([{ ...route(), daysRemaining: 1 }], ctx);
    expect(tick.raids).toEqual([{ routeId: 'r1', cargo: { tin: 10, stone: 8 } }]); expect(tick.routes[0]!.raidedUntilDay).toBe(4);
    expect(tick.routes[0]!.inTransit).toEqual({ tin: 10, stone: 7 });
    expect(tickTradeRoutes(tick.routes, ctx).resourceDeltas).toEqual({});
    expect(clearTradeRouteRaid(tick.routes[0]!, ctx).ok).toBe(false);
    expect(clearTradeRouteRaid(tick.routes[0]!, { ...ctx, militaryPower: 20 })).toMatchObject({ ok: true, resourceDeltas: { grain: -5 }, route: { raidedUntilDay: null } });
    expect(tickTradeRoutes(tick.routes, { ...ctx, day: 4 }).deliveries).toHaveLength(1);
  });
  it('uses wariness, harassment, army and escort for deterministic bounded risk', () => {
    const ctx = context(); ctx.worldWariness = 60; const r = route();
    expect(computeTradeRouteRisk(r, { ...ctx, worldWariness: 80, harassed: true })).toBeGreaterThan(computeTradeRouteRisk(r, ctx));
    expect(computeTradeRouteRisk({ ...r, escorted: true }, ctx)).toBeLessThan(computeTradeRouteRisk(r, ctx));
    expect(computeTradeRouteRisk(r, { ...ctx, militaryPower: 10000 })).toBe(0);
    expect(setTradeRouteEscort(r, true, { ...ctx, availableSoldiers: 0 }).ok).toBe(false);
  });
  it('checks the exact diplomatic boundaries and discounts only working towers', () => {
    const ctx = context();
    const r = route(ctx);
    const npc = makeRosterNpcStates(['npc_qi'])[0]!;
    npc.stance = -29;
    ctx.npcs = [npc];
    ctx.worldWariness = 59;
    expect(computeTradeRouteRisk(r, ctx)).toBe(0);
    expect(computeTradeRouteRisk(r, { ...ctx, harassed: true })).toBeGreaterThan(0);
    npc.warStatus = 'war';
    expect(computeTradeRouteRisk(r, ctx)).toBeGreaterThan(0);
    npc.warStatus = 'peace';
    npc.stance = -30;
    const normal = computeTradeRouteRisk(r, ctx);
    expect(normal).toBeGreaterThan(0);
    const towers = ctx.settlements[0]!.buildings;
    towers.push({ defId: 'bld_watchtower', status: 'constructing', tier: 1, position: { x: 0, y: 0 },
      constructionProgress: 30, modifiers: [] });
    expect(computeTradeRouteRisk(r, ctx)).toBe(normal);
    towers[0]!.status = 'working';
    for (const defId of ['bld_watchtower', 'bld_beacon_tower']) {
      towers[0]!.defId = defId;
      expect(computeTradeRouteRisk(r, ctx)).toBeCloseTo(normal * 0.45);
    }
  });
  it('refunds half build materials and all escrow, refuses overflow', () => {
    const ctx = context(); const r = route();
    expect(removeTradeRoute(r, ctx)).toMatchObject({ ok: true, resourceDeltas: { wood: 10, gold: 7 }, stockDeltas: { mining_town: { tin: 20, stone: 15 } } });
    ctx.settlements[1]!.localStockpile.tin = 9999;
    expect(removeTradeRoute(r, ctx)).toMatchObject({ ok: true, resourceDeltas: { tin: 20 } });
    ctx.settlements[0]!.localStockpile.tin = 9999;
    expect(removeTradeRoute(r, ctx).ok).toBe(false);
  });
  it('validates escrow against its phase cargo and rejects nonfinite saved data', () => {
    const r = route(); expect(isValidTradeRoute(r)).toBe(true);
    expect(isValidTradeRoute({ ...r, inTransit: { tin: 21 } })).toBe(false);
    expect(isValidTradeRoute({ ...r, phase: 'return' })).toBe(false);
    expect(isValidTradeRoute({ ...r, daysRemaining: NaN })).toBe(false);
  });
  it('quiet travel consumes no RNG or ordinary upkeep, even with no treasury', () => {
    const ctx = context(); ctx.settlements[0]!.localStockpile.gold = 0;
    ctx.rng = () => { throw Error('quiet travel must not roll'); };
    const tick = tickTradeRoutes([{ ...route(), daysRemaining: 1 }], ctx);
    expect(tick.deliveries).toHaveLength(1);
    expect(tick.resourceDeltas).toEqual({});
  });
  it('drops unavailable escorts and preserves shared soldier and upkeep budgets', () => {
    const ctx = context(); ctx.availableSoldiers = 5;
    const r = { ...route(), escorted: true };
    const tick = tickTradeRoutes([r, { ...r, id: 'r2' }], ctx);
    expect(tick.routes.map(item => item.escorted)).toEqual([true, false]);
    expect(tick.resourceDeltas).toEqual({ grain: -2, gold: -1 });
    ctx.settlements[0]!.localStockpile.grain = 0;
    const shortage = tickTradeRoutes([r], ctx);
    expect(shortage.routes[0]!.escorted).toBe(false);
    expect(shortage.routes[0]!.daysRemaining).toBe(3);
    expect(setTradeRoutePaused(r, true).escorted).toBe(false);
  });
  it('loads partial source stocks and permits an empty leg', () => {
    const ctx = context(); ctx.settlements[1]!.localStockpile = { tin: 3 };
    const result = createTradeRoute(draft, ctx, 'partial');
    expect(result.ok && result.route?.inTransit).toEqual({ tin: 3 });
    ctx.settlements[1]!.localStockpile = {};
    const empty = createTradeRoute(draft, ctx, 'empty');
    expect(empty.ok && empty.route?.inTransit).toEqual({});
  });

  it('reserves and pays raided escorts before assigning soldiers to later routes', () => {
    const ctx = context(); ctx.availableSoldiers = 5;
    const recovering = { ...route(), id: 'recovering', escorted: true, raidedUntilDay: 10, daysRemaining: 0 };
    const moving = { ...route(), id: 'moving', escorted: true };
    const tick = tickTradeRoutes([recovering, moving], ctx);
    expect(tick.routes.map(item => item.escorted)).toEqual([true, false]);
    expect(tick.routes[0]!.daysRemaining).toBe(0);
    expect(tick.routes[1]!.daysRemaining).toBe(3);
    expect(tick.resourceDeltas).toEqual({ grain: -2, gold: -1 });
  });

});
