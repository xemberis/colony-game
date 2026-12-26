import type Phaser from 'phaser';

/**
 * A backdrop may close on pointerdown. Phaser then sends pointerup to the newly
 * exposed control. Require the same primary press, pointer and gesture on both ends.
 */
export function bindPanelClick(target: Phaser.GameObjects.GameObject, activate: () => void): () => void {
  let press: { pointer: Phaser.Input.Pointer; time: number } | undefined;
  const cancel = () => { press = undefined; };
  target.on('pointerdown', (pointer: Phaser.Input.Pointer, _x: number, _y: number, e?: Phaser.Types.Input.EventData) => {
    e?.stopPropagation();
    press = pointer?.button > 0 ? undefined : { pointer, time: pointer?.downTime };
  });
  target.on('pointerout', cancel);
  target.on('pointerup', (pointer: Phaser.Input.Pointer, _x: number, _y: number, e?: Phaser.Types.Input.EventData) => {
    if (!press || press.pointer !== pointer) return;
    const sameGesture = press.time === pointer?.downTime;
    cancel();
    if (!sameGesture || pointer?.button > 0) return;
    e?.stopPropagation();
    activate();
  });
  return cancel;
}
