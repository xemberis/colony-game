import { describe, expect, it } from 'vitest';
import { describeCopperOutput, describeTinTransport, suppliesCapitalWithTin } from '../copperSupplyStatus';
import type { BuildingProductionDetail } from '../../state/productionSystem';
import type { TradeRoute } from '../../state/tradeRouteSystem';

const detail = (copper: number, supply = 1): BuildingProductionDetail => ({
  buildingIndex: 0, logisticsFactor: 1, roadStatus: 'near', inputSupplyRatio: supply,
  shortageResource: supply === 0 ? 'tin' : null, limitingResource: supply < 1 ? 'tin' : null,
  actualOutput: { bronze: copper }, actualConsumption: {},
});
const route = (fields: Partial<TradeRoute> = {}): TradeRoute => ({
  id: 'route-1', name: '矿邑粮锡线', mode: 'caravan', fromId: 'mining_town', toId: 'capital',
  outboundCargo: [{ resource: 'tin', amount: 20 }], returnCargo: [{ resource: 'grain', amount: 30 }],
  tripDays: 4, phase: 'outbound', daysRemaining: 4, inTransit: { tin: 20 },
  paused: false, escorted: false, raidedUntilDay: null, ...fields,
});

describe('铜冶坊状态', () => {
  it('保留入仓当日的停工实绩，下一次结算才报告生产', () => {
    expect(describeCopperOutput(detail(0, 0), detail(0, 0), false).title).toContain('缺锡');
    expect(describeCopperOutput(detail(0, 0), detail(3), true)).toMatchObject({
      title: '锡已入仓 · 明日预计开炉', description: '本次产铜 0 · 下次预计 3',
    });
    expect(describeCopperOutput(detail(3), detail(3), false).title).toBe('正在生产');
  });

  it('标明部分供料与无法恢复实绩的读档', () => {
    expect(describeCopperOutput(detail(1.5, .5), detail(1.5, .5), false).title).toContain('50%');
    expect(describeCopperOutput(undefined, detail(3), false)).toMatchObject({
      title: '备料已齐 · 等待结算', description: '上次结算 暂无记录 · 下次预计 3',
    });
  });

  it('区分在途、满仓、遇阻及暂停，不把反向货物计入王都', () => {
    expect(describeTinTransport([route(), route({ phase: 'return' })], 5, true)).toBe('在途 20 · 最快 4 日');
    expect(describeTinTransport([route({ paused: true }), route({ raidedUntilDay: 8 }), route({ daysRemaining: 0 })], 5, true, 10))
      .toBe('仓位不足 · 待卸 20　遇阻 20\n暂停 20');
    expect(describeTinTransport([route({ daysRemaining: 0 })], 5, true, 20)).toBe('待卸 20');
    expect(describeTinTransport([route({ phase: 'return', daysRemaining: 3, inTransit: { grain: 30 } })], 5, true))
      .toBe('返程运粮 30 → 矿邑 · 预计 3 日到');
  });

  it('识别使用返程补锡的既有商路', () => {
    expect(suppliesCapitalWithTin(route({ fromId: 'capital', toId: 'mining_town' }))).toBe(false);
    expect(suppliesCapitalWithTin(route({ fromId: 'capital', toId: 'mining_town', returnCargo: [{ resource: 'tin', amount: 10 }] }))).toBe(true);
  });
});
