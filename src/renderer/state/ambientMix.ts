import type { BuildingInstance } from '../data/schema';
import type { WorldMap } from '../data/mapSchema';
import type { BuildingProductionDetail } from './productionSystem';

export interface AmbientMix { market: number; forge: number; river: number }
export const SILENT_AMBIENT_MIX: Readonly<AmbientMix> = Object.freeze({ market: 0, forge: 0, river: 0 });

/** Camera-local density only; never writes simulation state or uses random numbers. */
export function computeAmbientMix(
  cameraCenterGrid: { x: number; y: number }, zoom: number,
  buildings: readonly BuildingInstance[], worldMap: Readonly<WorldMap>,
  production?: readonly BuildingProductionDetail[],
): AmbientMix {
  const mix = { ...SILENT_AMBIENT_MIX };
  const { x, y } = cameraCenterGrid;
  if (![x, y, zoom].every(Number.isFinite) || zoom <= 0.65) return mix;
  const close = Math.min(1, (zoom - 0.65) / 0.85);
  const radius = 9;
  const weight = (tx: number, ty: number): number => Math.max(0, 1 - Math.hypot(tx - x, ty - y) / radius);
  for (const [index, b] of buildings.entries()) {
    if (b.status !== 'working') continue;
    const w = weight(b.position.x, b.position.y);
    if (b.defId === 'bld_market') mix.market += w / 3;
    if (b.defId === 'bld_smithy' && production) {
      const detail = production[index];
      if ((detail?.actualOutput.bronze ?? 0) > 0) mix.forge += w * Math.max(0.25, detail?.inputSupplyRatio ?? 1) / 4;
    } else if (['bld_smithy', 'bld_iron_forge', 'bld_pottery_kiln'].includes(b.defId)) {
      mix.forge += w / 4;
    }
  }
  for (let ty = Math.max(0, Math.floor(y - radius)); ty <= Math.min(worldMap.height - 1, Math.ceil(y + radius)); ty++) {
    for (let tx = Math.max(0, Math.floor(x - radius)); tx <= Math.min(worldMap.width - 1, Math.ceil(x + radius)); tx++) {
      if (worldMap.tiles[ty * worldMap.width + tx]?.terrain === 'river') mix.river += weight(tx, ty) / 24;
    }
  }
  for (const key of ['market', 'forge', 'river'] as const) mix[key] = Math.min(1, mix[key]) * close;
  return mix;
}
