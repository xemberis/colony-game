// n916d-23：artManifest 建筑清单 ↔ 磁盘资源对账锁定。
// 缺图建筑（bld_tin_mine/bld_hemp_field）经 BUILDING_ART_REUSE 复用同族既有贴图，
// 使「清单条项均可在资源目录解析」；正式立绘落地后删 BUILDING_ART_REUSE 即回归 1:1。
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUILDING_ART, BUILDING_ART_REUSE, getBootLoadList } from '../artManifest';

const BUILDINGS_DIR = resolve(process.cwd(), 'public/art/buildings');

// c921-02：对账对象改为**实际被加载的扩展名** .webp（整批转码后）
function resolvable(key: string): boolean {
  return existsSync(resolve(BUILDINGS_DIR, `${BUILDING_ART_REUSE[key] ?? key}.webp`));
}

describe('n916d-23 artManifest 建筑条项资源解析', () => {
  it('① BUILDING_ART 全部条项经复用表后均可解析（0 缺图）', () => {
    const missing = BUILDING_ART.map(a => a.key).filter(key => !resolvable(key));
    expect(missing).toEqual([]);
    expect(BUILDING_ART.length).toBe(43);
  });

  it('② 复用表目标贴图实存（同族等价，不新增资产）', () => {
    // 2026-09-20 授权删除原 png 后，对账对象统一为实际被加载的 .webp。
    for (const [missing, reuse] of Object.entries(BUILDING_ART_REUSE)) {
      expect(existsSync(resolve(BUILDINGS_DIR, `${missing}.webp`))).toBe(false);  // 原图确实缺
      expect(existsSync(resolve(BUILDINGS_DIR, `${reuse}.webp`))).toBe(true);     // 复用目标实存
    }
  });

  it('③ 派生加载列表 URL 指向实存文件', () => {
    const list = getBootLoadList('building');
    const broken = list.filter(item => !existsSync(resolve(process.cwd(), 'public', item.url)));
    expect(broken).toEqual([]);
    // c921-02：URL 模板随整批转码改指 .webp（复用目标本身也已转码；原 png 已按授权删除，回滚件在 D:/attic/colony-art-backup-20260920/）
    expect(list.find(item => item.key === 'bld_tin_mine')?.url).toBe('art/buildings/bld_tin_mine.webp');
    expect(list.find(item => item.key === 'bld_hemp_field')?.url).toBe('art/buildings/bld_hemp_field.webp');
    expect(list.find(item => item.key === 'bld_charcoal_kiln')?.url).toBe('art/buildings/bld_charcoal_kiln.webp');
    expect(list.find(item => item.key === 'bld_pottery_kiln')?.url).toBe('art/buildings/bld_pottery_kiln.webp');
    expect(list.find(item => item.key === 'bld_ward_arch')?.url).toBe('art/buildings/bld_ward_arch.webp');
    expect(list.find(item => item.key === 'bld_stone_plaza')?.url).toBe('art/buildings/bld_stone_plaza.webp');
    expect(list.find(item => item.key === 'bld_willow_pavilion')?.url).toBe('art/buildings/bld_willow_pavilion.webp');
    expect(list.find(item => item.key === 'bld_bamboo_garden')?.url).toBe('art/buildings/bld_bamboo_garden.webp');
    expect(list.find(item => item.key === 'bld_brewery')?.url).toBe('art/buildings/bld_brewery.webp');
    expect(list.find(item => item.key === 'bld_tile_house')?.url).toBe('art/buildings/bld_tile_house.webp');
    expect(list.find(item => item.key === 'bld_manor')?.url).toBe('art/buildings/bld_manor.webp');
  });
});
