import { describe, expect, it } from 'vitest';
import { EventEmitter } from 'eventemitter3';
import { GameStore, type GameState } from '../gameStore';
import { deserialize, serialize, SaveLoadError } from '../saveLoad';
import type { TradeRoute } from '../tradeRouteSystem';

function readyStore() {
  const store = new GameStore(new EventEmitter());
  const state: GameState = structuredClone(store.getState());
  state.grade = state.gradeReached = 3;
  state.playerMilitaryPower = 500;
  state.worldWariness = 0;
  state.npcCountries = [];
  const mining = structuredClone(state.settlements[0]!);
  mining.id = 'mining_town';
  mining.name = '矿邑';
  mining.biome = 'mining';
  mining.localStockpile = { wood: 20 };
  mining.populationCarry = 0;
  state.settlements.push(mining);
  state.resources.people = 30;
  state.populationClasses = { farmer: 30, worker: 0, scholar: 0, soldier: 0 };
  state.resources.grain = 200;
  state.resources.tin = 50;
  state.resources.gold = 200;
  state.resources.wood = 200;
  store.replaceState(state);
  return store;
}

function route(): TradeRoute {
  return { id: 'route-1', name: '锡材互运', mode: 'caravan', fromId: 'capital', toId: 'mining_town',
    outboundCargo: [{ resource: 'tin', amount: 10 }], returnCargo: [{ resource: 'wood', amount: 5 }], tripDays: 4, phase: 'outbound',
    daysRemaining: 1, inTransit: { tin: 8 }, paused: false, escorted: true, raidedUntilDay: 7 };
}

function validBlob() {
  const saved = serialize(readyStore().getState());
  saved.state.tradeRoutes = [route()];
  return saved;
}

describe('M4-B v13 trade route saves', () => {
  it.each(Array.from({ length: 12 }, (_, i) => i + 1))('migrates v%i through v13 with no phantom route or cargo', version => {
    const blob = serialize(readyStore().getState());
    blob.schemaVersion = version;
    delete blob.state.tradeRoutes;
    const loaded = deserialize(JSON.parse(JSON.stringify(blob)));
    expect(loaded.tradeRoutes).toEqual([]);
    expect(loaded.resources.tin).toBe(50);
    expect(serialize(loaded).schemaVersion).toBe(13);
  });

  it('rejects v14 before reading state', () => {
    expect(() => deserialize({ schemaVersion: 14, state: {} })).toThrow(/future schema version 14 \(current: 13\)/);
  });

  it('round trips escrow, phase, escort, countdown and raid cooldown without shared bags', () => {
    const blob = validBlob();
    const loaded = deserialize(blob);
    expect(loaded.tradeRoutes).toEqual([route()]);
    loaded.tradeRoutes[0]!.inTransit.tin = 1;
    loaded.tradeRoutes[0]!.outboundCargo[0]!.amount = 2;
    expect(blob.state.tradeRoutes![0]!.inTransit.tin).toBe(8);
    expect(blob.state.tradeRoutes![0]!.outboundCargo[0]!.amount).toBe(10);
  });

  it('preserves a paused return shipment waiting at a full destination', () => {
    const blob = validBlob();
    const returning = blob.state.tradeRoutes![0]!;
    Object.assign(returning, { phase: 'return', daysRemaining: 0, inTransit: { wood: 3 },
      paused: true, escorted: false, raidedUntilDay: null });
    const loaded = deserialize(JSON.parse(JSON.stringify(blob)));
    expect(loaded.tradeRoutes).toEqual([returning]);
    expect(serialize(loaded).state.tradeRoutes).toEqual([returning]);
  });

  it('restores a real shipment and delivers escrow once on the remaining arrival day', () => {
    const store = readyStore();
    expect(store.createTradeRoute({ name: '锡材互运', mode: 'caravan', fromId: 'capital', toId: 'mining_town',
      outboundCargo: [{ resource: 'tin', amount: 10 }], returnCargo: [{ resource: 'wood', amount: 5 }] })).toBe(true);
    expect(store.getResources().tin).toBe(40);
    store.tickDay();
    const departed = store.getState();
    expect(departed.tradeRoutes[0]!.inTransit.tin).toBe(10);
    const saved = serialize(departed);
    const restored = new GameStore(new EventEmitter(), deserialize(JSON.parse(JSON.stringify(saved))));
    expect(restored.getResources().tin).toBe(40);
    const before = restored.getState().settlements.find(s => s.id === 'mining_town')!.localStockpile.tin ?? 0;
    const days = restored.getState().tradeRoutes[0]!.daysRemaining;
    for (let i = 0; i < days; i++) restored.tickDay();
    const destination = restored.getState().settlements.find(s => s.id === 'mining_town')!;
    expect(destination.localStockpile.tin).toBe(before + 10);
    expect(restored.getResources().tin).toBe(40);
    expect(restored.getState().tradeRoutes[0]!.phase).toBe('return');
    restored.tickDay();
    expect(restored.getState().settlements.find(s => s.id === 'mining_town')!.localStockpile.tin).toBe(before + 10);
  });

  it.each([
    ['missing routes', (b: any) => { delete b.state.tradeRoutes; }],
    ['non-array routes', (b: any) => { b.state.tradeRoutes = {}; }],
    ['duplicate ids', (b: any) => { b.state.tradeRoutes.push(route()); }],
    ['empty id', (b: any) => { b.state.tradeRoutes[0].id = ' '; }],
    ['empty name', (b: any) => { b.state.tradeRoutes[0].name = ''; }],
    ['missing escrow', (b: any) => { delete b.state.tradeRoutes[0].inTransit; }],
    ['missing escort', (b: any) => { delete b.state.tradeRoutes[0].escorted; }],
    ['missing raid day', (b: any) => { delete b.state.tradeRoutes[0].raidedUntilDay; }],
    ['empty cargo both ways', (b: any) => { b.state.tradeRoutes[0].outboundCargo = []; b.state.tradeRoutes[0].returnCargo = []; }],
    ['duplicate cargo resource', (b: any) => { b.state.tradeRoutes[0].outboundCargo.push({ resource: 'tin', amount: 1 }); }],
    ['return cargo capacity', (b: any) => { b.state.tradeRoutes[0].returnCargo[0].amount = 41; }],
    ['aggregate cargo capacity', (b: any) => { b.state.tradeRoutes[0].outboundCargo = [{ resource: 'tin', amount: 25 }, { resource: 'wood', amount: 20 }]; }],
    ['unknown mode', (b: any) => { b.state.tradeRoutes[0].mode = 'teleport'; }],
    ['unknown endpoint', (b: any) => { b.state.tradeRoutes[0].toId = 'missing'; }],
    ['locked endpoint', (b: any) => { b.state.settlements[1].unlocked = false; }],
    ['same endpoint', (b: any) => { b.state.tradeRoutes[0].toId = 'capital'; }],
    ['cargo capacity', (b: any) => { b.state.tradeRoutes[0].outboundCargo[0].amount = 41; }],
    ['unknown cargo', (b: any) => { b.state.tradeRoutes[0].outboundCargo[0].resource = 'magic'; }],
    ['people cargo', (b: any) => { b.state.tradeRoutes[0].outboundCargo[0].resource = 'people'; }],
    ['fraction cargo', (b: any) => { b.state.tradeRoutes[0].inTransit.tin = 0.5; }],
    ['negative cargo', (b: any) => { b.state.tradeRoutes[0].inTransit.tin = -1; }],
    ['nonfinite cargo', (b: any) => { b.state.tradeRoutes[0].inTransit.tin = Infinity; }],
    ['excess escrow', (b: any) => { b.state.tradeRoutes[0].inTransit.tin = 11; }],
    ['wrong escrow leg', (b: any) => { b.state.tradeRoutes[0].phase = 'return'; }],
    ['countdown too large', (b: any) => { b.state.tradeRoutes[0].daysRemaining = 5; }],
    ['fraction countdown', (b: any) => { b.state.tradeRoutes[0].daysRemaining = 1.5; }],
    ['negative countdown', (b: any) => { b.state.tradeRoutes[0].daysRemaining = -1; }],
    ['invalid phase', (b: any) => { b.state.tradeRoutes[0].phase = 'idle'; }],
    ['trip mismatch', (b: any) => { b.state.tradeRoutes[0].tripDays = 3; }],
    ['invalid escort', (b: any) => { b.state.tradeRoutes[0].escorted = 1; }],
    ['invalid paused', (b: any) => { b.state.tradeRoutes[0].paused = 'false'; }],
    ['invalid raid day', (b: any) => { b.state.tradeRoutes[0].raidedUntilDay = -1; }],
    ['fraction raid day', (b: any) => { b.state.tradeRoutes[0].raidedUntilDay = 1.5; }],
  ])('rejects %s through SaveLoadError', (_name, corrupt) => {
    const blob = validBlob();
    corrupt(blob);
    expect(() => deserialize(blob)).toThrow(SaveLoadError);
    expect(() => deserialize(blob)).toThrow(/tradeRoutes/);
  });
});
