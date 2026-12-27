/**
 * 「醒来说话」离线测试（固定时间戳）。
 *
 * 覆盖：硬要求触发条件、三条豁免（说过了 / 显式 allowSilent / replyCheck 与 bootstrap）、
 * 无未读的定时唤醒不硬要求、开关关闭、陈旧 turn 失效、脏数据、提示词与报错文案。
 */
import {
  buildSpeakDirective,
  isSpeakExemptReason,
  resolveSpeakConfig,
  shouldRequireSpeech,
  speakBlockMessage,
  WAKE_TURN_TTL_MS
} from '../src/wake/wake-speech.js';

const NOW = 1792960000000;
const MIN = 60000;

let pass = 0;
let fail = 0;
const out = [];
function check(name, actual, expected) {
  const ok = actual === expected;
  if (ok) pass++; else fail++;
  out.push(`${ok ? '✓' : '✗'} ${name}${ok ? '' : `（期望 ${expected}，实际 ${actual}）`}`);
}

const base = {
  enabled: true,
  reason: 'atMention@seq194',
  hadUnread: true,
  sentCount: 0,
  allowedSilent: false,
  turnAt: NOW - MIN,
  now: NOW
};

// ── 1. 硬要求触发 ────────────────────────────────────────
check('有未读、没说话 → 拦下', shouldRequireSpeech({ ...base }), true);
check('关键词唤醒同样拦', shouldRequireSpeech({ ...base, reason: 'keyword:大肥鱼' }), true);
check('提问唤醒同样拦', shouldRequireSpeech({ ...base, reason: 'question' }), true);
check('私聊唤醒同样拦', shouldRequireSpeech({ ...base, reason: 'private' }), true);
check('拍一拍唤醒同样拦', shouldRequireSpeech({ ...base, reason: 'poke' }), true);

// ── 2. 三条豁免 ──────────────────────────────────────────
check('已经说过话 → 放行', shouldRequireSpeech({ ...base, sentCount: 1 }), false);
check('说过多句 → 放行', shouldRequireSpeech({ ...base, sentCount: 5 }), false);
check('显式 allowSilent → 放行', shouldRequireSpeech({ ...base, allowedSilent: true }), false);
check('replyCheck 不硬要求（避免连珠炮）', shouldRequireSpeech({ ...base, reason: 'replyCheck' }), false);
check('bootstrap 不要求说话', shouldRequireSpeech({ ...base, reason: 'bootstrap' }), false);

// ── 2.5 沉睡前观察豁免（化解 A/B 语义冲突：与闸门 A 对齐）──
// 闸门 A 允许「观察后未发言即可潜水」，闸门 B 若反过来硬逼开口，两者在
// 「收尾前该不该说话」上互相打架，逼出「观察 → 被逼开口 → 观察作废 → 重观察」的循环。
// 故：本轮已完成有效沉睡前观察且之后未发言，B 也应放行（视为「看过了、决定不参与」）。
check('已完成有效观察且未发言 → 放行（对齐闸门 A）', shouldRequireSpeech({ ...base, observedAt: NOW - 5 * MIN }), false);
check('观察且在有效期内 + 已说话 → 放行', shouldRequireSpeech({ ...base, sentCount: 1, observedAt: NOW - 5 * MIN }), false);
check('观察已过期（40 分钟前）→ 仍按原逻辑拦', shouldRequireSpeech({ ...base, observedAt: NOW - 40 * MIN }), true);
check('观察 TTL=0（永不过期）→ 放行', shouldRequireSpeech({ ...base, observedAt: NOW - 100 * MIN, observationTtlMs: 0 }), false);
check('未观察（默认 0）+ 有未读没说话 → 仍拦（原有硬要求不变）', shouldRequireSpeech({ ...base, observedAt: 0 }), true);

// ── 3. 不该硬要求的场景 ─────────────────────────────────
check('定时唤醒且零新消息 → 不逼它自言自语', shouldRequireSpeech({ ...base, reason: 'timeout', hadUnread: false }), false);
check('主动机会且零新消息 → 不拦（提示词会鼓励）', shouldRequireSpeech({ ...base, reason: 'proactiveCheck', hadUnread: false }), false);
check('开关关闭 → 一律放行', shouldRequireSpeech({ ...base, enabled: false }), false);
check('陈旧 turn（超过 TTL）→ 放行', shouldRequireSpeech({ ...base, turnAt: NOW - WAKE_TURN_TTL_MS - MIN }), false);
check('没有 turn 时间戳 → 放行', shouldRequireSpeech({ ...base, turnAt: 0 }), false);

// ── 4. 脏数据不误拦 ─────────────────────────────────────
check('sentCount 是字符串数字 → 视为已说话', shouldRequireSpeech({ ...base, sentCount: '2' }), false);
check('hadUnread 是字符串 true → 不算有未读', shouldRequireSpeech({ ...base, hadUnread: 'true' }), false);
check('reason 为空 → 视为豁免', shouldRequireSpeech({ ...base, reason: '' }), false);
check('全部字段缺失 → 不拦', shouldRequireSpeech(), false);

// ── 5. 豁免原因判定 ─────────────────────────────────────
check('atMention@seq194 不豁免', isSpeakExemptReason('atMention@seq194'), false);
check('keyword:鲸鱼 不豁免', isSpeakExemptReason('keyword:鲸鱼'), false);
check('replyCheck 豁免', isSpeakExemptReason('replyCheck'), true);
check('bootstrap 豁免', isSpeakExemptReason('bootstrap'), true);
check('空原因豁免', isSpeakExemptReason(''), true);
check('null 不炸且豁免', isSpeakExemptReason(null), true);

// ── 6. 配置解析 ─────────────────────────────────────────
check('默认开启', resolveSpeakConfig({}).enabled, true);
check('配置 false → 关闭', resolveSpeakConfig({ socialV2: { wake: { forceSpeakOnWake: false } } }).enabled, false);
check('配置 true → 开启', resolveSpeakConfig({ socialV2: { wake: { forceSpeakOnWake: true } } }).enabled, true);
check('cfg 为 null 不炸', resolveSpeakConfig(null).enabled, true);

// ── 7. 提示词与报错文案 ─────────────────────────────────
check('普通唤醒注入【醒来说话】', buildSpeakDirective({ enabled: true, reason: 'question' }).includes('醒来说话'), true);
check('开关关闭 → 不注入', buildSpeakDirective({ enabled: false, reason: 'question' }), '');
check('replyCheck → 不注入', buildSpeakDirective({ enabled: true, reason: 'replyCheck' }), '');
check('bootstrap → 不注入', buildSpeakDirective({ enabled: true, reason: 'bootstrap' }), '');
const blockMsg = speakBlockMessage({ reason: 'question', unreadCount: 12 });
check('报错含未读条数', blockMsg.includes('12 条新消息'), true);
check('报错给出 allowSilent 逃生口', blockMsg.includes('allowSilent=true'), true);
check('报错指明怎么开口（现役 qq_say）', blockMsg.includes('qq_say'), true);
// 2026-12-24：老大问「私聊 45 秒闸怎么还没去掉」——那两处掐表话术已撤，
// 私聊不设条数限制，群里 45 秒防刷仍在（靠数组一次发完）。这里钉住，别再写回去。
const speakDir = buildSpeakDirective({ enabled: true, reason: 'question' });
check('醒来说话不再让她掐 45 秒表', speakDir.includes('隔 45 秒'), false);
check('醒来说话写明私聊不限条数', speakDir.includes('私聊没有条数限制'), true);
check('醒来说话保留群里 45 秒防刷（靠数组）', speakDir.includes('群里') && speakDir.includes('45 秒'), true);
check('收尾报错不再让她掐表', blockMsg.includes('隔 45 秒'), false);

console.log(out.join('\n'));
console.log(`\n${pass} 通过 / ${fail} 失败`);
// 2026-12-21：别用 process.exit——这个文件登记进覆盖率常规批后，CI 上整文件被判
// 「test failed」而本机单跑是绿的；进程被提前掐断会打断 runner/覆盖率 flush。
// 改成抛错（失败时）与 exitCode（直接 node 跑时保留退出码），两种跑法都成立。
if (fail) {
  process.exitCode = 1;
  throw new Error(`${fail} 条断言未通过：\n${out.filter((l) => l.startsWith('✗')).join('\n')}`);
}
