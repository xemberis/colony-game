import type Phaser from 'phaser';
import type { WorldMapAccessor } from '../state/worldMap';
import type { Terrain } from '../data/mapSchema';
import { gridToIso, ISO_TILE_W, ISO_TILE_H } from './iso';
import { surfaceStyle, TERRAIN_NEIGHBORS } from './terrainDetail';

/** Soften only the ground cover where a forest meets plain land. Cached with the surface. */
function softenForestFringe(ctx: CanvasRenderingContext2D, map: WorldMapAccessor): void {
  const { width, height } = map.getDimensions();
  const base = surfaceStyle.plain.base;
  const tint = (alpha: number) => `rgba(${(base >>> 16) & 255}, ${(base >>> 8) & 255}, ${base & 255}, ${alpha})`;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (map.getTile(x, y)?.terrain !== 'forest') continue;
      for (const [dx, dy] of TERRAIN_NEIGHBORS) {
        if (map.getTile(x + dx, y + dy)?.terrain !== 'plain') continue;
        const ex = x + (dx === 1 ? 1 : 0);
        const ey = y + (dy === 1 ? 1 : 0);
        const tx = dx === 0 ? 1 : 0, ty = dy === 0 ? 1 : 0;
        const a = gridToIso(ex, ey), b = gridToIso(ex + tx, ey + ty);
        const depth = 0.35;
        const c = gridToIso(ex + tx - dx * depth, ey + ty - dy * depth);
        const d = gridToIso(ex - dx * depth, ey - dy * depth);
        // The fade is perpendicular to the projected edge, not to the isometric grid axis.
        const vx = b.sx - a.sx, vy = b.sy - a.sy;
        const drift = ((d.sx - a.sx) * vx + (d.sy - a.sy) * vy) / (vx * vx + vy * vy);
        const g = ctx.createLinearGradient(a.sx, a.sy, d.sx - drift * vx, d.sy - drift * vy);
        g.addColorStop(0, tint(0.71));
        g.addColorStop(0.54, tint(0.32));
        g.addColorStop(1, tint(0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy);
        ctx.lineTo(c.sx, c.sy); ctx.lineTo(d.sx, d.sy);
        ctx.closePath();
        ctx.fill();
      }
    }
  }
}


let nextKey = 0;

/** Flatten immutable ground and biome masks once. Moving the camera then costs one quad. */
export function bakeGroundTexture(scene: Phaser.Scene, map: WorldMapAccessor, ground: Phaser.GameObjects.Graphics) {
  if (typeof Path2D === 'undefined' || !scene.textures?.createCanvas || !scene.game?.renderer) return;
  const { width, height } = map.getDimensions();
  const half = ISO_TILE_W / 2;
  const w = (width + height) * half, h = (width + height) * ISO_TILE_H / 2;
  const renderer = scene.game.renderer;
  const limit = 'getMaxTextureSize' in renderer ? Math.min(4096, renderer.getMaxTextureSize()) : 4096;
  const scale = Math.min(1, limit / w, limit / h);
  const key = '__ground_surface_' + nextKey++;
  const texture = scene.textures.createCanvas(key, Math.ceil(w * scale), Math.ceil(h * scale));
  if (!texture) return;
  const { x, y } = ground;
  try {
    // Graphics local coordinates start half a tile left of the map origin.
    ground.setScrollFactor(0).setPosition(half * scale, 0).setScale(scale);
    ground.generateTexture(texture.canvas, texture.width, texture.height);
    const paths = new Map<Terrain, Path2D>();
    for (let row = 0; row < height; row++) {
      let col = 0;
      while (col < width) {
        const start = col++;
        const kind = map.getTile(start, row)?.terrain;
        while (col < width && map.getTile(col, row)?.terrain === kind) col++;
        if (!kind) continue;
        const path = paths.get(kind) ?? new Path2D();
        const a = gridToIso(start, row), b = gridToIso(col, row);
        const c = gridToIso(col, row + 1), d = gridToIso(start, row + 1);
        path.moveTo(a.sx, a.sy); path.lineTo(b.sx, b.sy);
        path.lineTo(c.sx, c.sy); path.lineTo(d.sx, d.sy); path.closePath();
        paths.set(kind, path);
      }
    }
    const ctx = texture.context;
    ctx.save();
    try {
      ctx.setTransform(scale, 0, 0, scale, height * half * scale, 0);
      // Adjacent antialiased tile edges leave fractional coverage. Back those
      // pixels with the biome colour so the dark map background cannot form seams.
      ctx.globalCompositeOperation = 'destination-over';
      for (const [kind, path] of paths) {
        ctx.fillStyle = '#' + surfaceStyle[kind].base.toString(16).padStart(6, '0');
        ctx.fill(path);
      }
      ctx.globalCompositeOperation = 'source-over';
      for (const [kind, path] of paths) {
        const art = 'terrain_' + kind;
        if (!scene.textures.exists(art)) continue;
        const source = scene.textures.get(art).getSourceImage();
        if (!(source instanceof HTMLImageElement || source instanceof HTMLCanvasElement)) continue;
        const pattern = ctx.createPattern(source, 'repeat');
        if (!pattern) continue;
        const style = surfaceStyle[kind];
        pattern.setTransform(new DOMMatrix().scale(style.scale, style.scaleY ?? style.scale));
        ctx.globalAlpha = style.opacity;
        ctx.fillStyle = pattern;
        ctx.fill(path);
      }
      ctx.globalAlpha = 1;
      softenForestFringe(ctx, map);
    } finally {
      ctx.restore();
    }
    texture.refresh();
    const image = scene.add.image(x - half, y, key).setOrigin(0).setDepth(-10).setScale(1 / scale);
    return { key, image };
  } catch {
    // A browser without usable canvas textures can still draw the vector layers.
    scene.textures.remove(key);
    return;
  } finally {
    ground.setScale(1).setPosition(x, y).setScrollFactor(1);
  }
}
