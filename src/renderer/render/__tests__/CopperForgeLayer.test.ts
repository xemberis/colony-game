import { describe, expect, it, vi } from 'vitest';
import { CopperForgeLayer, coolForgeMouth } from '../CopperForgeLayer';
import type { BuildingInstance } from '../../data/schema';

describe('copper forge presentation', () => {
  it('darkens the baked mouth without altering its outline pixels or alpha', () => {
    const patch = Uint8ClampedArray.from([248, 133, 28, 255, 248, 133, 28, 255]);
    coolForgeMouth(patch, 2, 1, 40, 60, 100, 100);
    expect(Array.from(patch.slice(0, 4))).toEqual([248, 133, 28, 255]);
    expect(patch[4]).toBeLessThan(100);
    expect(patch[7]).toBe(255);
  });

  it('allocates effects only for visible output and stops them on the next zero-output snapshot', () => {
    const graphics = {
      setDepth: vi.fn().mockReturnThis(), setVisible: vi.fn().mockReturnThis(),
      clear: vi.fn().mockReturnThis(), fillStyle: vi.fn().mockReturnThis(),
      fillEllipse: vi.fn(), fillCircle: vi.fn(), destroy: vi.fn(),
    };
    const scene = { textures: { exists: () => true }, add: { graphics: vi.fn(() => graphics) } };
    const sprite = {
      texture: { key: 'bld_smithy' }, depth: 300, x: 120, y: 120, originX: 0.5,
      originY: 1, displayWidth: 150, displayHeight: 135,
      setTexture(key: string) { this.texture.key = key; },
    };
    const forge = new CopperForgeLayer(scene as never, null);
    forge.add(0, sprite as never);
    const buildings = [{ status: 'working', defId: 'bld_smithy' }] as BuildingInstance[];
    const stopped = {
      buildingIndex: 0, logisticsFactor: 1, roadStatus: 'unrestricted' as const,
      inputSupplyRatio: 0, shortageResource: 'tin' as const, limitingResource: 'tin' as const,
      actualOutput: {}, actualConsumption: {},
    };
    const view = { x: 0, y: 0, w: 240, h: 240 };
    forge.sync(buildings, [stopped]);
    forge.update(16, false, view, 1);
    expect(scene.add.graphics).not.toHaveBeenCalled();
    expect(sprite.texture.key).toBe('__copper_forge_cold');

    forge.sync(buildings, [{ ...stopped, inputSupplyRatio: 1, actualOutput: { bronze: 3 } }]);
    forge.update(16, false, view, 1);
    expect(sprite.texture.key).toBe('bld_smithy');
    expect(graphics.fillCircle).toHaveBeenCalledTimes(4);
    forge.update(20, true, view, 1);
    expect(graphics.clear).toHaveBeenCalledOnce();

    forge.sync(buildings, [stopped]);
    expect(sprite.texture.key).toBe('__copper_forge_cold');
    expect(graphics.setVisible).toHaveBeenLastCalledWith(false);
    forge.clear();
    expect(graphics.destroy).toHaveBeenCalledOnce();
    expect(sprite.texture.key).toBe('bld_smithy');
  });
});
