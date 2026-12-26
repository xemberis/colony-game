import { RESOURCE_IDS, type ResourceId } from '../data/resourceRegistry';
import type { SettlementId, SettlementState } from '../data/settlements';
import { resourceCapFor } from './domains/resourceDomain';
import type { TradeRoute } from './tradeRouteSystem';

export type GoodsId = Exclude<ResourceId, 'people' | 'influence'>;
export const WAREHOUSE_GOODS = RESOURCE_IDS.filter((id): id is GoodsId => id !== 'people' && id !== 'influence');

export interface WarehouseCell {
  stock: number;
  /** Signed. A removed granary can leave stock temporarily above capacity. */
  room: number;
  incoming: number;
  paused: number;
  /** Extra whole storage slots needed if all unpaused loads arrived now. */
  shortfall: number;
}

/** Only current loads count. Departure already debited the origin. No maps, buildings, or routes escape. */
export function warehouseLedger(towns: readonly SettlementState[], routes: readonly TradeRoute[]) {
  const columns = new Map<SettlementId, Record<GoodsId, WarehouseCell>>();
  for (const town of towns) {
    if (!town.unlocked) continue;
    // All stored goods share the same per-item granary multiplier.
    const cap = resourceCapFor('grain', town.buildings);
    const cells = {} as Record<GoodsId, WarehouseCell>;
    for (const id of WAREHOUSE_GOODS) {
      const stock = town.localStockpile[id] ?? 0;
      cells[id] = { stock, room: cap - stock, incoming: 0, paused: 0, shortfall: 0 };
    }
    columns.set(town.id, cells);
  }
  for (const route of routes) {
    const cells = columns.get(route.phase === 'outbound' ? route.toId : route.fromId);
    if (!cells) continue;
    for (const id of WAREHOUSE_GOODS) {
      const amount = route.inTransit[id] ?? 0;
      if (!amount) continue;
      const cell = cells[id];
      if (route.paused) cell.paused += amount;
      else {
        cell.incoming += amount;
        cell.shortfall = Math.max(0, Math.ceil(cell.incoming - cell.room));
      }
    }
  }
  return columns;
}
