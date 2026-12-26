/** Local ordering for the calibrated 5×1 wall and ordinary 2×2 houses. */
export type HouseXY = { x: number; y: number };
export type WallDepthCrop = { frontLeft: number; rearRight: number };
const FUDGE = 0.25; // Strict ordering without changing the depth of any neighbour.

export function wallDepthCrop(x: number, y: number, houses: readonly HouseXY[]): WallDepthCrop | null {
  const base = x + y;
  const normal = base + 6;
  let frontLeft = normal, rearRight = normal;
  for (const house of houses) {
    const dx = house.x - x;
    if (dx < -1 || dx > 4) continue;
    if (house.y === y + 1) {
      // At the open left end, the roof can straddle a different occlusion band.
      if (dx < 0) return null;
      if (dx <= 1) frontLeft = Math.min(frontLeft, base + dx + 5 - FUDGE);
    }
    if (house.y === y - 2 && dx === 4) rearRight = normal + FUDGE;
  }
  return frontLeft === normal && rearRight === normal ? null : { frontLeft, rearRight };
}
