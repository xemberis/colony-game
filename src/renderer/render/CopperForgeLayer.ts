import type Phaser from 'phaser';
import type { BuildingInstance } from '../data/schema';
import type { BuildingProductionDetail } from '../state/productionSystem';
import type { Rect } from './cameraMath';

const HOT = 'bld_smithy';
const COLD = '__copper_forge_cold';
// Fractions measured from the shipped 996 × 894 master. The oven mouth already
// contains bright orange pixels. Darken only those pixels in the idle texture.
const MOUTH = { x: 0.418, y: 0.603, width: 0.033, height: 0.065 };
const ACTIVE_EFFECT_LIMIT = 12;

interface ForgeDrawing {
  index: number;
  image: Phaser.GameObjects.Image;
  glow?: Phaser.GameObjects.Graphics;
  heat: number;
  drawnAt?: { x: number; y: number; time: number; heat: number };
}

export function coolForgeMouth(
  rgba: Uint8ClampedArray, width: number, height: number,
  offsetX = 0, offsetY = 0, sourceWidth = width, sourceHeight = height,
): void {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dx = ((offsetX + x) / sourceWidth - MOUTH.x) * 2 / MOUTH.width;
      const dy = ((offsetY + y) / sourceHeight - MOUTH.y) * 2 / MOUTH.height;
      const edge = Math.max(0, Math.min(1, (1 - dx * dx - dy * dy) * 3));
      if (!edge) continue;
      const i = (y * width + x) * 4;
      const r = rgba[i]!, g = rgba[i + 1]!, b = rgba[i + 2]!;
      const warmth = Math.max(0, Math.min(1, (r - b * 1.3 - 21) / 91));
      const shade = edge * warmth;
      rgba[i] = r * (1 - shade * 0.81);
      rgba[i + 1] = g * (1 - shade * 0.77);
      rgba[i + 2] = b * (1 - shade * 0.65);
    }
  }
}

export class CopperForgeLayer {
  private forges: ForgeDrawing[] = [];
  private elapsed = 0;

  constructor(private readonly scene: Phaser.Scene, private readonly mask: Phaser.Display.Masks.GeometryMask | null) {}

  private coldTexture(): string {
    const textures = this.scene.textures;
    if (textures.exists(COLD)) return COLD;
    if (!textures.createCanvas || !textures.get || !textures.exists(HOT)) return HOT;
    const source = textures.get(HOT).getSourceImage() as HTMLImageElement;
    const { width, height } = source;
    if (width !== 996 || height !== 894) return HOT;
    const texture = textures.createCanvas(COLD, width, height);
    if (!texture) return HOT;
    const ctx = texture.getContext();
    ctx.drawImage(source, 0, 0);
    const x = Math.floor((MOUTH.x - MOUTH.width / 2) * width);
    const y = Math.floor((MOUTH.y - MOUTH.height / 2) * height);
    const patch = ctx.getImageData(x, y, Math.ceil(MOUTH.width * width) + 2, Math.ceil(MOUTH.height * height) + 2);
    coolForgeMouth(patch.data, patch.width, patch.height, x, y, width, height);
    ctx.putImageData(patch, x, y);
    texture.refresh();
    return COLD;
  }

  add(index: number, image: Phaser.GameObjects.Image): void {
    this.forges.push({ index, image, heat: 0 });
    const cold = this.coldTexture();
    if (cold !== HOT) image.setTexture(cold);
  }

  sync(buildings: readonly BuildingInstance[], details: readonly BuildingProductionDetail[]): void {
    const cold = this.forges.length ? this.coldTexture() : HOT;
    for (const forge of this.forges) {
      const b = buildings[forge.index];
      const detail = details[forge.index];
      forge.heat = b?.status === 'working' && (detail?.actualOutput.bronze ?? 0) > 0
        ? Math.min(1, Math.max(0.25, detail?.inputSupplyRatio ?? 1))
        : 0;
      const texture = forge.heat ? HOT : cold;
      if (forge.image.texture?.key !== texture) forge.image.setTexture(texture);
      if (!forge.heat) forge.glow?.setVisible(false);
    }
  }

  update(delta: number, paused: boolean, view: Rect, zoom: number): void {
    if (!paused) this.elapsed += Math.min(100, Math.max(0, delta));
    let drawn = 0;
    for (const forge of this.forges) {
      const image = forge.image;
      const x = image.x + (MOUTH.x - image.originX) * image.displayWidth;
      const y = image.y + (MOUTH.y - image.originY) * image.displayHeight;
      const visible = x >= view.x - 20 && x <= view.x + view.w + 20 && y >= view.y - 30 && y <= view.y + view.h + 20;
      if (!forge.heat || !visible || zoom < 0.5 || drawn >= ACTIVE_EFFECT_LIMIT) {
        forge.glow?.setVisible(false);
        continue;
      }
      drawn++;
      if (!forge.glow) {
        forge.glow = this.scene.add.graphics().setDepth(image.depth + 0.05);
        if (this.mask) forge.glow.setMask(this.mask);
      }
      const g = forge.glow;
      g.setVisible(true);
      const time = Math.floor(this.elapsed / 32) * 32;
      const previous = forge.drawnAt;
      if (previous?.time === time && previous.x === x && previous.y === y && previous.heat === forge.heat) continue;
      forge.drawnAt = { x, y, time, heat: forge.heat };
      g.clear();
      const scale = image.displayWidth / 150;
      const t = time + forge.index * 193;
      const pulse = Math.sin(t / 122) * 0.05 + Math.sin(t / 274) * 0.06 + 0.89;
      const opacity = pulse * forge.heat;
      // The widest warm band reaches the hearth and the flagstones.
      g.fillStyle(0xde7026, 0.12 * opacity).fillEllipse(x + 2 * scale, y + 2.4 * scale, 24 * scale, 14 * scale);
      g.fillStyle(0xff8e2e, 0.23 * opacity).fillEllipse(x + scale, y + scale, 12 * scale, 8 * scale);
      g.fillStyle(0xffd076, 0.42 * opacity).fillEllipse(x, y, 5.8 * scale, 6.2 * scale);
      for (let i = 0; i < 4; i++) {
        const age = ((t + i * 179) % 752) / 752;
        const sway = Math.sin(i * 2.7 + 3 * age) * 9 * age;
        g.fillStyle(i % 2 ? 0xffbd63 : 0xf77739, (1 - age) * 0.82 * opacity);
        g.fillCircle(x + sway * scale, y - age * 18 * scale, Math.max(0.65, (1.6 - age) * scale));
      }
      for (let i = 0; i < 4; i++) {
        const age = ((t + i * 420) % 1680) / 1680;
        g.fillStyle(0x80796e, Math.sin(age * Math.PI) * 0.15 * opacity);
        g.fillEllipse(x + (age * 14 - 5.5) * scale, y - (7 + 36 * age) * scale,
          (5 + 17 * age) * scale, (4 + 12 * age) * scale);
      }
    }
  }

  /** Return pooled images to their original textures before a building redraw. */
  clear(): void {
    for (const forge of this.forges) {
      if (forge.image.texture?.key === COLD) forge.image.setTexture(HOT);
      forge.glow?.destroy();
    }
    this.forges = [];
  }
}
