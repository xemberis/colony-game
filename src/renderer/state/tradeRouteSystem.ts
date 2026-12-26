import type { ResourceBag, ResourceId } from '../data/resourceRegistry';
import { isValidResourceId } from '../data/resourceRegistry';
import type { SettlementId, SettlementState } from '../data/settlements';
import type { NpcCountryState } from '../data/schema';
import { resourceCapFor } from './domains/resourceDomain';

export type TradeTransportMode = 'canal' | 'caravan';
export interface TradeCargo { resource: ResourceId; amount: number }
const cargoBag = (cargo: readonly TradeCargo[]): ResourceBag => Object.fromEntries(cargo.map(item => [item.resource, item.amount]));
export interface TradeRouteDraft {
  name: string;
  mode: TradeTransportMode;
  fromId: SettlementId;
  toId: SettlementId;
  outboundCargo: TradeCargo[];
  returnCargo: TradeCargo[];
}
export interface TradeRoute extends TradeRouteDraft {
  id: string;
  tripDays: number;
  phase: 'outbound' | 'return';
  daysRemaining: number;
  inTransit: ResourceBag;
  paused: boolean;
  escorted: boolean;
  raidedUntilDay: number | null;
}
export const TRADE_TRANSPORT_CONFIG = {
  canal: { capacity: 80, tripDays: 3, labor: 3, cost: { wood: 35, gold: 25 } },
  caravan: { capacity: 40, tripDays: 4, labor: 2, cost: { wood: 20, gold: 15 } },
} as const;
export const TRADE_ESCORT_SOLDIERS = 5;
export interface TradeRouteContext {
  settlements: readonly SettlementState[];
  resources: Readonly<ResourceBag>;
  availableLabor: number;
  availableSoldiers: number;
  militaryPower: number;
  worldWariness: number;
  npcs?: readonly NpcCountryState[];
  day: number;
  harassed?: boolean;
  rng?: () => number;
}
export type TradeStockDeltas = Partial<Record<SettlementId, ResourceBag>>;
export type TradeRouteFilter = 'all' | 'paused' | 'unloading' | 'shortage';

/** Capture actionable queues without treating a deliberately empty leg as a
 * stock shortage. The simulation retries loading once, then travels empty. */
export function routeQueue(route: TradeRoute): Exclude<TradeRouteFilter, 'all'> | null {
  if (route.paused) return 'paused';
  if (route.daysRemaining === 0 && Object.keys(route.inTransit).length) return 'unloading';
  const order = route.phase === 'outbound' ? route.outboundCargo : route.returnCargo;
  if (route.daysRemaining === route.tripDays && order.length && !Object.keys(route.inTransit).length) return 'shortage';
  return null;
}

export function tradeRoutePage(routes: readonly TradeRoute[], filter: TradeRouteFilter, index: number, pageSize: number) {
  const counts = { all: routes.length, paused: 0, unloading: 0, shortage: 0 };
  const filtered: TradeRoute[] = [];
  for (const route of routes) {
    const queue = routeQueue(route);
    if (queue) counts[queue]++;
    if (queue === filter) filtered.push(route);
  }
  const selected = filter === 'all' ? routes : filtered;
  const size = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : 1;
  const pages = Math.max(1, Math.ceil(selected.length / size));
  const page = Math.min(pages - 1, Math.max(0, Number.isSafeInteger(index) ? index : 0));
  // Clone only the visible page. No mutable save data leaves the store.
  return { counts, page, pages, rows: structuredClone(selected.slice(page * size, (page + 1) * size)) };
}

export function unloadShortfall(route: TradeRoute, settlements: readonly Readonly<SettlementState>[]): ResourceBag {
  const destination = settlements.find(t => t.id === (route.phase === 'outbound' ? route.toId : route.fromId));
  const shortfall: ResourceBag = {};
  if (!destination) return shortfall;
  for (const [key, amount] of entries(route.inTransit)) {
    const excess = (destination.localStockpile[key] ?? 0) + amount - resourceCapFor(key, destination.buildings);
    if (excess > 0) shortfall[key] = Math.ceil(excess);
  }
  return shortfall;
}

/** A draft suggestion only. Use available whole crates in one town and stop
 * at the capital's current grain capacity. Consecutive runs still use the
 * normal loading and unloading rules, including warehouse contention. */
export function capitalGrainSupply(towns: readonly SettlementState[], routes: readonly TradeRoute[]) {
  const capital = towns.find(t => t.id === 'capital' && t.unlocked);
  if (!capital) return null;
  const space = Math.floor(resourceCapFor('grain', capital.buildings) - (capital.localStockpile.grain ?? 0));
  if (space < 1) return null;
  let source: SettlementState | undefined;
  let available = 0;
  for (const town of towns) {
    if (!town.unlocked || town.id === 'capital') continue;
    const stock = Math.floor(town.localStockpile.grain ?? 0);
    if (stock > available) { source = town; available = stock; }
  }
  if (!source) return null;
  let existing = 0, paused = 0, incoming = 0;
  for (const route of routes) {
    const inbound = route.toId === 'capital' ? 'outbound' : route.fromId === 'capital' ? 'return' : null;
    if (!inbound) continue;
    const cargo = inbound === 'outbound' ? route.outboundCargo : route.returnCargo;
    if (!cargo.some(item => item.resource === 'grain')) continue;
    existing++;
    if (route.paused) paused++;
    else if (route.phase === inbound) incoming += route.inTransit.grain ?? 0;
  }
  return { id: source.id, name: source.name, available, existing, paused, incoming,
    amount: Math.min(available, space, TRADE_TRANSPORT_CONFIG.caravan.capacity) };
}

export type TradeRouteActionResult = { ok: false; reason: string } | {
  ok: true; route?: TradeRoute; stockDeltas: TradeStockDeltas; resourceDeltas: ResourceBag;
};
const townIds = ['capital', 'mining_town', 'jiangnan_town'];
const entries = (bag: Readonly<ResourceBag>) => Object.entries(bag) as [ResourceId, number][];
const total = (bag: ResourceBag) => entries(bag).reduce((sum, [, n]) => sum + n, 0);
function isValidCargoBag(value: unknown, capacity: number, allowEmpty = true): value is ResourceBag {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const pairs = Object.entries(value);
  return (allowEmpty || pairs.length > 0) && pairs.every(([id, n]) => isValidResourceId(id)
    && id !== 'people' && id !== 'influence' && typeof n === 'number' && Number.isSafeInteger(n) && n > 0)
    && pairs.reduce((sum, [, n]) => sum + (n as number), 0) <= capacity;
}
export function isValidTradeCargo(value: unknown, capacity: number, allowEmpty = true): value is TradeCargo[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) return false;
  if (!value.every(item => item && typeof item === 'object' && isValidResourceId(item.resource)
    && item.resource !== 'people' && item.resource !== 'influence' && Number.isSafeInteger(item.amount) && item.amount > 0)) return false;
  return new Set(value.map(item => item.resource)).size === value.length
    && value.reduce((sum, item) => sum + item.amount, 0) <= capacity;
}
export function isValidTradeRouteDraft(value: unknown): value is TradeRouteDraft {
  if (!value || typeof value !== 'object') return false;
  const r = value as TradeRouteDraft;
  return typeof r.name === 'string' && r.name.trim().length > 0 && r.name.length <= 40
    && (r.mode === 'canal' || r.mode === 'caravan') && townIds.includes(r.fromId)
    && townIds.includes(r.toId) && r.fromId !== r.toId
    && isValidTradeCargo(r.outboundCargo, TRADE_TRANSPORT_CONFIG[r.mode].capacity)
    && isValidTradeCargo(r.returnCargo, TRADE_TRANSPORT_CONFIG[r.mode].capacity)
    && total(cargoBag(r.outboundCargo)) + total(cargoBag(r.returnCargo)) > 0;
}
export function isValidTradeRoute(value: unknown): value is TradeRoute {
  if (!isValidTradeRouteDraft(value)) return false;
  const r = value as TradeRoute;
  return typeof r.id === 'string' && r.id.trim().length > 0
    && r.tripDays === TRADE_TRANSPORT_CONFIG[r.mode].tripDays
    && (r.phase === 'outbound' || r.phase === 'return')
    && Number.isInteger(r.daysRemaining) && r.daysRemaining >= 0 && r.daysRemaining <= r.tripDays
    && isValidCargoBag(r.inTransit, TRADE_TRANSPORT_CONFIG[r.mode].capacity)
    && entries(r.inTransit).every(([key, n]) => n <= (cargoBag(r.phase === 'outbound' ? r.outboundCargo : r.returnCargo)[key] ?? 0))
    && typeof r.paused === 'boolean' && typeof r.escorted === 'boolean'
    && (r.raidedUntilDay === null || (Number.isSafeInteger(r.raidedUntilDay) && r.raidedUntilDay >= 0));
}
function endpoints(draft: TradeRouteDraft, ctx: TradeRouteContext) {
  const from = ctx.settlements.find(s => s.id === draft.fromId && s.unlocked);
  const to = ctx.settlements.find(s => s.id === draft.toId && s.unlocked);
  return from && to ? { from, to } : null;
}
function hasStock(stock: Readonly<ResourceBag>, cargo: ResourceBag) {
  return entries(cargo).every(([id, n]) => (stock[id] ?? 0) >= n);
}
function addDelta(deltas: TradeStockDeltas, id: SettlementId, cargo: ResourceBag, sign = 1) {
  const bag = deltas[id] ??= {};
  for (const [resource, n] of entries(cargo)) bag[resource] = (bag[resource] ?? 0) + n * sign;
}
function partialCargo(stock: Readonly<ResourceBag>, requested: ResourceBag): ResourceBag {
  const loaded: ResourceBag = {};
  for (const [key, n] of entries(requested)) {
    const amount = Math.min(n, Math.max(0, Math.floor(stock[key] ?? 0)));
    if (amount > 0) loaded[key] = amount;
  }
  return loaded;
}
export function createTradeRoute(draft: TradeRouteDraft, ctx: TradeRouteContext, id: string): TradeRouteActionResult {
  if (!isValidTradeRouteDraft(draft) || !id.trim()) return { ok: false, reason: 'invalid_route' };
  const ends = endpoints(draft, ctx);
  if (!ends) return { ok: false, reason: 'settlement_locked' };
  const config = TRADE_TRANSPORT_CONFIG[draft.mode];
  const river = [ends.from, ends.to].some(t => t.id === 'jiangnan_town');
  const cost: ResourceBag = { ...config.cost };
  if (draft.mode === 'canal' && !river && (ctx.resources.wood ?? 0) < 70) return { ok: false, reason: 'canal_requires_water_or_wood' };
  if (!Number.isFinite(ctx.availableLabor) || ctx.availableLabor < config.labor) return { ok: false, reason: 'insufficient_labor' };
  if (!hasStock(ctx.resources, cost)) return { ok: false, reason: 'insufficient_resources' };
  const source = { ...ends.from.localStockpile };
  if (ends.from.id === 'capital') for (const [key, n] of entries(cost)) source[key] = (source[key] ?? 0) - n;
  const initialCargo = partialCargo(source, cargoBag(draft.outboundCargo));
  const stockDeltas: TradeStockDeltas = {};
  addDelta(stockDeltas, draft.fromId, initialCargo, -1);
  return { ok: true, route: { ...draft, outboundCargo: draft.outboundCargo.map(c => ({ ...c })), returnCargo: draft.returnCargo.map(c => ({ ...c })),
    id, tripDays: config.tripDays, phase: 'outbound', daysRemaining: config.tripDays,
    inTransit: initialCargo, paused: false, escorted: false, raidedUntilDay: null }, stockDeltas,
    resourceDeltas: Object.fromEntries(entries(cost).map(([key, n]) => [key, -n])) };
}
export function setTradeRoutePaused(route: TradeRoute, paused: boolean): TradeRoute { return { ...route, paused, escorted: paused ? false : route.escorted }; }
export function setTradeRouteEscort(route: TradeRoute, escorted: boolean, ctx: TradeRouteContext): TradeRouteActionResult {
  if (escorted && route.paused) return { ok: false, reason: 'route_paused' };
  if (escorted && route.raidedUntilDay !== null) return clearTradeRouteRaid(route, ctx);
  if (escorted && !route.escorted && ctx.availableSoldiers < TRADE_ESCORT_SOLDIERS) return { ok: false, reason: 'insufficient_soldiers' };
  return { ok: true, route: { ...route, escorted }, stockDeltas: {}, resourceDeltas: {} };
}
export function clearTradeRouteRaid(route: TradeRoute, ctx: TradeRouteContext): TradeRouteActionResult {
  if (route.paused) return { ok: false, reason: 'route_paused' };
  if (route.raidedUntilDay === null) return { ok: false, reason: 'not_raided' };
  if ((!route.escorted && ctx.availableSoldiers < TRADE_ESCORT_SOLDIERS) || ctx.militaryPower < 10) return { ok: false, reason: 'insufficient_military' };
  if ((ctx.resources.grain ?? 0) < 5) return { ok: false, reason: 'insufficient_resources' };
  return { ok: true, route: { ...route, raidedUntilDay: null, escorted: true }, stockDeltas: {}, resourceDeltas: { grain: -5 } };
}
export interface TradeRouteRemovalPreview {
  id: string;
  name: string;
  phase: TradeRoute['phase'];
  fromId: SettlementId;
  toId: SettlementId;
  sourceId: SettlementId;
  local: ResourceBag;
  diverted: ResourceBag;
  fee: ResourceBag;
  shortfall: ResourceBag;
}

/** The departure town gets first choice. Reserve the capital's share of the
 * construction refund too, even when a shipment contains the same material. */
export function previewTradeRouteRemoval(
  route: TradeRoute, ctx: Pick<TradeRouteContext, 'settlements' | 'resources'>,
): TradeRouteRemovalPreview | null {
  const sourceId = route.phase === 'outbound' ? route.fromId : route.toId;
  const source = ctx.settlements.find(s => s.id === sourceId);
  const capital = ctx.settlements.find(s => s.id === 'capital');
  if (!source || !capital) return null;
  const local: ResourceBag = {};
  const diverted: ResourceBag = {};
  const shortfall: ResourceBag = {};
  const cost = TRADE_TRANSPORT_CONFIG[route.mode].cost;
  const fee: ResourceBag = { wood: Math.floor(cost.wood / 2), gold: Math.floor(cost.gold / 2) };
  for (const [key, n] of entries(route.inTransit)) {
    const room = resourceCapFor(key, source.buildings) - (source.localStockpile[key] ?? 0);
    const localAmount = sourceId === 'capital' ? n : Math.min(n, Math.max(0, Math.floor(room)));
    if (localAmount > 0) local[key] = localAmount;
    if (localAmount < n) diverted[key] = n - localAmount;
  }
  const toCapital = sourceId === 'capital' ? local : diverted;
  for (const [key] of entries({ ...fee, ...toCapital })) {
    const target = (ctx.resources[key] ?? 0) + (fee[key] ?? 0) + (toCapital[key] ?? 0);
    const excess = target - resourceCapFor(key, capital.buildings);
    if (excess > 0) shortfall[key] = Math.ceil(excess);
  }
  const { id, name, phase, fromId, toId } = route;
  return { id, name, phase, fromId, toId, sourceId, local, diverted, fee, shortfall };
}

export function removeTradeRoute(
  route: TradeRoute, ctx: TradeRouteContext, expected?: TradeRouteRemovalPreview,
): TradeRouteActionResult {
  const plan = previewTradeRouteRemoval(route, ctx);
  if (!plan) return { ok: false, reason: 'settlement_locked' };
  if (expected && JSON.stringify(expected) !== JSON.stringify(plan)) return { ok: false, reason: 'refund_changed' };
  if (Object.keys(plan.shortfall).length) return { ok: false, reason: 'refund_capacity' };
  const stockDeltas: TradeStockDeltas = {};
  if (Object.keys(plan.local).length) addDelta(stockDeltas, plan.sourceId, plan.local);
  const resourceDeltas = { ...plan.fee };
  for (const [key, n] of entries(plan.diverted)) resourceDeltas[key] = (resourceDeltas[key] ?? 0) + n;
  return { ok: true, stockDeltas, resourceDeltas };
}
/** Risk is evaluated once at each loaded leg's arrival, using the supplied simulation RNG. */
export function computeTradeRouteRisk(route: TradeRoute, ctx: TradeRouteContext): number {
  if (ctx.worldWariness < 60 && !ctx.harassed && !(ctx.npcs ?? []).some(n => n.stance <= -30 || n.warStatus === 'war')) return 0;
  let risk = route.mode === 'canal' ? 0.05 : 0.10;
  risk += Math.max(0, ctx.worldWariness) / 500;
  for (const npc of ctx.npcs ?? []) {
    if (npc.stance < -20) risk += Math.min(0.06, (-npc.stance - 20) / 1000);
    if (npc.warStatus === 'war') risk += 0.1;
  }
  if (ctx.harassed) risk += 0.15;
  const towers = ctx.settlements.filter(s => s.unlocked)
    .reduce((sum, s) => sum + s.buildings.filter(b => b.status === 'working' && (b.defId === 'bld_watchtower' || b.defId === 'bld_beacon_tower')).length, 0);
  risk *= Math.pow(0.45, towers);
  risk -= Math.max(0, ctx.militaryPower) / 2000;
  if (route.escorted) risk -= 0.15;
  return Math.max(0, Math.min(0.85, risk));
}
export interface TradeRouteTickResult {
  routes: TradeRoute[];
  stockDeltas: TradeStockDeltas;
  resourceDeltas: ResourceBag;
  deliveries: { routeId: string; settlementId: SettlementId; cargo: ResourceBag }[];
  raids: { routeId: string; cargo: ResourceBag }[];
}
export function tickTradeRoutes(routes: readonly TradeRoute[], ctx: TradeRouteContext): TradeRouteTickResult {
  const result: TradeRouteTickResult = { routes: [], stockDeltas: {}, resourceDeltas: {}, deliveries: [], raids: [] };
  const stock = new Map(ctx.settlements.map(t => [t.id, { ...t.localStockpile }]));
  const funds: ResourceBag = { ...ctx.resources };
  const move = (townId: SettlementId, cargo: ResourceBag, sign: number) => {
    addDelta(result.stockDeltas, townId, cargo, sign);
    for (const [key, n] of entries(cargo)) {
      const bag = stock.get(townId)!;
      bag[key] = (bag[key] ?? 0) + sign * n;
      if (townId === 'capital') funds[key] = (funds[key] ?? 0) + sign * n;
    }
  };
  let soldiers = Math.max(0, ctx.availableSoldiers);
  for (const previous of routes) {
    const route = { ...previous, inTransit: { ...previous.inTransit } };
    result.routes.push(route);
    const ends = endpoints(route, ctx);
    if (!ends || route.paused) continue;
    if (route.escorted && (soldiers < TRADE_ESCORT_SOLDIERS || !hasStock(funds, { grain: 2, gold: 1 }))) route.escorted = false;
    if (route.escorted) soldiers -= TRADE_ESCORT_SOLDIERS;
    const upkeep: ResourceBag = route.escorted ? { grain: 2, gold: 1 } : {};
    for (const [key, n] of entries(upkeep)) {
      funds[key] = (funds[key] ?? 0) - n;
      const capitalStock = stock.get('capital');
      if (capitalStock) capitalStock[key] = (capitalStock[key] ?? 0) - n;
      result.resourceDeltas[key] = (result.resourceDeltas[key] ?? 0) - n;
    }
    // Escorts remain assigned while recovering from a raid; reserve and pay them before waiting.
    if (route.raidedUntilDay !== null) {
      if (ctx.day < route.raidedUntilDay) continue;
      route.raidedUntilDay = null;
    }
    const source = route.phase === 'outbound' ? ends.from : ends.to;
    const destination = route.phase === 'outbound' ? ends.to : ends.from;
    if (route.daysRemaining === route.tripDays && total(route.inTransit) === 0) {
      const cargo = cargoBag(route.phase === 'outbound' ? route.outboundCargo : route.returnCargo);
      route.inTransit = partialCargo(stock.get(source.id)!, cargo);
      move(source.id, route.inTransit, -1);
    }
    if (route.daysRemaining > 0) {
      route.daysRemaining--;
      if (route.daysRemaining > 0) continue;
      const risk = computeTradeRouteRisk(route, ctx);
      if (total(route.inTransit) > 0 && risk > 0 && (ctx.rng?.() ?? 1) < risk) {
        if (!route.escorted || (ctx.rng?.() ?? 1) >= 0.5) {
          const lost: ResourceBag = {};
          for (const [key, n] of entries(route.inTransit)) {
            const amount = Math.ceil(n * 0.5); lost[key] = amount;
            if (n > amount) route.inTransit[key] = n - amount; else delete route.inTransit[key];
          }
          route.raidedUntilDay = ctx.day + 3;
          result.raids.push({ routeId: route.id, cargo: lost });
          continue;
        }
      }
    }
    // Overflow remains in escrow; retry at zero days, without rolling another raid.
    const remaining: ResourceBag = {};
    const delivered: ResourceBag = {};
    for (const [key, n] of entries(route.inTransit)) {
      const room = Math.max(0, resourceCapFor(key, destination.buildings) - (stock.get(destination.id)![key] ?? 0));
      // A legacy stockpile may be fractional. The save format requires whole
      // cargo units, so leave the last crate aboard until a full unit fits.
      const amount = Math.min(n, Math.floor(room));
      if (amount > 0) delivered[key] = amount;
      if (amount < n) remaining[key] = n - amount;
    }
    move(destination.id, delivered, 1);
    if (total(delivered) > 0) result.deliveries.push({ routeId: route.id, settlementId: destination.id, cargo: delivered });
    route.inTransit = remaining;
    if (total(remaining) > 0) continue;
    route.phase = route.phase === 'outbound' ? 'return' : 'outbound';
    route.daysRemaining = route.tripDays;
    const nextCargo = cargoBag(route.phase === 'outbound' ? route.outboundCargo : route.returnCargo);
    route.inTransit = partialCargo(stock.get(destination.id)!, nextCargo);
    move(destination.id, route.inTransit, -1);
  }
  return result;
}
