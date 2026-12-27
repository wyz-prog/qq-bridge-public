// 整函数搬出：buildClosingNudgeLine（16 行，原 src/bridge.js L3968~L3983）
// 函数体逐字保留（含全部历史注释），只把原本靠闭包捕获的东西改成显式注入。
// 注入前先确认：这些依赖里有没有在原函数里被「重新赋值」的（x = x....）。
// 有就不能按值传，必须改成就地更新或 get/set 成对注入，否则外部看到的是旧值。
import { venueOf } from './bridge-pure-utils-misc.js';

export function createBuildClosingNudgeLine(deps) {
  const pickRoastProbe = deps.pickRoastProbe;
  const detectClosing = deps.detectClosing;
  const buildClosingNudge = deps.buildClosingNudge;
  const log = deps.log;
  const cfg = deps.cfg;

  function buildClosingNudgeLine(key, st) {
    if (cfg.socialV2?.closing?.enabled === false) return '';
    if (!venueOf(key).isPrivate) return '';
    if (cfg.socialV2?.roast?.enabled !== false && pickRoastProbe(st.recentMessages, { lookback: Math.max(1, Math.min(30, Number(cfg.socialV2?.roast?.lookback) || 8)) })) return '';
    const last = [...(Array.isArray(st.recentMessages) ? st.recentMessages : [])]
      .filter((m) => m && !m.isSelf && String(m.sender ?? '') !== '我')
      .pop();
    if (!last) return '';
    // 太旧的收尾没意义：这次唤醒可能是别的原因触发的，翻两小时前的"晚安"属于记错账。
    if (Date.now() - Number(last.time || 0) > 2 * 60 * 60 * 1000) return '';
    const hit = detectClosing(String(last.text || last.plain || ''));
    if (!hit.explicit && !hit.soft) return '';
    const nudge = buildClosingNudge({ explicit: hit.explicit, soft: hit.soft, weak: hit.weak });
    if (nudge) log(`[收尾] ${key} 「${last.sender}」命中${hit.explicit ? '明确' : hit.weak ? '弱' : '软'}收尾（${hit.word}），注入 ${nudge.length} 字`);
    return nudge;
  }

  return buildClosingNudgeLine;
}
