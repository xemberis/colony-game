export interface RoadCell { x: number; y: number }

/** Horizontal first, then vertical: stable preview even when pointer events skip tiles. */
export function computeOrthogonalRoadPath(start: RoadCell, end: RoadCell): RoadCell[] {
  if (![start.x, start.y, end.x, end.y].every(Number.isSafeInteger)) return [];
  const cells: RoadCell[] = [];
  const distance = Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
  if (distance > 16384) return [];
  let { x, y } = start;
  cells.push({ x, y });
  while (x !== end.x) { x += Math.sign(end.x - x); cells.push({ x, y }); }
  while (y !== end.y) { y += Math.sign(end.y - y); cells.push({ x, y }); }
  return cells;
}
