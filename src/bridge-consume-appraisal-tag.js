// 整函数搬出：consumeAppraisalTag（41 行，原 src/bridge.js L11440~L11480）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
export function createConsumeAppraisalTag(deps) {
  const parseAppraisalTag = deps.parseAppraisalTag;
  const log = deps.log;
  const resolveDispositionConfig = deps.resolveDispositionConfig;
  const applyEmotionEvents = deps.applyEmotionEvents;
  const captureTasteFromSelfText = deps.captureTasteFromSelfText;
  const peopleEmotion = deps.peopleEmotion;
  const cfg = deps.cfg;
  const STATE_DIR = deps.STATE_DIR;

  function consumeAppraisalTag(key, text) {
    const raw = String(text ?? '');
    // 2026-11-27：顺手让她自己的话长出好恶/兴趣。
    // 为什么挂这里而不是每条发送路径各写一遍：所有她自己的话（一代直发、二代 burst）
    // 都要过这一道，而且这是"已经确定是出站正文"的最后位置，系统提示很少带第一人称表态。
    captureTasteFromSelfText(key, raw);
    try {
      const parsed = parseAppraisalTag(raw);
      if (!parsed.items.length) return parsed.text;
      const [kind, id] = String(key).split(':');
      const isGroup = kind === 'group';
      const qq = isGroup ? '' : String(id || '');
      const r = peopleEmotion.recordAppraisal({
        qq,
        conv: key,
        items: parsed.items,
        cause: parsed.cause,
        isOwner: !isGroup && String(id || '') === String(cfg.ownerQQ || ''),
        isGroup,
        // 她能发出这句回复，说明她已经把对方的话当成冲自己说的了。
        directedAtSelf: true
      });
      const applied = r?.applied || {};
      if (Object.keys(applied).length) {
        log(`[情绪·自评] ${key} ${Object.entries(applied).map(([k, v]) => `${k}${v > 0 ? '+' : ''}${v}`).join(' ')}｜${parsed.cause || '未写原因'}`);
        // 和入站事件同一条沉淀路径：反复的自评会慢慢改性情四轴。
        try {
          const dcfg = resolveDispositionConfig(cfg);
          applyEmotionEvents(STATE_DIR, [r.entry || { type: 'appraisal', delta: applied }], { dcfg, at: Date.now() });
        } catch (err) {
          log('[性情] 自评沉淀失败（不影响发送）：' + String(err?.message ?? err));
        }
      }
      // 整条回复只有标记时不能发空消息。
      return String(parsed.text).trim() ? parsed.text : '……';
    } catch (err) {
      log(`[情绪·自评] 解析失败（不影响发送）：${err?.message ?? err}`);
      // 失败也要保证标记不外泄。
      return raw.replace(/\[\[feel:[^\s\[\]]*/gi, '');
    }
  }

  return consumeAppraisalTag;
}
