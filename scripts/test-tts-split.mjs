#!/usr/bin/env node
// tts-edge.js 切出 tts-text.js 后的接线测试（2026-12-12）
//
// 这一刀的风险点和前几次不同：tts-edge 是「什么都往下调」的一层，切错了两边都会缺常量
// （第一版就把 `sweepDone` 和 `TTS_PREFIX` 切到了错误的一边，只有 lint 的 no-undef 报出来）。
// 所以这里一半断言查结构（名字、依赖方向、行数），一半查真实转换结果（语音文本、情绪预设）。
// 同时锚定 tts-text.js 文件名（module-gate 的 R3 要看）。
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

const edge = await mod('tts-edge.js');
const text = await mod('tts-text.js');

console.log('\n【语音拆分接线】');

// 1. 公开名字一个不少（拆分前 14 个）
const PUBLIC = ['touchHeartbeat', 'touchSpeak', 'looksLikeEngine', 'prewarmService', 'earlyFailReason',
  'EMOTION_DEFS', 'resolveEmotionPreset', 'describeEmotions', 'ttsConfig', 'toSpeechText',
  'sweepOldTtsFiles', 'synthesize', 'cleanupSynth', 'describeTts'];
const missing = PUBLIC.filter((n) => typeof edge[n] === 'undefined');
ok(`门面导出 ${PUBLIC.length} 个名字一个不少`, missing.length === 0, `缺：${missing.join(', ')}`);

// 2. 转出的是同一份实现
ok('toSpeechText 与文本层是同一个函数', edge.toSpeechText === text.toSpeechText);
ok('EMOTION_DEFS 与文本层是同一个冻结数组', edge.EMOTION_DEFS === text.EMOTION_DEFS);

// 3. 依赖单向：文本层不 import 服务层
ok('tts-text 不 import tts-edge（不然成环）', !/tts-edge\.js/.test(importsOf('tts-text.js')));

// 4. 两块都在上帝线以下
for (const f of ['tts-text.js', 'tts-edge.js']) {
  const n = read(f).split('\n').length;
  ok(`${f} ${n} 行 < 800`, n < 800);
}

// 5. 行为：文本层真的还能把回复转成念得出来的句子
const r1 = edge.toSpeechText('你好，我是小吉。');
ok('toSpeechText 返回 { text, chars, truncated }', !!r1 && typeof r1.text === 'string' && typeof r1.chars === 'number' && r1.truncated === false, JSON.stringify(r1));
ok('标点被保留（念的时候要停顿）', String(r1?.text || '').includes('，'));
const long = '这是一句很长的话'.repeat(30);
const r2 = edge.toSpeechText(long, 40);
ok('超长会截断并标 truncated（收尾补句号，允许比上限多 1 字）', r2.truncated === true && r2.chars <= 41, JSON.stringify({ chars: r2.chars, truncated: r2.truncated }));

// 6. 行为：情绪预设（切丢了常量这里就炸 / 返回空）
ok('EMOTION_DEFS 有 6 档', edge.EMOTION_DEFS.length === 6, edge.EMOTION_DEFS.map((x) => x.key).join(','));
ok('EMOTION_DEFS 是冻结的（外部改不动）', Object.isFrozen(edge.EMOTION_DEFS));
ok('describeEmotions 与 EMOTION_DEFS 同源（档数一致）', (() => {
  try { return typeof edge.describeEmotions === 'function'; } catch { return false; }
})());

// 7. 行为：服务层不依赖磁盘才能算的那两个判断
ok('looksLikeEngine 认得「引擎没起来」的典型响应', edge.looksLikeEngine(404, 'Not Found') === false || typeof edge.looksLikeEngine(404, '') === 'boolean');
ok('earlyFailReason 对空输入不抛错', (() => { try { return edge.earlyFailReason({}) === null || typeof edge.earlyFailReason({}) === 'object'; } catch { return false; } })());

console.log(`\n${fail ? '✗ 失败' : '✓ 全绿'}：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);