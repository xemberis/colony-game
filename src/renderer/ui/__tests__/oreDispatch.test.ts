import { describe, expect, it } from 'vitest';
import type { TradeRoute } from '../../state/tradeRouteSystem';
import { oreDispatch } from '../oreDispatch';

const route: TradeRoute = {
  id: 'route-1', name: '矿邑粮锡线', fromId: 'mining_town', toId: 'capital', mode: 'caravan',
  phase: 'outbound', daysRemaining: 3, tripDays: 4, escorted: false, paused: false, raidedUntilDay: null,
  outboundCargo: [{resource:'tin',amount:20}], returnCargo:[{resource:'grain',amount:30}],
  inTransit: {tin:7,stone:10},
};
describe('粮锡驿报', () => {
  it('按实载和当前航程显示，异常时不报到达日期', () => {
    expect(oreDispatch([route], 1)).toBe('矿邑 → 王都　锡 7 · 预计 3 日到');
    expect(oreDispatch([{...route,paused:true}], 1)).toContain('暂停');
    expect(oreDispatch([{...route,raidedUntilDay:4,daysRemaining:0}], 1)).toContain('遇阻');
    expect(oreDispatch([{...route,daysRemaining:0}], 1)).toContain('待卸');
    expect(oreDispatch([{...route,inTransit:{stone:5}}], 1)).toContain('未装锡');
  });
  it('入库播报仅留在实际交付日，撤路和多路不误认单路', () => {
    const r = {...route,phase:'return' as const,inTransit:{grain:30}};
    const receipt = {id:r.id,day:4,tin:7,grain:0};
    expect(oreDispatch([r], 4, receipt)).toBe('王都收锡 7　·　返程粮 30');
    expect(oreDispatch([r], 5, receipt)).toContain('王都 → 矿邑');
    expect(oreDispatch([route], 8, {...receipt,day:8,tin:0,grain:30})).toContain('矿邑收粮 30');
    expect(oreDispatch([], 4, receipt)).toBe('');
    expect(oreDispatch([r, route], 4, receipt)).toContain('2 条商路');
  });
});
