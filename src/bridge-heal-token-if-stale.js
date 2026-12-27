// 整函数搬出：healTokenIfStale（16 行，原 src/bridge.js L16866~L16881）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createHealTokenIfStale(deps) {
  const resolveOneBotAuth = deps.resolveOneBotAuth;
  const log = deps.log;
  const applyHealedTokens = deps.applyHealedTokens;
  const getTokenHealAt = deps.getTokenHealAt;
  const setTokenHealAt = deps.setTokenHealAt;
  const cfg = deps.cfg;

  async function healTokenIfStale(reason) {
    const now = Date.now();
    if (now - getTokenHealAt() < 10000) return;   // 节流：close 事件会连续触发
    setTokenHealAt(now);
    try {
      const r = await resolveOneBotAuth({ cfg, timeoutMs: 4000 });
      if (!r.ok) {
        log(`⚠️ token 自愈失败（${reason}）：${r.error}`);
        return;
      }
      await applyHealedTokens(r);
      log(`   自愈完成：账号 ${r.self?.user_id ?? '?'}（${reason}）`);
    } catch (error) {
      log(`⚠️ token 自愈异常：${error?.message ?? error}`);
    }
  }

  return healTokenIfStale;
}
