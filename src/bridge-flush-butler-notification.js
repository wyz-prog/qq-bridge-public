// 整函数搬出：flushButlerNotification（31 行，原 src/bridge.js L2927~L2957）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createFlushButlerNotification(deps) {
  const path = deps.path;
  const log = deps.log;
  const sendToQQ = deps.sendToQQ;
  const readJsonSafe = deps.readJsonSafe;
  const ROOT = deps.ROOT;
  const STATE_DIR = deps.STATE_DIR;
  const atomicWriteJson = deps.atomicWriteJson;

  async function flushButlerNotification() {
    try {
      const diskCfg = readJsonSafe(path.join(ROOT, 'config.json'), {}) || {};
      if (diskCfg.butler?.qqNotifyP0 !== true) return;
      const dir = path.join(STATE_DIR, 'butler');
      const pendingPath = path.join(dir, 'notify-pending.json');
      const sentPath = path.join(dir, 'notify-sent.json');
      const pending = readJsonSafe(pendingPath, null);
      if (!pending || pending.sentAt || !pending.text) return;
      const ownerQQ = String(diskCfg.ownerQQ ?? '');
      if (!ownerQQ) return;
      const sent = readJsonSafe(sentPath, {}) || {};
      const ids = Array.isArray(pending.ids) ? pending.ids : [];
      const fresh = ids.filter(id => Date.now() - (Number(sent[id]) || 0) > 24 * 3600 * 1000);
      if (ids.length && !fresh.length) {
        pending.sentAt = new Date().toISOString();
        atomicWriteJson(pendingPath, pending);
        return;
      }
      const ok = await sendToQQ(`private:${ownerQQ}`, pending.text);
      if (ok === false) return; // 发送失败保留标记，下次启动/拉取再试
      const now = Date.now();
      for (const id of ids) sent[id] = now;
      atomicWriteJson(sentPath, sent);
      pending.sentAt = new Date(now).toISOString();
      atomicWriteJson(pendingPath, pending);
      log(`[butler] QQ P0 兜底通知已发送（${ids.length} 项）`);
    } catch (e) {
      log(`[butler] QQ 兜底通知失败：${e?.message ?? e}`);
    }
  }

  return flushButlerNotification;
}
