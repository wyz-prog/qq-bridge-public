// 整函数搬出：cleanOutbound（30 行，原 src/bridge.js L10747~L10776）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createCleanOutbound(deps) {
  const sanitizeOutbound = deps.sanitizeOutbound;
  const log = deps.log;
  const describeHits = deps.describeHits;
  const noteOutboundAudit = deps.noteOutboundAudit;
  const stripMetaNarrationLines = deps.stripMetaNarrationLines;
  const outboundOptions = deps.outboundOptions;
  const appendActivity = deps.appendActivity;

  function cleanOutbound(key, rawText) {
    const guard = outboundOptions();
    const raw = String(rawText ?? '');
    if (!guard.enabled) return { ok: true, text: raw };
    const r = sanitizeOutbound(raw, guard);
    if (r.changed) {
      log(`[出站净化] ${key} 去掉了 ${describeHits(r.hits)}`);
      noteOutboundAudit(key, r.hits);
    }
    if (r.blocked) {
      const hitDetails = describeHits(r.hits) || '未识别的敏感内容';
      log(`⚠️ 出站拦截 (${key})：净化后仍疑似敏感（${hitDetails}），这条不发`);
      appendActivity(`${key} 出站文本净化后仍疑似敏感，已拦截：${hitDetails}`);
      return { ok: false, error: `这条里有一段我处理不掉的敏感内容（${hitDetails}），换个说法再发` };
    }
    // 幕后话硬闸（2026-11-05）：NO_META_NARRATION 只是提示词约束，模型仍会把
    // 「没有新消息 / 我继续待着」以及 DSH 分析过程标记当正文发出来。这里按行摘掉；
    // 整条只剩幕后话时安静不发（也不给对方发系统告警）。串门叙事不受影响。
    const meta = stripMetaNarrationLines(r.text);
    if (meta.removed) {
      log(`[出站净化] ${key} 摘掉 ${meta.removed} 行幕后自述/分析过程`);
      appendActivity(`${key} 出站幕后自述已过滤 ${meta.removed} 行`);
    }
    if (meta.dispatchRemoved) log(`[出站净化] ${key} 混合文本按句摘掉 ${meta.dispatchRemoved} 句调度自述，保留人话`);
    // 2026-11-06：把命中类别写进日志，下次现场打回能直接定位是哪一类判据，
    // 不用再靠「看原文猜正则」。纯诊断，不改判定结果。
    if (meta.monoKind) log(`[出站净化] ${key} 整段判定为内部独白（${meta.monoKind}），安静不发`);
    if (!meta.text) return { ok: false, error: '这条只是在报告后台动作，没有要说给对方的话' };
    return { ok: true, text: meta.text };
  }

  return cleanOutbound;
}
