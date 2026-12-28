// 整函数搬出：scheduleDiaryAudit（18 行，原 src/bridge.js L7739~L7756）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createScheduleDiaryAudit(deps) {
  const readSceneDay = deps.readSceneDay;
  const log = deps.log;
  const buildDiaryAuditPrompt = deps.buildDiaryAuditPrompt;
  const buildDayMaterial = deps.buildDayMaterial;
  const collectDiaryQuotes = deps.collectDiaryQuotes;
  const deliverPrompt = deps.deliverPrompt;
  const cfg = deps.cfg;
  const DIARY_AUDIT_AFTER_MS = deps.DIARY_AUDIT_AFTER_MS;

  function scheduleDiaryAudit({ pick, day, candidates, beforeLen }) {
    if (cfg.socialV2?.diaryNight?.audit === false) return;
    const reviewer = candidates.find((c) => c.key !== pick)?.key || pick;
    const timer = setTimeout(() => {
      let diaryText = '';
      try { diaryText = readSceneDay('home', day); } catch { /* 读不到就不审 */ }
      if (!diaryText.trim() || diaryText.length <= beforeLen) {
        log(`[diary-audit] ${day} 这一页没变长（她跳过了或没写），今晚不审`);
        return;
      }
      deliverPrompt(reviewer, buildDiaryAuditPrompt(day, diaryText,
        buildDayMaterial(day, { focusQuotes: collectDiaryQuotes(diaryText, day) })), { silent: true })
        .then((r) => log(`[diary-audit] ${day} 由 ${reviewer} 核对（写手 ${pick}）：${r?.ok ? '已投递' : '未投递'}${r?.error ? `（${r.error}）` : ''}`))
        .catch((error) => log(`[diary-audit] ${day} 核对投递失败：${error?.message ?? error}`));
    }, DIARY_AUDIT_AFTER_MS);
    timer.unref?.();
    log(`[diary-audit] ${day} 已排核对：${Math.round(DIARY_AUDIT_AFTER_MS / 60000)} 分钟后由 ${reviewer} 审 ${pick} 写的那页`);
  }

  return scheduleDiaryAudit;
}
