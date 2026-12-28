// 整函数搬出：dropStickySession（31 行，原 src/bridge.js L7671~L7701）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createDropStickySession(deps) {
  const path = deps.path;
  const fs = deps.fs;
  const log = deps.log;
  const cfg = deps.cfg;
  const ROOT = deps.ROOT;
  const readJsonSafe = deps.readJsonSafe;

  function dropStickySession(key) {
    try {
      const cfgPath = path.join(ROOT, 'config.json');
      const raw = readJsonSafe(cfgPath, null);
      const sticky = raw?.socialV2?.stickySessions;
      if (!sticky || typeof sticky !== 'object' || Array.isArray(sticky)) return;
      if (!Object.prototype.hasOwnProperty.call(sticky, key)) return;
      const removed = sticky[key]?.sessionId ?? sticky[key];
      delete sticky[key];
      // 原子写：先写临时文件再 rename，避免与 config-guard / 控制台的写入互相截断。
      const text = JSON.stringify(raw, null, 2) + '\n';
      const tmp = `${cfgPath}.${process.pid}.${Date.now()}.tmp`;
      fs.writeFileSync(tmp, text, 'utf8');
      let renamed = false;
      for (let i = 0; i < 4 && !renamed; i += 1) {
        try {
          fs.renameSync(tmp, cfgPath);
          renamed = true;
        } catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code) || i === 3) {
            try { fs.unlinkSync(tmp); } catch {}
            throw error;
          }
        }
      }
      if (cfg?.socialV2?.stickySessions) delete cfg.socialV2.stickySessions[key];
      log(`已从 config.stickySessions 摘除 ${key}（原 ${removed}）：避免桥接重启后把超限旧会话找回`);
    } catch (error) {
      log(`摘除 stickySessions 失败 ${key}：${error?.message ?? error}`);
    }
  }

  return dropStickySession;
}
