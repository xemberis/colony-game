import type { BuildingProductionDetail } from '../state/productionSystem';
import type { TradeRoute } from '../state/tradeRouteSystem';

export function suppliesCapitalWithTin(route: TradeRoute): boolean {
  const inbound = route.toId === 'capital' ? route.outboundCargo
    : route.fromId === 'capital' ? route.returnCargo : [];
  return inbound.some(item => item.resource === 'tin' && item.amount > 0);
}

export function describeTinTransport(routes: readonly TradeRoute[], day: number, miningUnlocked: boolean, tinRoom = 0): string {
  const shipments = routes.filter(route => {
    const destination = route.phase === 'outbound' ? route.toId : route.fromId;
    return destination === 'capital' && (route.inTransit.tin ?? 0) > 0;
  });
  const moving = shipments.filter(route => !route.paused && (route.raidedUntilDay ?? day) <= day);
  const waiting = moving.filter(route => route.daysRemaining === 0);
  const delayed = shipments.filter(route => !route.paused && (route.raidedUntilDay ?? day) > day);
  const paused = shipments.filter(route => route.paused);
  const sum = (loads: readonly TradeRoute[]) => loads.reduce((n, route) => n + (route.inTransit.tin ?? 0), 0);
  const traveling = moving.filter(route => route.daysRemaining > 0);
  const soonest = Math.min(...traveling.map(route => route.daysRemaining));
  const parts = [];
  if (traveling.length) parts.push(`在途 ${sum(traveling)} · 最快 ${soonest} 日`);
  if (waiting.length) parts.push(`${tinRoom < sum(waiting) ? '仓位不足 · ' : ''}待卸 ${sum(waiting)}`);
  if (delayed.length) parts.push(`遇阻 ${sum(delayed)}`);
  if (paused.length) parts.push(`暂停 ${sum(paused)}`);
  if (parts.length) return parts.length > 2 ? `${parts.slice(0, 2).join('　')}\n${parts.slice(2).join('　')}` : parts.join('　');
  const returns = routes.filter(r => r.phase === 'return' && r.fromId === 'mining_town'
    && r.toId === 'capital' && suppliesCapitalWithTin(r) && (r.inTransit.grain ?? 0) > 0);
  if (returns.length === 1) {
    const r = returns[0]!;
    const status = r.paused ? '暂停' : (r.raidedUntilDay ?? day) > day ? '遇阻'
      : r.daysRemaining === 0 ? '待卸' : `预计 ${r.daysRemaining} 日到`;
    return `返程运粮 ${r.inTransit.grain} → 矿邑 · ${status}`;
  }
  if (routes.some(suppliesCapitalWithTin)) return '补锡线路已设 · 当前未装锡';
  return miningUnlocked ? '暂无补锡商路 · 可就地采锡或设商路' : '晋升邦国后可由矿邑补锡';
}

function formatAmount(amount: number): string {
  return amount.toFixed(2).replace(/\.?0+$/, '');
}

export function describeCopperOutput(
  last: BuildingProductionDetail | undefined,
  forecast: BuildingProductionDetail | undefined,
  tinDeliveredToday: boolean,
): { title: string; description: string; warning: boolean } {
  const previousCopper = last?.actualOutput.bronze ?? 0;
  const predictedCopper = forecast?.actualOutput.bronze ?? 0;
  const lastMissingTin = last?.limitingResource === 'tin' && last.inputSupplyRatio === 0;
  const opened = last && previousCopper > 0;
  if (lastMissingTin && tinDeliveredToday && predictedCopper > 0) {
    return { title: '锡已入仓 · 明日预计开炉', description: `本次产铜 0 · 下次预计 ${formatAmount(predictedCopper)}`, warning: false };
  }
  const supply = forecast?.inputSupplyRatio ?? 0;
  const missingTin = forecast?.limitingResource === 'tin' && supply < 1;
  const title = missingTin
    ? supply === 0 ? '缺锡 · 下次预计停工' : `缺锡 · 下次供料 ${Math.round(supply * 100)}%`
    : forecast?.actualOutput.bronze ? opened ? '正在生产' : '备料已齐 · 等待结算'
      : '待开炉 · 查看用工与供料';
  return {
    title,
    description: `上次结算 ${last ? `产铜 ${formatAmount(previousCopper)}` : '暂无记录'} · 下次预计 ${forecast ? formatAmount(predictedCopper) : '待查'}`,
    warning: missingTin || predictedCopper <= 0,
  };
}
