/**
 * Phaser 把普通对象视为 InputConfiguration。若把它当几何体再单独传回调，
 * 无纹理的 Graphics 会丢失回调，在第一次移动鼠标时抛错。
 * 保留 size 引用，使全屏遮罩能跟随 scene.scale 的窗口尺寸变化。
 */
export function panelHitArea(size: { readonly width: number; readonly height: number }) {
  return {
    hitArea: size,
    hitAreaCallback: (_area: unknown, x: number, y: number): boolean =>
      x >= 0 && x < size.width && y >= 0 && y < size.height,
  };
}
