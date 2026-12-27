#!/usr/bin/env node
// test-wake-gate.mjs — 唤醒状态闸门的回归测试（2026-10-30）
//
// 为什么用「从源码截函数 + vm 造桩」这种别扭写法：
// evaluateWakeTriggerV2 是 bridge.js 里 main() 的闭包内函数，harness 拿不到它
// （`bridgeHarness()` 的返回里只有 buildWakePromptV2 / sendWakePromptV2 这类外层入口）。
// 为了不为了测试去改生产代码的导出面，这里直接从源码把函数体抠出来，配上最小桩跑。
// 好处是：桩由测试自己控制，能精确模拟「困 / 不困 / 拿不到 QQ」三种状态。
//
// 断言重点（这是本轮改动的全部行为契约）：
//   1. 泛称点名（keywords：大肥鱼/鲸鱼）与裸昵称，困了可以跳过；
//   2. @、引用、手打「@昵称」无论如何都放行 —— 那是明确的指向动作；
//   3. 被拦之后**必须继续往下判断**，否则"困了连别人问话都不回"，过头；
//   4. 拿不到说话人 QQ 就不拦（宁可多说一句，也别因为查不到人就不理人）；
//   5. 同一条消息只判定一次、只打一条日志（不刷屏）。
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
// 2026-11-20：evaluateWakeTriggerV2 的 anyMessage / probability 两支改由评分器裁决，
// 从源码截取函数体时它引用的 decideWakeV2 也要一起截进来，否则 ReferenceError 假红。
import * as wakeScore from '../src/wake/wake-score.js';
import { isDeepSleep, shouldSuppressWake } from '../src/deep-sleep-lib.js';
import { bridgeSource } from './lib/bridge-source.mjs';

// eslint-disable-next-line no-unused-vars
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
const failures = [];
function check(name, cond, detail = '') {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; failures.push(name); console.log(`  ✗ ${name}${detail ? `  ← ${detail}` : ''}`); }
}

// ── 从 bridge.js 抠出 evaluateWakeTriggerV2 的函数体 ──────────────────────
function extractFn(source, name) {
  const lines = source.split('\n');
  // 【2026-12-19】拆分后函数已搬到独立模块（src/bridge-repeat-wake.js），是顶层声明、0 缩进；
  // 旧正则写死「2 空格缩进」（bridge.js main() 闭包内的形态）→ 永远找不到。
  const start = lines.findIndex((l) => new RegExp(`^\\s*function ${name}\\(`).test(l));
  if (start < 0) throw new Error(`没找到函数 ${name}`);
  let depth = 0;
  let began = false;
  for (let i = start; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === '{') { depth++; began = true; }
      else if (ch === '}') { depth--; }
    }
    if (began && depth === 0) return lines.slice(start, i + 1).join('\n');
  }
  throw new Error(`函数 ${name} 的花括号没有闭合`);
}

const bridgeSrc = bridgeSource();
const fnText = extractFn(bridgeSrc, 'evaluateWakeTriggerV2');
const scoreFnText = extractFn(bridgeSrc, 'decideWakeV2');

// ── 搭一个最小的运行环境 ──────────────────────────────────────────────────
// 用可变对象承载「此刻情绪」，测试里改 state.reluctant 就能切换困/不困。
const state = { reluctant: false, reason: '已经很困了', calls: [] };
const logs = [];

const sandbox = {
  selfNickname: '小吉',
  peopleEmotion: {
    reluctance({ qq }) {
      state.calls.push(qq);
      return { reluctant: state.reluctant, level: state.reluctant ? 0.6 : 0, reason: state.reason, causes: [] };
    }
  },
  log: (m) => logs.push(m),
  wakeThrottle: () => ({ anyMessageFactor: 1, probabilityFactor: 1 }),
  groupBudgetOf: () => ({ tier: 'normal' }),
  // 只把「在吗 / 你在不在」当提问；"今天好安静"不算问话
  isDirectedAtAi: (t) => /在吗|在不在|你在么/.test(String(t ?? '')),
  // 2026-10-31 源码新增语音唤醒判定（tr.voice !== false && hasVoiceSegment(event)）。
  // 本测试从源码截取函数体在 vm 里跑，源码新引用的模块必须同步补桩，否则假红灯
  // （ReferenceError: hasVoiceSegment is not defined）—— 与 audit-bridge-harness 同一坑。
  hasVoiceSegment: (event) => Array.isArray(event?.message)
    && event.message.some((s) => String(s?.type ?? '').toLowerCase() === 'record'),
  // 2026-11-03 源码在唤醒判定开头加了「群禁言状态刷新」（TTL 60s），vm 里跑函数体
  // 必须同步补桩，否则整组假红灯：ReferenceError: refreshGroupMuteV2 is not defined。
  refreshGroupMuteV2: async () => null,
  // 2026-12-05 源码 evaluateWakeTriggerV2 新增引用 fatigueTierV2（疲劳分级闸门）。
  // 从 bridge.js:31047 同步真实实现，cfg 取 sandbox 桩里的 socialV2.wake。
  fatigueTierV2: (key, st) => {
    const fatigue = Number(st?.emotionFatigue) || 0;
    const wCfg = globalThis.cfg?.socialV2?.wake ?? {};
    if (!String(key ?? '').startsWith('group:')) return { fatigue, tier: 'private', prob: 1, cooldown: 1, hint: '' };
    if (fatigue >= Number(wCfg.autoSleepFatigue ?? 78)) return { fatigue, tier: 'sleep', prob: 0, cooldown: 1, hint: '（撑不住了：只给最短一句，别展开）' };
    if (fatigue >= Number(wCfg.autoDrowsyFatigue ?? 55)) return { fatigue, tier: 'drowsy', prob: Number(wCfg.drowsyProbabilityScale ?? 0.2), cooldown: Number(wCfg.drowsyCooldownScale ?? 3), hint: '（打盹：话短、别硬逗人，被点名才接）' };
    if (fatigue >= Number(wCfg.autoTiredFatigue ?? 35)) return { fatigue, tier: 'tired', prob: Number(wCfg.tiredProbabilityScale ?? 0.7), cooldown: Number(wCfg.tiredCooldownScale ?? 1.3), hint: '（有点乏：少绕弯子，一句说完）' };
    return { fatigue, tier: 'awake', prob: 1, cooldown: 1, hint: '' };
  },
  muteStatusText: () => '',
  // 2026-11-20 评分器：用真模块，只有"读配置/取待续话题/写影子文件"这三处换成桩。
  // 桩掉 IO 而不是桩掉 decideWake，是为了让测试跑的还是真判定逻辑。
  ...wakeScore,
  WAKE_SCENES: wakeScore.SCENES,
  wakeScoreConfig: () => ({ ...wakeScore.SCORE_DEFAULTS, mode: 'shadow', jitter: 0 }),
  pendingTopicsFor: () => [],
  recordWakeScoreShadow: () => {},
  cfg: { ownerQQ: '' },
};
const context = vm.createContext(sandbox);
vm.runInContext(`${fnText}\n${scoreFnText}\nglobalThis.__evaluate = evaluateWakeTriggerV2;`, context);
const evaluate = context.__evaluate;

// ── 场景夹具 ──────────────────────────────────────────────────────────────
const TR_BASE = {
  atMention: true,
  nameMention: true,
  keywords: ['大肥鱼', '鲸鱼', '小鲸鱼', 'DeepSeek'],
  question: true,
  speakerIds: [],
  anyMessage: false,
  probability: 0
};
const st = (over = {}) => ({ wakeConfig: { triggers: { ...TR_BASE, ...over } } });
const ev = (text, extra = {}) => ({
  user_id: 10001,
  self_id: 3930926541,
  message: [{ type: 'text', data: { text } }],
  ...extra
});
const run = (text, { over = {}, extra = {}, group = true } = {}) =>
  evaluate('group:1', st(over), ev(text, extra), group ? 'group' : 'private', text, text, false);

function setReluctant(v, reason = '已经很困了') {
  state.reluctant = v;
  state.reason = reason;
  state.calls.length = 0;
  logs.length = 0;
}

// ── 【1】不困：行为和改动前一致 ───────────────────────────────────────────
console.log('\n【1】不困时，泛称点名照常唤醒');
setReluctant(false);
const normal = run('大肥鱼出来');
check('「大肥鱼出来」→ keyword:大肥鱼', normal === 'keyword:大肥鱼', String(normal));
check('「鲸鱼在干嘛」→ keyword:鲸鱼', run('鲸鱼在干嘛') === 'keyword:鲸鱼');
check('「小吉今天好安静」→ nameMention', run('小吉今天好安静') === 'nameMention');
check('无关消息 → null', run('今天食堂好难吃') === null);

// ── 【2】困了：泛称点名与裸昵称被跳过 ────────────────────────────────────
// 注意：断言里的 detail 参数无论真假都会求值，所以这里每条只算一次 run() 再复用，
// 否则同一条消息被跑两遍，日志计数会翻倍（这是测试写法坑，不是闸门的问题）。
console.log('\n【2】困了，泛称点名与裸昵称可以不理');
setReluctant(true);
const r1 = run('大肥鱼出来');
check('「大肥鱼出来」→ null（跳过）', r1 === null, String(r1));
check('跳过时只打 1 条日志', logs.length === 1, `logs=${logs.length}`);
check('日志里点明了原因', /已经很困了/.test(logs[0] ?? ''), logs[0] ?? '');
const r2 = run('鲸鱼在干嘛');
check('「鲸鱼在干嘛」→ null（跳过）', r2 === null, String(r2));
const r3 = run('小吉今天好安静');
check('「小吉今天好安静」→ null（跳过）', r3 === null, String(r3));

// ── 【3】困了也不能漏掉的：@ / 引用 / 手打 @昵称 ──────────────────────────
console.log('\n【3】困了，但明确指向她的必须放行');
setReluctant(true);
const atSeg = ev('出来', { message: [{ type: 'at', data: { qq: '<qq-id>' } }, { type: 'text', data: { text: '出来' } }] });
check('真 @ 她 → atMention', evaluate('group:1', st(), atSeg, 'group', '出来', '出来', false) === 'atMention');
check('引用她 → atMention', evaluate('group:1', st(), ev('这啥'), 'group', '', '', true) === 'atMention');
check('手打「@小吉」→ nameMention', run('@小吉 出来') === 'nameMention', String(run('@小吉 出来')));
setReluctant(false);
check('不困时真 @ 也走 atMention（原行为不变）', evaluate('group:1', st(), atSeg, 'group', '出来', '出来', false) === 'atMention');

// ── 【4】被拦之后必须继续往下走 ─────────────────────────────────────────
console.log('\n【4】被拦之后不能整条消息作废，后面的强触发器仍要判');
setReluctant(true);
// 「小吉在吗」：裸昵称先命中 → 被拦 → 继续 → question 命中 → 应当回 question
const q = run('小吉在吗');
check('「小吉在吗」→ question（不是 null）', q === 'question', String(q));
// 指定成员同理：昵称被拦不影响 speakerIds 放行
const sp = run('小吉今天好安静', { over: { speakerIds: ['10001'] } });
check('昵称被拦后 speakerIds 仍生效', sp === 'speaker:10001', String(sp));

// ── 【5】拿不到说话人 QQ 就不拦 ─────────────────────────────────────────
console.log('\n【5】查不到人就不拦（宁可多说一句）');
setReluctant(true);
const noQq = evaluate('group:1', st(), { self_id: 1, message: [] }, 'group', '大肥鱼出来', '大肥鱼出来', false);
check('无 user_id → 仍返回 keyword:大肥鱼', noQq === 'keyword:大肥鱼', String(noQq));
check('没调情绪库', state.calls.length === 0, `calls=${state.calls.length}`);

// ── 【6】同一条消息只判一次，日志不刷屏 ─────────────────────────────────
console.log('\n【6】一条消息只判定一次，日志不刷屏');
setReluctant(true);
// 同时命中关键词与概率：只应查一次情绪库、只打一条日志
const both = run('大肥鱼出来', { over: { probability: 1 } });
check('同时命中多触发 → null', both === null, String(both));
check('情绪库只查了 1 次', state.calls.length === 1, `calls=${state.calls.length}`);
check('日志只有 1 条', logs.length === 1, `logs=${logs.length}`);

// ── 【7】anyMessage 闸门仍生效，且不误伤 @ ───────────────────────────────
console.log('\n【7】anyMessage 闸门');
setReluctant(true);
check('困 + anyMessage → null', run('随便说点什么', { over: { anyMessage: true } }) === null);
setReluctant(false);
check('不困 + anyMessage → anyMessage', run('随便说点什么', { over: { anyMessage: true } }) === 'anyMessage');

// ── 【8】私聊不受影响 ───────────────────────────────────────────────────
console.log('\n【8】私聊永远唤醒');
setReluctant(true);
check('私聊即便很困也返回 private', run('大肥鱼出来', { group: false }) === 'private');

// ── 【9】情绪库抛异常不能连累唤醒判定 ────────────────────────────────────
console.log('\n【9】情绪库异常不影响唤醒');
setReluctant(true);
sandbox.peopleEmotion.reluctance = () => { throw new Error('库炸了'); };
const boom = run('大肥鱼出来');
check('异常时按「不拦」处理', boom === 'keyword:大肥鱼', String(boom));

// ── 【10】真睡闸：有限睡眠期间自动唤醒静默，只放行到点/引导/管理员 ──────
console.log('\n【10】真睡期间自动唤醒被拦，到点/管理员放行');
const NOW = Date.now();
const deep = { mode: 'diving', infinite: false, sleepUntil: new Date(NOW + 3 * 3600_000).toISOString(), triggers: {} };
const nap = { mode: 'diving', infinite: true, sleepUntil: null, triggers: { atMention: true } };
const sup = (reason, wc = deep) => shouldSuppressWake({ wakeConfig: wc, reason, bootstrapSent: true, now: NOW });
check('有限睡眠未到期 → 真睡', isDeepSleep(deep, NOW) === true);
check('无限潜水 → 不是真睡（打盹）', isDeepSleep(nap, NOW) === false);
check('sleepUntil 已过 → 不是真睡', isDeepSleep({ ...deep, sleepUntil: new Date(NOW - 1000).toISOString() }, NOW) === false);
check('active 模式 → 不是真睡', isDeepSleep({ ...deep, mode: 'active' }, NOW) === false);
check('@ 唤醒被拦', sup('atMention@seq9') === true);
check('提问唤醒被拦', sup('question') === true);
check('拍一拍被拦', sup('poke') === true);
check('关键词被拦', sup('keyword:鲸鱼') === true);
check('未读兜底被拦', sup('staleUnread') === true);
check('主动机会被拦', sup('proactiveCheck') === true);
check('跨窗口 selfWake 被拦', sup('selfWake') === true);
check('红包 feed 也被拦（群内全静默）', sup('feed') === true);
check('到点 timeout 放行', sup('timeout') === false);
check('管理员 admin 放行', sup('admin') === false);
check('首次引导 bootstrap 放行', sup('bootstrap') === false);
check('未 bootstrap 的新会话放行', shouldSuppressWake({ wakeConfig: deep, reason: 'atMention', bootstrapSent: false, now: NOW }) === false);
check('打盹状态不拦 @', sup('atMention@seq9', nap) === false);

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) { console.log('失败项：', failures.join('、')); process.exit(1); }
