/**
 * 驻留回合 / 沉睡前观察：给模型看的那三段文案（2026-12-13 从 bridge.js 搬出）。
 *
 * 为什么单独一层：这三段文字直接决定她的行为——多一个字都在花钱，少一句就
 * 可能让她「回一句就下班」或者「反复 wait 空转」。搬出来才能单测 + 进变异网，
 * 改文案时能立刻看见哪一条断言被踩。
 *
 * 纯函数约定：不读闭包 cfg、不取 Date.now()、不调用桥接内部函数，
 * 一切外部依赖（配置、预算、closingTools）都从入参进来。
 */
import { preSleepBlockReason } from '../presleep-gate.js';
import { preSleepWaitMs } from './social-wake-rules.js';

/**
 * 把「沉睡前观察」闸门的拦截原因翻译成给模型的行动指引。
 *
 * 原来无论什么原因都返回同一段话，模型只能靠猜——它会依次尝试换参数、加 allowSilent、
 * 拉长观察时长，看起来像「反复重试」，其实是拿不到可行动的信息。
 * 现在按 `preSleepBlockReason` 的结果分别指明：是压根没观察过，还是观察之后又发言了。
 */
export function describePreSleepBlock(st, key = '', { wake = {}, now = Date.now() } = {}) {
  const sends = Array.isArray(st?.sendTimes) ? st.sendTimes : [];
  const reason = preSleepBlockReason({
    now,
    lastIncomingAt: Number(st?.lastIncomingAt) || 0,
    preSleepWaitSatisfiedAt: Number(st?.preSleepWaitSatisfiedAt) || 0,
    preSleepWaitObservedAt: Number(st?.preSleepWaitObservedAt) || 0,
    lastSentAt: sends.length ? Number(sends[sends.length - 1]) || 0 : 0,
    waitMs: preSleepWaitMs(key, wake)
  });
  if (reason === 'never_observed') {
    return '原因：这一轮还没做过一次完整的沉睡前观察。做法：安静满一次观察窗口（桥接在计时，不用调等待工具）。'
      + '**观察期间如果有人发新消息、尤其是有人找你说话，就直接接话——那是该说话的时候，别为了收尾硬忍着不吭声**；'
      + '接完话之后，从你最后一句话算起再安静满观察窗口（或再完整观察一次）就能收尾。';
  }
  if (reason === 'spoke_after_observation') {
    return '原因：你做完观察之后又发了言，所以这次观察不能用来收尾——这是正常的，说明还在聊，不是你做错了。'
      + '做法：该接话就继续接话（有人找你就是该说）；想收尾时，从你最后一句话算起安静满观察窗口、或再完整观察一次即可。'
      + '**不要反复调用本工具试探，重试不会改变结果。**';
  }
  if (reason === 'unknown') {
    return '原因：观察已过期或状态异常。做法：重新做一次完整的沉睡前观察即可。';
  }
  return '';
}

/**
 * 【这一轮怎么算结束】——把驻留预算写进 prompt。
 *
 * 光在桥接里放行不够：她还得知道「现在不用急着收尾」。以前每轮结尾都在找
 * mark_read，闸门又拦她，于是整轮耗在「收尾试探 → 被拒 → wait」上。
 * 这段每轮都注入（动态段），把三档出口直接摆出来：安静够久 / 收满额度 / 醒够时长。
 *
 * @param {object} b 驻留预算（computeResidentBudget 的返回值），由调用方现算
 * @param {{closingTools?: (style?: string) => string}} deps 收尾工具提示语
 */
export function buildResidentLine(b, { closingTools = () => '' } = {}) {
  if (!b || !b.enabled) return '';
  const sec = (ms) => Math.max(1, Math.round(ms / 1000));
  const mins = (ms) => Math.max(1, Math.round(ms / 60000));
  // 2026-10-31 二改（老大：「软结束那套不要用了」）：这里原先第一条是「安静满沉睡前
  // 观察窗口」，那是软的——要她先 wait 等满一个窗口来确认没人说话，热群里永远凑不满，
  // 回合吊着不结束，任务照样堆。现在四条全是硬阈值，到量就收，不再有任何「等确认」。
  const reasons = [`沉默满 ${sec(b.idleMs)} 秒没人说话`];
  if (Number.isFinite(b.maxSent)) reasons.push(`本轮回满 ${b.maxSent} 条（已回 ${b.sent} 条）`);
  if (Number.isFinite(b.maxIncoming)) reasons.push(`本轮消息收满 ${b.maxIncoming} 条（现在 ${b.incoming} 条）`);
  if (Number.isFinite(b.maxMs)) reasons.push(`醒够 ${mins(b.maxMs)} 分钟`);
  if (Number.isFinite(b.hardMaxMs)) reasons.push(`本轮已待满 ${mins(b.hardMaxMs)} 分钟（兜底防挂死）`);
  // 2026-10-31：四维预算都给了明确的值，让她看到「还有余量」——
  // 既不「回两三条就找 mark_read 急着下班」，也不会因为凑不满安静窗口而收不了尾。
  const capLine = Number.isFinite(b.maxSent)
    ? `额度还很宽（本轮最多能回 ${b.maxSent} 条，还能回 ${Math.max(0, b.maxSent - b.sent)} 条），聊得正热就别急着收尾。`
    : '**没有条数上限，也没有时长上限**：只要还在有人说话，就一直待着接着回。';
  const state = b.canClose
    ? `本轮可以收尾了（${b.hardHit ? '到兜底时间了' : b.sentHit ? `本轮回满 ${b.maxSent} 条了` : b.timeHit ? '醒够时间了' : b.quotaHit ? '消息收满了' : '没人说话了'}）。`
    : '现在还没到收尾的时候：发完这一条，有新话就接着接。';
  // 顺序必须写死：**先发后等**。实测她读到这段会理解成「先去 wait」，于是一句话拖成三分钟
  // （14:05:21 唤醒 → 14:08:46 才发出，中间全在 wait），群里 60 条就这么过去了。
  return `【这一轮怎么算结束】一次唤醒可以连着说好几轮，不是回一句就下班。顺序是：先看快照 → 想接就立刻发。**别一醒来就先去等**，那会把一句话拖成好几分钟。${capLine}${state}收尾条件（**满足任意一条就够，全是硬条件，不用再等谁确认**）：${reasons.join('、')}。到量就直接收尾，别为了「再看看有没有人说话」拖着不睡——那会让任务一直堆着。收尾用 ${closingTools('withConfig')}。\n\n`;
}

/**
 * 【沉睡前强制等待】整段（软结束关闭时返回空串，一个字都不占）。
 * 原文一字未改；只把 cfg 开关、窗口毫秒、closingTools 变成入参。
 */
export function buildPreSleepLine({ preSleepMs, enabled = true, closingTools = () => '' } = {}) {
  if (!enabled) return '';
  return `【沉睡前强制等待】这是决定潜水收尾时的步骤，不是首回复的前置条件。除非对方明确说“不聊了/晚安/下了/拜拜”等结束语，否则每次想潜水前，先安静满一次观察窗口（${Math.round(preSleepMs / 60000)} 分钟，桥接在计时）；回复前的短暂静默不能代替这次完整观察。若这段时间内没人说话，就算观察完成，可以收尾沉睡；若期间有人发新消息，先看上面快照——**有人找你说话就直接接话，别为了收尾忍着不吭声**（接话不是做错，观察作废是正常的，想睡时再等一次就行）；判断确实不需要你参与，就可以直接沉睡。若你选择参与回复，则下次想睡时需要重新安静满观察窗口：从你最后一句话算起安静满窗口，两条路都行。【不要靠猜】：闸门状态由桥接判定——满足收尾条件就直接收尾（${closingTools()}）；不满足时会报出本轮安静进度、已收/已回条数，按它说的继续待着或接话即可，到量后会自己满足；别为了凑时长反复空转（更短的静默不算观察，只会白耗一轮）。\n\n`;
}