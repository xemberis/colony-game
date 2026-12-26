import { describe, expect, it } from 'vitest';
import { planHudLayout } from '../hudLayout';

describe('HUD two-band layout', () => {
  for (const w of [880, 960, 1280, 1366, 1920]) {
    it(`does not overlap resources, controls or information at ${w}px`, () => {
      const g = planHudLayout(w, 4);
      expect(g.stock).toHaveLength(8);
      for (let i = 1; i < g.stock.length; i++) {
        expect(g.stock[i]!.x).toBeGreaterThan(g.stock[i-1]!.x + g.stock[i-1]!.width);
      }
      expect(g.stock.at(-1)!.x + g.stock.at(-1)!.width).toBeLessThan(g.actionStart);
      expect(g.stock[4]!.width - g.stock[3]!.width).toBeGreaterThanOrEqual(30);
      expect(g.dateX).toBeGreaterThan(g.actX - 10);
      for (const [x, span, next] of [
        [g.dateX, g.dateWidth, g.gradeX], [g.gradeX, g.gradeWidth, g.moraleX],
        [g.moraleX, g.moraleWidth, g.wrathX], [g.wrathX, g.wrathWidth, g.craftX],
        [g.craftX, g.craftWidth, w],
      ]) expect(x! + span!).toBeLessThan(next!);
    });
  }
});
