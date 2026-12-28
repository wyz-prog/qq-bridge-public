// 整函数搬出：scheduleMemeIndexRebuild（20 行，原 src/bridge.js L4156~L4175）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import fsDefault from 'node:fs';

export function createScheduleMemeIndexRebuild(deps) {
  const path = deps.path;
  const execFile = deps.execFile;
  const fs = deps.fs || fsDefault; // deps.fs 可注入（测试/替身）；不传时用真 fs，别因没注入就炸
  const log = deps.log;
  const setMemeRebuildTimer = deps.setMemeRebuildTimer;
  const setMemeIndexCache = deps.setMemeIndexCache;
  const setMemeIndexMtime = deps.setMemeIndexMtime;
  const ROOT = deps.ROOT;

  const getMemeRebuildTimer = deps.getMemeRebuildTimer;
  function scheduleMemeIndexRebuild() {
    if (getMemeRebuildTimer()) clearTimeout(getMemeRebuildTimer());
    setMemeRebuildTimer(setTimeout(() => {
      setMemeRebuildTimer(null);
      const script = path.join(ROOT, 'scripts', 'build-meme-index.mjs');
      // 2026-12-20：干净检出/测试沙箱里 ROOT 可能是临时目录，脚本不在时直接跳过，
      // 否则每轮定时器都起一个必然 MODULE_NOT_FOUND 的 node 子进程（刷噪声、白烧 CPU）。
      if (!fs.existsSync(script)) { log('[meme] 跳过：ROOT 下没有 scripts/build-meme-index.mjs'); return; }
      // windowsHide 必须显式给：桥接自己是以 detached 方式起的（DETACHED_PROCESS，
      // 没有控制台），子进程若不带 CREATE_NO_WINDOW，Windows 会为它新开一个**可见**
      // 控制台窗口 —— 正是 2026-11-03 用户反馈的「黑窗一闪」同源问题。
      execFile(process.execPath, [script], { cwd: ROOT, timeout: 300000, windowsHide: true }, (error, stdout) => {
        if (error) {
          log(`[meme] 索引全量重建失败：${error.message}`);
          return;
        }
        setMemeIndexCache(null);
        setMemeIndexMtime(0);
        log(`[meme] 索引已全量重建：${String(stdout || '').split('\n')[0]}`);
      });
    }, 30000));
    if (getMemeRebuildTimer()?.unref) getMemeRebuildTimer().unref();
  }

  return scheduleMemeIndexRebuild;
}
