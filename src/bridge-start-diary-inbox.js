// 整函数搬出：startDiaryInbox（26 行，原 src/bridge.js L8002~L8027）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartDiaryInbox(deps) {
  const diaryInboxDir = deps.diaryInboxDir;
  const fs = deps.fs;
  const log = deps.log;
  const path = deps.path;
  const appendSceneDiary = deps.appendSceneDiary;
  const cfg = deps.cfg;

  function startDiaryInbox() {
    const dir = cfg.socialV2?.diaryInboxDir || diaryInboxDir();
    try { fs.mkdirSync(dir, { recursive: true }); } catch { /* 已存在或建不了，交给 tick 自己报 */ }
    const tick = () => {
      let names = [];
      try { names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return; }
      if (names.length) log(`[diary-inbox] 收到 ${names.length} 份兜底日记，开始写入`);
      for (const name of names) {
        const file = path.join(dir, name);
        try {
          const job = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
          const res = appendSceneDiary(job.scene, job.text, { date: job.date || undefined });
          if (!res.ok) throw new Error(res.error);
          fs.unlinkSync(file);
          log(`[diary-inbox] ${job.scene} ${res.date} 已写入（${res.bytes} 字节）`);
        } catch (error) {
          // 坏投递不重试，改名留档，免得每分钟刷日志
          try { fs.renameSync(file, `${file}.bad`); } catch { /* 忽略 */ }
          log(`[diary-inbox] ${name} 处理失败：${error?.message ?? error}`);
        }
      }
    };
    setInterval(tick, 60_000).unref?.();
    setTimeout(tick, 8_000).unref?.();
    log(`[diary-inbox] 投递箱已监听：${dir}`);
  }

  return startDiaryInbox;
}
