// 整函数搬出：maybeScheduleMorningRitual（30 行，原 src/bridge.js L18768~L18797）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createMaybeScheduleMorningRitual(deps) {
  const log = deps.log;
  const fs = deps.fs;
  const scheduleWakeV2 = deps.scheduleWakeV2;
  const cfg = deps.cfg;
  const RITUAL_FILE = deps.RITUAL_FILE;
  const STATE_DIR = deps.STATE_DIR;

  function maybeScheduleMorningRitual() {
    try {
      if (cfg.socialV2?.enabled === false) return;
      if (!cfg.ownerQQ) return;
      const now = new Date();
      const hour = now.getHours();
      if (hour < 8 || hour >= 23) {
        log('[早安] 当前不在 8:00~23:00，今天不问安');
        return;
      }
      const pad = (n) => String(n).padStart(2, '0');
      const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
      let last = '';
      try { last = String(JSON.parse(fs.readFileSync(RITUAL_FILE, 'utf8')).lastDate ?? ''); } catch { /* 首次没有文件 */ }
      if (last === today) return;
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.writeFileSync(RITUAL_FILE, JSON.stringify({ lastDate: today, at: now.toISOString() }, null, 2), 'utf8');
      const ownerKey = `private:${String(cfg.ownerQQ).replace(/\D/g, '')}`;
      setTimeout(() => {
        try {
          scheduleWakeV2(ownerKey, 'morningRitual');
        } catch (error) {
          log(`[早安] 排心跳失败：${error?.message ?? error}`);
        }
      }, 3 * 60 * 1000).unref?.();
      log(`[早安] 今日心跳已登记（${ownerKey}，3 分钟后触发）`);
    } catch (error) {
      log(`[早安] 心跳检查异常：${error?.message ?? error}`);
    }
  }

  return maybeScheduleMorningRitual;
}
