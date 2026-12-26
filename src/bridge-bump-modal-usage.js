// 整函数搬出：bumpModalUsage（8 行，原 src/bridge.js L4847~L4854）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createBumpModalUsage(deps) {
  const fs = deps.fs;
  const log = deps.log;
  const MODAL_VIDEO_STATE = deps.MODAL_VIDEO_STATE;

  function bumpModalUsage(cfg, quota) {
    try {
      const next = { ...cfg, month: quota.month, used: quota.used + 1, updatedAt: Date.now() };
      fs.writeFileSync(MODAL_VIDEO_STATE, JSON.stringify(next, null, 2), 'utf8');
    } catch (error) {
      log(`[video-gen] 记 Modal 用量失败：${error?.message ?? error}`);
    }
  }

  return bumpModalUsage;
}
