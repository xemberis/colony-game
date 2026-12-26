/**
 * 日号变化早于生产、人口与商路结算。合并同一轮更新，避免展示中间库存。
 * 玩家单独操作时仍同步更新。换档、关闭或立即重绘会取消旧任务。
 */
export function panelRefresh(isOpen: () => boolean, refresh: () => void) {
  let pending: (() => void) | undefined;
  return {
    onResources() {
      if (!pending && isOpen()) refresh();
    },
    afterSettlement() {
      if (pending || !isOpen()) return;
      const run = () => {
        if (pending !== run) return;
        pending = undefined;
        if (isOpen()) refresh();
      };
      pending = run;
      queueMicrotask(run);
    },
    cancel() { pending = undefined; },
  };
}
