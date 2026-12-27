/**
 * 端到端验证（生产函数直连）：拉最近的真实 QQ 语音，走 describeVoiceSegment，
 * 检查渲染出来的文本 —— 这是 bridge.js 真正会塞给模型的字符串。
 *
 * 用法：node scripts/verify-voice-tone-e2e.mjs [--count=3]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeVoiceSegment, __clearVoiceCache } from '../src/voice-asr.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const COUNT = Number((args.find((a) => a.startsWith('--count=')) || '').split('=')[1]) || 3;
if (args.includes('--no-cache')) __clearVoiceCache();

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
    throw new Error(`${name} 失败: HTTP ${res.status} / ${body?.wording || body?.retcode || '未知'}`);
  }
  return body;
}

const convs = [
  ['group:<group-id>', () => action('get_group_msg_history', { group_id: <group-id>, count: 80 })],
  ['private:<qq-id>', () => action('get_friend_msg_history', { user_id: 2210609682, count: 80 })],
  ['private:<qq-id>', () => action('get_friend_msg_history', { user_id: <qq-id>, count: 80 })]
];

const recs = [];
for (const [label, fn] of convs) {
  try {
    const b = await fn();
    const list = b?.data?.messages ?? b?.data ?? [];
    for (const m of Array.isArray(list) ? list : []) {
      for (const s of (Array.isArray(m?.message) ? m.message : [])) {
        if (s?.type !== 'record') continue;
        const d = s.data ?? {};
        const file = d.file ?? d.fileName ?? d.file_id ?? d.fileId ?? '';
        if (file) recs.push({ label, seg: s, file, sender: m?.sender?.card || m?.sender?.nickname || '?', ts: Number(m?.time ?? 0) * 1000 });
      }
    }
  } catch (e) { console.log(`[跳过] ${label}: ${e?.message ?? e}`); }
}

recs.sort((a, b) => b.ts - a.ts);
const picked = recs.slice(0, COUNT);
console.log(`共 ${recs.length} 条真实语音，取最近 ${picked.length} 条走生产函数 describeVoiceSegment\n`);

let pass = 0, fail = 0;
for (const r of picked) {
  const t0 = Date.now();
  const out = await describeVoiceSegment(r.seg, { callAction: action });
  const ms = Date.now() - t0;
  const shapeOk = out === '[语音]' ? 'SKIP' : (out.startsWith('（语音') && out.includes('」') || out.includes('没听清'));
  if (shapeOk === false) fail++; else if (shapeOk === true) pass++;
  console.log(`[${shapeOk}] ${r.sender} ${new Date(r.ts).toLocaleString('zh-CN')} ${ms}ms`);
  console.log(`   → ${out}\n`);
}
console.log(`===== 形状 ${pass} PASS / ${fail} FAIL / 跳过 ${picked.length - pass - fail} =====`);
