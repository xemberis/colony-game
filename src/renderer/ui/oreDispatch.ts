import type { TradeRoute } from '../state/tradeRouteSystem';

interface Receipt { day: number; id: string; tin: number; grain: number }

/** The cargo manifest is a plan. The ticker displays only actual transit and unloading. */
export function oreDispatch(routes: readonly TradeRoute[], day: number, receipt?: Receipt): string {
  const lines = routes.filter(r => r.fromId === 'mining_town' && r.toId === 'capital'
    && r.outboundCargo.some(c => c.resource === 'tin' && c.amount > 0));
  const route = lines[0];
  if (!route) return '';
  if (lines.length > 1) return `矿邑供锡 · ${lines.length} 条商路　详见漕运`;
  const forward = route.phase === 'outbound';
  const dest = forward ? '矿邑 → 王都' : '王都 → 矿邑';
  const cargo = forward ? route.inTransit.tin : route.inTransit.grain;
  const load = cargo ? (forward ? '锡 ' : '粮 ') + cargo : '未装' + (forward ? '锡' : '粮');
  const status = route.paused ? '暂停' : (route.raidedUntilDay ?? day) > day ? '遇阻'
    : route.daysRemaining === 0 ? '待卸' : `预计 ${route.daysRemaining} 日到`;
  if (receipt?.id === route.id && receipt.day === day && route.daysRemaining > 0 && !route.paused) {
    if (receipt.tin && !forward) return `王都收锡 ${receipt.tin}　·　返程${load}`;
    if (receipt.grain && forward) return `矿邑收粮 ${receipt.grain}　·　去程${load}`;
  }
  return `${dest}　${load} · ${status}`;
}
