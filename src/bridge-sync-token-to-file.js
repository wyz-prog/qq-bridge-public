// 整函数搬出：syncTokenToFile（9 行，原 src/bridge.js L16226~L16234）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createSyncTokenToFile(deps) {
  const resolveProvider = deps.resolveProvider;
  const persistToken = deps.persistToken;
  const path = deps.path;
  const log = deps.log;
  const cfg = deps.cfg;
  const ROOT = deps.ROOT;

  async function syncTokenToFile() {
    if (resolveProvider(cfg) !== 'snowluma') return; // generic 静态 token，无需写回 snowluma 配置
    try {
      const r = persistToken(path.join(ROOT, 'config.json'), cfg.snowluma.accessToken ?? '');
      // 只记「已写回」，不打印 token 片段：日志会被贴进 issue / 截图，
      // 前 4 个字符同样是凭据的一部分（CWE-532，见 PR #13）。
      if (r.updated) log('🔄 已把当前 token 写回 config.json');
    } catch {}
  }

  return syncTokenToFile;
}
