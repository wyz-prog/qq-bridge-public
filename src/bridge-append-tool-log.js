// 整函数搬出：appendToolLog（37 行，原 src/bridge.js L17114~L17150）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createAppendToolLog(deps) {
  const log = deps.log;
  const redactSensitive = deps.redactSensitive;
  const appendToolLogFile = deps.appendToolLogFile;
  const setQzoneLastPostCache = deps.setQzoneLastPostCache;
  const redactSensitiveText = deps.redactSensitiveText;
  const atomicWriteJson = deps.atomicWriteJson;
  const QZONE_FILE = deps.QZONE_FILE;

  function appendToolLog(entry) {
    try {
      const safeEntry = { ...entry };
      if (typeof safeEntry.error === 'string') safeEntry.error = redactSensitiveText(safeEntry.error);
      if (typeof safeEntry.args === 'string') {
        let parsed = safeEntry.args;
        let parsedOk = false;
        for (let i = 0; i < 4; i++) {
          try {
            const next = JSON.parse(parsed);
            parsed = next;
            parsedOk = true;
            if (typeof next !== 'string') break;
          } catch {
            break;
          }
        }
        if (parsedOk) {
          safeEntry.args = JSON.stringify(redactSensitive(parsed));
        } else {
          safeEntry.args = redactSensitiveText(safeEntry.args);
        }
      }
      // 用内存计数上限的追加器：不再「append 完再读回整个文件数行数」——
      // 那个写法在 2000 行（约 650KB）时单次要 15ms，而每次工具调用要写两条。
      appendToolLogFile(`${JSON.stringify(safeEntry)}\n`);
      // 发说说就地记一笔时间戳：工具日志会滚动，这条得自己留住。
      if (String(safeEntry?.tool ?? '').includes('qq_post_qzone')) {
        try {
          atomicWriteJson(QZONE_FILE, { lastAt: Date.now(), at: new Date().toISOString() });
          setQzoneLastPostCache({ checkedAt: 0, ts: 0 });
        } catch { /* 记不下就算了，下次唤醒还会再提醒 */ }
      }
    } catch (error) {
      log('写入工具调用日志失败:', error?.message ?? error);
    }
  }

  return appendToolLog;
}
