#!/usr/bin/env node
// repeat-guard.js 拆出 repeat-text.js 后的接线测试（2026-12-12）
//
// 这一刀是「纯文本比较」和「要不要拦」分开：前者是纯函数，后者带判断与状态。
// 拆错了有三种表现，这里各查一条：
//   1) 门面少转出一个名字（调用方 import 到 undefined）；
//   2) 两边各拿一份实现（=== 不成立，改一边另一边不生效）；
//   3) 判定层拿不到纯比较函数（buildSelfSaidNudge / sameBeatScene 直接抛错）。
// 同时锚定 repeat-text.js 文件名（module-gate 的 R3 要看）。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const read = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
const importsOf = (f) => read(f).split('\n').filter((l) => /^import\s/.test(l)).join('\n');
const mod = (f) => import(pathToFileURL(path.join(ROOT, 'src', f)).href);

let pass = 0; let fail = 0;
const ok = (label, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${label}`); } else { fail += 1; console.log(`  ✗ ${label} ${extra}`); }
};

const guard = await mod('repeat-guard.js');
const text = await mod('repeat-text.js');

console.log('\n【重复检测拆分接线】');

// 1. 拆分前后都是 18 个名字，一个不少
const PUBLIC = ['normalizeForRepeat', 'findRepeat', 'repeatBlockMessage', 'beatBigrams', 'findBeatRepeat',
  'findStaleTurnReply', 'isMetaReport', 'isGreeting', 'nearDuplicateScore', 'isPhatic', 'findRepeatedAsk',
  'isDuplicateSend', 'isStaleWakeAfterReceipt', 'buildSelfSaidNudge', 'sameBeatScene',
  'captureSteeredMessages', 'isSteeredIncoming', 'retainSeenSeqs'];
const missing = PUBLIC.filter((n) => typeof guard[n] === 'undefined');
ok(`门面导出 ${PUBLIC.length} 个名字一个不少`, missing.length === 0, `缺：${missing.join(', ')}`);

// 2. 转出的是同一份实现（防抄）
ok('normalizeForRepeat 与纯文本层是同一个函数', guard.normalizeForRepeat === text.normalizeForRepeat);
ok('beatBigrams 与纯文本层是同一个函数', guard.beatBigrams === text.beatBigrams);

// 3. 依赖单向：纯文本层不 import 判定层（不然成环）
ok('repeat-text 不 import repeat-guard', !/repeat-guard\.js/.test(importsOf('repeat-text.js')));

// 4. 两块都在上帝线以下
for (const f of ['repeat-text.js', 'repeat-guard.js']) {
  const n = read(f).split('\n').length;
  ok(`${f} ${n} 行 < 800`, n < 800);
}

// 5. 行为抽样：纯文本层
ok('归一化会去掉标点与空白', guard.normalizeForRepeat('你好，在吗？') === guard.normalizeForRepeat('你好 在吗'));
ok('同一句连发两次会被判重复（history 是原始字符串数组）', (() => {
  const r = guard.findRepeat({ text: '今晚八点老地方', history: ['今晚八点老地方'], window: 10 });
  return !!r && r.count === 1 && r.distance === 1;
})(), JSON.stringify(guard.findRepeat({ text: '今晚八点老地方', history: ['今晚八点老地方'], window: 10 })));
ok('完全不同的两句不判重复', !guard.findRepeat({ text: '今天风很大', history: ['明天要交作业'], window: 10 }));

// 6. 行为抽样：判定层（这些函数要用纯文本层的比较函数，缺 import 就在这里炸）
ok('isGreeting 认「早上好」（整句等价，带尾巴不算）', guard.isGreeting('早上好') === true && guard.isGreeting('早上好呀') === false);
ok('isPhatic 认「哈哈」', guard.isPhatic('哈哈哈哈') === true);
ok('isMetaReport 认「图片收到」', guard.isMetaReport('图片收到，存着了') === true);
ok('isSteeredIncoming 认已投递的 seq', guard.isSteeredIncoming({ incomingSeq: 5, deliveredSeqs: [3, 5] }) === true);
ok('isSteeredIncoming 对没投递的 seq 返回 false', guard.isSteeredIncoming({ incomingSeq: 9, deliveredSeqs: [3, 5] }) === false);
ok('retainSeenSeqs 返回 Set：unread 必留、已读只留最近 cap 条', (() => {
  const r = guard.retainSeenSeqs({ seen: [1, 2, 3, 4, 5], unreadSeqs: [1], retention: 2 });
  return r instanceof Set && r.has(1) && r.size === 3;
})(), String(guard.retainSeenSeqs({ seen: [1, 2, 3, 4, 5], unreadSeqs: [1], retention: 2 })));
ok('buildSelfSaidNudge 能拿纯文本层算重合（不抛错）', (() => {
  try {
    const r = guard.buildSelfSaidNudge({ said: ['今晚八点老地方', '记得带伞'], incoming: '今晚八点老地方吗' });
    return r === null || typeof r === 'object';
  } catch { return false; }
})());
ok('sameBeatScene 用纯文本层归一化（3 条以上才判）', (() => {
  try { return guard.sameBeatScene(['吃饭了吗', '吃饭了没', '你吃饭了吗']) === guard.sameBeatScene(['吃饭了吗', '吃饭了没', '你吃饭了吗']); } catch { return false; }
})());

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);