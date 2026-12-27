// 整函数搬出：autoRememberViewed（13 行，原 src/bridge.js L5399~L5411）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAutoRememberViewed(deps) {
  const autoRememberImages = deps.autoRememberImages;
  const log = deps.log;
  const autoViewedDesc = deps.autoViewedDesc;
  const cfg = deps.cfg;

  function autoRememberViewed({ images, key, messageRef }) {
    try {
      if (cfg.socialV2?.media?.rememberViewedImages === false) return;
      Promise.resolve(autoRememberImages({
        images, key, messageRef, via: '收图自动识图', desc: autoViewedDesc,
      })).then((stat) => {
        // 01:22 无条件诊断：三次真图 0 落盘时这里完全静默，无法定位；现在无论 seen 多少都打一行，
        // 一次发图即可看清链路（是否被调用 / 取到几张 / 识图几张 / 落盘几张）。稳定后可降回条件日志。
        const s = stat || {};
        log(`[viewmem] 自动识图 ${key} ref=${messageRef}：入=${(images || []).length} 可取=${s.seen || 0} 落盘=${s.described || 0} 失败=${s.failed || 0}${s.dupImage ? ` 同图已看过=${s.dupImage}` : ''}${s.disabled ? ' 开关关' : ''}`);
      }).catch((e) => log(`[viewmem] 自动识图异常 ${key}: ${e?.message ?? e}`));
    } catch { /* 绝不因自动识图影响消息流 */ }
  }

  return autoRememberViewed;
}
