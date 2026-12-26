// 整函数搬出：startTraeKeepalive（12 行，原 src/bridge.js L7449~L7460）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createStartTraeKeepalive(deps) {
  const execFile = deps.execFile;
  const log = deps.log;
  const getTraeKeepaliveTimer = deps.getTraeKeepaliveTimer;
  const setTraeKeepaliveTimer = deps.setTraeKeepaliveTimer;

  function startTraeKeepalive() {
    if (getTraeKeepaliveTimer()) return;
    const run = () => {
      execFile(process.execPath, ['D:/TraeAccounts/keepalive.mjs'], { timeout: 60_000, windowsHide: true }, (err, stdout) => {
        const line = String(stdout || '').trim().split('\n').filter(Boolean).pop() || '';
        if (err || !line) log(`[trae-keepalive] 失败：${String(err?.message || '无输出').slice(0, 120)}`);
        else log(`[trae-keepalive] ${line.slice(0, 180)}`);
      });
    };
    setTimeout(run, 90_000);
    setTraeKeepaliveTimer(setInterval(run, 4 * 3600_000));
  }

  return startTraeKeepalive;
}
