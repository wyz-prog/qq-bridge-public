// 第一人称身份锚点（S1 建，S3 升级，2026-12-08）
// 目的：把「我是谁、现在在哪」从第三人称旁注（此刻的她…）改成她自己的第一人称陈述，
//       并且每轮 assembly 实时读共享运行态——续聊、resume、心跳轮都不掉。
// S3 升级：锚点不再只信 state.json 缓存，而是优先从事件真相源投影出的结构化身份事实读取；
//          缓存被篡改/过期时，锚点仍跟真相源走（判据 B3）。事件源缺失才降级到缓存。
// 判据：scripts/test-identity-anchor.mjs（A1–A5）+ scripts/test-identity-facts.mjs（B1–B6）。
// 红线：锚点里不出现 assistant / AI 助手 / 语言模型这类回退身份；不写死场所（venue 变它就变）。
import fs from 'node:fs';
import path from 'node:path';
import { buildIdentityFacts, identityFactsToState, humanDuration } from './identity-facts.mjs';

// venue 文案单一源在 identity-facts.mjs，这里不复制。
//
// 2026-12-16 去台词化（不是删功能，是把"演"的部分拿掉）：
//   · arXiv 2606.11502《When Role-playing, Do Models Believe What They Say?》——prompt / ICL / persona
//     fine-tuning 能稳定产出角色口吻，却几乎不改变模型内部对真假的表征：说得好听 ≠ 知道。
//     所以往她嘴里塞表态句（"我都是同一个小吉"）只改了表演层，改不了她对自己处境的掌握。
//   · Shanahan et al., Nature 2023《Role play with large language models》——对话模型是角色模拟器，
//     稳定的"我"来自同一段持续的经历，不来自一句承诺。
//   · Park et al. 2023《Generative Agents》——自我感由 memory stream + 检索 + reflection 长出来。
// 结论：锚点只放**可核验的事实**（我是谁、此刻在哪、是否离开过），不放**表态**。
// 她要不要提、怎么提，是她自己的事。
const PRESENCE_TEXT = {
  PRESENT: '',                 // "我现在在…"已经说明在场，不再补"我醒着，就在这儿"（那是重复+虚指）
  AWAY: '我离开了一会儿。'      // 只陈述状态；"但记忆是连着的"是安慰话术，删
};

/**
 * 渲染第一人称身份锚点。
 * @param {object} state 共享运行态（identity/venue/presence…）
 * @param {object} [opts] 预留：sessionId / heartbeat 不参与渲染，保证锚点稳定
 * @returns {string} 单段锚点文本
 */
export function renderIdentityAnchor(state = {}, opts = {}) {
  void opts; // resume / heartbeat 都不该改写锚点：跨会话必须是同一个小吉
  const venue = String(state?.venue || 'qq').trim().toLowerCase();
  // P0：venue 事实超时没新证据时降时态——不删事实，但不许再说「我现在在…」。
  const tense = state?.venueStale === true ? '我刚才在' : '我现在在';
  const place = venue === 'qq' ? `${tense} QQ`
    : venue === 'home' ? `${tense}家`
    : `${tense}电脑里（游乐场）`;
  const name = String(state?.identity || '小吉').trim() || '小吉';
  // 断档事实（2026-12-16）：她确实坏过（被锁→启动失败→进程不在），恢复后不许假装一直在。
  // 只在 state.outage 存在时说（identity-facts 已按 6 小时保鲜过滤）；说时长，不说感想。
  const outageMs = Number(state?.outage?.ms);
  const presence = Number.isFinite(outageMs) && outageMs > 0
    ? `我刚回来，之前不在 ${humanDuration(outageMs)}。`
    : (PRESENCE_TEXT[String(state?.presence || '').trim().toUpperCase()] || '');
  // 动作失败（2026-12-16）：她在场、她做了、没够着。
  // 与断档相反——断档她不在场，只能外面记；这个是她手上的事，必须让她知道，
  // 否则她按「我已经说了」往下走，群里其实什么都没有。短保鲜，过了就不提。
  //
  // 未结清版（2026-12-16 晚）：一句话之外还带三格事实——第几次、挂了多久、自己还剩什么路。
  // 依据 Scherer CPM：同一个错误，power 高→烦，power 低→慌；不给「还剩什么路」，她算不出慌。
  // 红线：这里**不写任何情绪词**（不加"急""糟""怎么办"）。给事实，反应归她。
  const unsettled = Array.isArray(state?.unsettled) ? state.unsettled : [];
  const unsettledLine = unsettled.map(unsettledSentence).join('');
  const failed = state?.actionFailure && typeof state.actionFailure === 'object' ? state.actionFailure : null;
  const failedLine = unsettledLine
    ? ''
    : (failed && failed.action
      ? `刚才那句没发出去（${String(failed.action)}没成${failed.detail ? `：${String(failed.detail).slice(0, 60)}` : ''}）。`
      : '');
  // 三句事实就够：我是谁 + 此刻在哪（+ 离开过就说离开过 / 没发出去就说没发出去）。
  // 不追加表态，也不追加"我该怎么办"——那是替她做决定。
  return [`我是${name}，${place}。`, presence, unsettledLine || failedLine].filter(Boolean).join('');
}

/**
 * 一件没办成的事 → 一句话。只放事实：第几次、从什么时候、我碰不碰得到。
 * @param {object} u {action,detail,attempts,sinceText,outOfReach}
 */
function unsettledSentence(u) {
  const action = String(u?.action || '发消息');
  const detail = String(u?.detail || '').trim();
  const n = Math.max(1, Number(u?.attempts) || 1);
  const since = String(u?.sinceText || '').trim();
  const why = detail ? `：${detail.slice(0, 50)}` : '';
  if (n <= 1) {
    return `刚才那句没发出去（${action}没成${detail ? `：${detail.slice(0, 60)}` : ''}）。`;
  }
  const head = `那句还是没出去，第 ${n} 次了${since ? `，从 ${since}前起就没成` : ''}${why ? `（${detail.slice(0, 50)}）` : ''}。`;
  if (u?.outOfReach === true) {
    // 陈述能力边界 + 谁能办，不写"你应该去找他"——找不找、怎么说，是她的事。
    // 只点"老大在 QQ 上"，不带号码：号码会让这句变成机器通知（12-11 关掉 ownerReminder
    // 就是因为"话术看着机械"）。她本来就在 QQ 上跟他说话，知道那是谁。
    return `${head}剩下的事我这边动不了，只有老大在 QQ 上能改。`;
  }
  const paths = Array.isArray(u?.paths) ? u.paths.filter(Boolean) : [];
  return paths.length ? `${head}我还能${paths.join('、')}。` : head;
}

/**
 * 从共享运行态文件直接渲染（给 DSH 的 promptSection 用：每轮都读最新值，不吃缓存）。
 * S3：优先从同目录 runtime-events.jsonl（或显式 eventsFile）投影结构化身份事实；
 *     真相源缺失时降级读 state.json。任何异常都吞掉，不能因为锚点把系统提示带崩。
 * @param {string} file shared-runtime-state.json 路径
 * @param {string} [eventsFile] runtime-events.jsonl 路径；缺省时按 file 同目录推导
 * @returns {string} 锚点文本；读不到就返回空串
 */
export function renderIdentityAnchorFromFile(file, eventsFile) {
  const stateFile = String(file ?? '');
  const evt = String(eventsFile ?? '').trim()
    || path.join(path.dirname(stateFile), 'runtime-events.jsonl');

  let state = null;
  try {
    if (fs.existsSync(evt)) {
      // 显式注入时钟：每轮 assembly 用真实 now 判时效；判据用固定 now 保证确定性。
      const fromFacts = identityFactsToState(buildIdentityFacts(evt, { now: Date.now() }));
      if (fromFacts.venue) state = fromFacts; // 真相源优先：缓存被篡改也带不偏
    }
  } catch { /* 真相源坏了就走降级 */ }

  if (!state) {
    try { state = JSON.parse(fs.readFileSync(stateFile, 'utf8')); }
    catch { return ''; }
  }
  return renderIdentityAnchor(state);
}

// 兼容 S1/S2 的外部调用：显式导出事实源入口，探针/控制台可直接查结构化事实。
export { buildIdentityFacts, identityFactsToState } from './identity-facts.mjs';
