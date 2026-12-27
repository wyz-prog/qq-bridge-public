// 整函数搬出：logSessionPickShadow（15 行，原 src/bridge.js L12164~L12178）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createLogSessionPickShadow(deps) {
  const fs = deps.fs;
  const path = deps.path;
  const cfg = deps.cfg;
  const STATE_DIR = deps.STATE_DIR;

  function logSessionPickShadow(tier, key) {
    try {
      if (String(cfg?.dsh?.gateway?.sessionShadow ?? 'on') === 'off') return;
      const alias = String(key || '').split(':')[0] || 'chat';
      const rec = {
        at: new Date().toISOString(),
        source: 'session',
        alias,
        pick: String(tier || ''),
        smart: String(cfg?.dsh?.gateway?.smartOrder || 'shadow'),
      };
      fs.mkdirSync(STATE_DIR, { recursive: true });
      fs.appendFileSync(path.join(STATE_DIR, 'gateway-decisions.jsonl'), JSON.stringify(rec) + '\n', 'utf8');
    } catch { /* 观测失败不影响投递 */ }
  }

  return logSessionPickShadow;
}
