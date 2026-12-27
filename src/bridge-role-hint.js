// 整函数搬出：roleHintForTurn（63 行，原 src/bridge.js L19344~L19406）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createRoleHintForTurn(deps) {
  const crypto = deps.crypto;
  const log = deps.log;
  const rolePointerText = deps.rolePointerText;
  const currentRoleHintV2 = deps.currentRoleHintV2;
  const currentRoleHint = deps.currentRoleHint;
  const cfg = deps.cfg;

  // 这些是 main 闭包里的 let（会被热重载/运行期整体重新赋值），按值注入会拿到旧对象，一律走 getter。
  const getState = deps.getState;
  // 这些是 main 闭包里的 let（会被热重载或运行期整体重赋值），按值注入会拿到旧对象，一律走 get/set。
  const getRoleTurnMemo = deps.getRoleTurnMemo;
  const setRoleTurnMemo = deps.setRoleTurnMemo;
  const readRoleInjectLedger = deps.readRoleInjectLedger;
  const ROLE_FULL_REFRESH_ROUNDS_DEFAULT = deps.ROLE_FULL_REFRESH_ROUNDS_DEFAULT;
  const saveRoleInjectLedger = deps.saveRoleInjectLedger;

  function roleHintForTurn(key, mode = 'v1') {
    const memoNow = Date.now();
    const memoKey = `${mode}:${key}`;
    if (getRoleTurnMemo().key === memoKey && memoNow - getRoleTurnMemo().at < 1000) return getRoleTurnMemo().text;
    // 二代走 currentRoleHintV2()（多一道一代指令行过滤），一代走 currentRoleHint()。
    // 两者不能混用：v1 的文本喂给二代会把一代状态机指令带进工具协议。
    const build = (opts) => (mode === 'v2' ? currentRoleHintV2(opts) : currentRoleHint(opts));
    // full 恒为「含〔按需〕小节」的全文：hash 身份一旦掺进按需裁剪，
    // 每轮 hash 都在变，账本会把每一轮都判成「人设已更新」，节流直接失效。
    const full = build({ includeOnDemand: true });
    if (!full) return '';
    // 逃生口：配置里能一键退回「每轮全量」，出问题不必改代码。
    if (cfg?.socialV2?.roleInjectIncremental === false) {
      setRoleTurnMemo({ key: memoKey, at: memoNow, text: full });
      return full;
    }
    const remember = (text) => { setRoleTurnMemo({ key: memoKey, at: memoNow, text }); return text; };
    try {
      const ledger = readRoleInjectLedger();
      // 账本按「模式 + 会话」分桶：同一个 key 在一代/二代两种提示词下是两份不同的全文，
      // 共用一个 hash 会让切模式那轮误判成「人设已更新」以外的情况。
      const lk = memoKey;
      const rec = ledger[lk];
      const hash = crypto.createHash('sha1').update(full).digest('hex').slice(0, 16);
      const sid = String(getState().sessions?.[key] ?? '');
      const prevSid = String(rec?.sessionId ?? '');
      const maxRounds = Math.max(1, Math.min(60,
        Math.round(Number(cfg?.socialV2?.roleFullRefreshRounds)) || ROLE_FULL_REFRESH_ROUNDS_DEFAULT));
      const prevRound = Number(rec?.round) || 0;
      // '' ↔ 真实 sid 也算换了会话（宁可多发一次全量）：首条消息投递前映射还是空的，
      // 那一轮的全量很可能没进历史（消息被退场/沉默吞掉），下一次必须有兜底。
      const sidChanged = prevSid !== sid;
      let why = '';
      if (!rec) why = '首次';
      else if (rec.hash !== hash) why = '人设已更新';
      else if (sidChanged) why = '会话已更换';
      else if (rec.dirty === true) why = '压缩后重发';
      else if (prevRound >= maxRounds) why = `定期兜底（已省 ${prevRound} 轮）`;
      if (why) {
        // 〔按需〕小节只在「建立基线（首次）」和「人设真改过」这两种轮次发：
        // 前者要她第一次就见过完整人格，后者要她看到新版。
        // 换会话 / 压缩后重发 / 定期兜底只补骨架——那三种场景要的是"红线别丢"，
        // 不是重读状态描写和备用样例；要看全文她会主动调 qq_get_prompt。
        const baseline = why === '首次' || why === '人设已更新';
        const inject = baseline ? full : build({ includeOnDemand: false });
        ledger[lk] = {
          hash, round: 1, sessionId: sid || prevSid, dirty: false,
          at: Date.now(), fullChars: full.length,
        };
        saveRoleInjectLedger();
        log(`[role-inject] ${lk} ${baseline ? '全量' : '骨架'}人设 ${inject.length} 字（${why}）`);
        return remember(inject);
      }
      ledger[lk] = { ...rec, round: prevRound + 1, sessionId: sid || prevSid, at: Date.now(), fullChars: full.length };
      saveRoleInjectLedger();
      log(`[role-inject] ${lk} 第 ${prevRound + 1} 轮沿用上文人设，省 ${full.length} 字`);
      return remember(rolePointerText());
    } catch (error) {
      // 记账/判定出问题一律退回全量：少省一次钱，好过她忘了自己是谁。
      log(`[role-inject] 判定失败，退回全量：${error?.message ?? error}`);
      return remember(full);
    }
  }

  return roleHintForTurn;
}
