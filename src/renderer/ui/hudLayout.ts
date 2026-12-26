import { COLORS_HEX } from './palette';

export const HUD_CHROME = {
  ink: 0x201c17,
  rail: 0x2c261f,
  plate: 0x332b22,
  rim: 0x705c3e,
  gold: 0xd6b876,
  muted: COLORS_HEX.LACQUER_MUTED,
  positive: COLORS_HEX.LACQUER_POSITIVE,
  danger: COLORS_HEX.LACQUER_ALERT,
} as const;

export interface HudSlot { x: number; width: number }

/** Two independent bands. Bounds, painting and Phaser hit zones use the same widths. */
export function planHudLayout(width: number, peopleIndex: number, resources = 8) {
  const w = Math.max(880, Math.floor(width));
  const pad = 12;
  const compact = w < 1120;
  const controlSize = compact ? 28 : 32;
  const auxiliarySize = compact ? 25 : 28;
  const gap = compact ? 4 : 6;
  const speedStart = w - pad - 4 * controlSize - 3 * gap;
  const actionStart = speedStart - 4 * auxiliarySize - 5 * gap;
  const resourceGap = compact ? 4 : 6;
  const peopleExtra = compact ? 30 : 34;
  const budget = actionStart - pad - 12 - (resources - 1) * resourceGap;
  const unit = Math.min(127, Math.floor((budget - peopleExtra) / resources));
  let cursor = pad;
  const stock: HudSlot[] = Array.from({ length: resources }, (_, index) => {
    const slot = { x: cursor, width: unit + (index === peopleIndex ? peopleExtra : 0) };
    cursor += slot.width + resourceGap;
    return slot;
  });
  const tabWidth = compact ? 48 : 64;
  const tabGap = compact ? 4 : 6;
  const navEnd = pad + 6 * tabWidth + 5 * tabGap;
  const craftWidth = compact ? 146 : 190;
  const wrathWidth = compact ? 101 : 126;
  const moraleWidth = compact ? 60 : 70;
  const gradeWidth = compact ? 90 : 106;
  const dateWidth = compact ? 119 : 142;
  const sep = compact ? 5 : 8;
  const craftX = w - pad - craftWidth;
  const wrathX = craftX - sep - wrathWidth;
  const moraleX = wrathX - sep - moraleWidth;
  const gradeX = moraleX - sep - gradeWidth;
  const dateX = gradeX - sep - dateWidth;
  const actX = navEnd + 10;
  return { w, pad, compact, gap, controlSize, auxiliarySize, speedStart, actionStart, stock, tabWidth, tabGap,
    craftX, craftWidth, wrathX, wrathWidth, moraleX, moraleWidth, gradeX, gradeWidth, dateX, dateWidth, actX,
    actWidth: Math.max(0, dateX - actX - 12) };
}
