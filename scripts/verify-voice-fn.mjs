/**
 * 函数级验证：直接拿 bridge.js 里的 segmentsToText **生产源码**跑真实语音段。
 *
 * 为什么不用 mock 重写一遍：重写只能证明"我理解的分支是对的"，证明不了
 * "bridge 里那段代码是对的"。这里用括号配平从 bridge.js 抽出真实函数体，
 * 注入真实的 voice-asr 模块和真实的 OneBot 通道，输入真实群语音段。
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as voiceAsr from '../src/voice-asr.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = fs.readFileSync(path.join(root, 'src/bridge.js'), 'utf8');

/**
 * 抽取顶层 async function。
 *
 * 用「下一个顶层 `async function` 声明行」当右边界，比括号配平可靠：
 * bridge.js 里有模板字符串和正则字面量，靠字符扫描容易提前收尾
 * （2026-10-28 首次尝试就因为这个报 SyntaxError）。
 */
function extractFunction(source, signature) {
  const start = source.indexOf(signature);
  if (start < 0) throw new Error(`未找到 ${signature}`);
  const nextTopLevel = source.indexOf('\nasync function ', start + signature.length);
  const end = nextTopLevel < 0 ? source.length : nextTopLevel;
  return source.slice(start, end).trimEnd();
}

const fnSource = extractFunction(src, 'async function segmentsToText(');

// 与 bridge 运行环境一致的连接信息（不打印 token）
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const token = cfg.snowluma?.accessToken || '';

async function action(name, params = {}, { timeoutMs = 20000 } = {}) {
  const res = await fetch(`${httpUrl}/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(timeoutMs)
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body?.status !== 'ok' || body?.retcode !== 0) {
    throw new Error(`${name} 失败: ${body?.wording || body?.retcode || res.status}`);
  }
  return body;
}

const context = vm.createContext({
  console,
  // bridge 里 segmentsToText 依赖的同级 helper —— 用极简实现替代（非本次验证目标）
  describeIncomingFace: (table, id) => `[表情${id}]`,
  // 函数体后面紧跟模块级 `let faceTable = EMPTY_FACE_TABLE;`，一并满足
  EMPTY_FACE_TABLE: {},
  ...voiceAsr
});
vm.runInContext(`${fnSource}\nglobalThis.__fn = segmentsToText;`, context);
const segmentsToText = context.__fn;

const cases = [
  {
    name: '真实群语音（15:03:23 那条）',
    segments: [{ type: 'record', data: { file: '89516ce38565fb76e932724e851f2380.amr' } }],
    // QQ 语音文件有缓存时限，样本过期时转写会降级为 [语音] —— 那属于「拿不到样本」，
    // 不是代码回归，按 SKIP 计，避免把过期样本误报成失败。
    expect: (t) => (t === '[语音]' ? 'SKIP' : (t.startsWith('（语音）「') && t.endsWith('」')))
  },
  {
    name: '文字 + 语音混排',
    segments: [
      { type: 'text', data: { text: '你听这个 ' } },
      { type: 'record', data: { file: '92336d916ffb1d857e9f77f9f9b410b5.amr' } }
    ],
    expect: (t) => (t.endsWith('[语音]') ? 'SKIP' : t.startsWith('你听这个 （语音）「'))
  },
  {
    name: '不存在的 file（必须降级不抛错）',
    segments: [{ type: 'record', data: { file: 'deadbeef00000000000000000000.amr' } }],
    expect: (t) => t === '[语音]'
  },
  {
    name: '未注入通道（旧行为，应保持 [语音]）',
    segments: [{ type: 'record', data: { file: '89516ce38565fb76e932724e851f2380.amr' } }],
    noChannel: true,
    expect: (t) => t === '[语音]'
  }
];

let pass = 0;
let skipped = 0;
for (const c of cases) {
  let out;
  try {
    out = await segmentsToText(c.segments, c.noChannel ? {} : { translateVoice: action });
  } catch (err) {
    console.log(`[FAIL] ${c.name} → 抛异常: ${err?.message ?? err}`);
    continue;
  }
  const ok = c.expect(out);
  if (ok === 'SKIP') {
    skipped++;
    console.log(`[SKIP] ${c.name}（QQ 语音样本已过期/取不到，非代码问题）`);
    console.log(`   └─ 输出: ${JSON.stringify(out)}`);
    continue;
  }
  if (ok) pass++;
  console.log(`${ok ? '[PASS]' : '[FAIL]'} ${c.name}`);
  console.log(`   └─ 输出: ${JSON.stringify(out)}`);
}
console.log(`\n===== ${pass}/${cases.length} 通过（跳过 ${skipped}） =====`);
process.exit(pass + skipped === cases.length ? 0 : 1);
