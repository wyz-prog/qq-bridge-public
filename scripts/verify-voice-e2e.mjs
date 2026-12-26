/**
 * 语音转写端到端验证（主动版，不依赖"等群友发语音"）
 *
 * 做法：用 SnowLuma 的 OneBot HTTP 口拉**真实历史消息**，把里面的 record 段
 * 全部挑出来，逐条走 voice-asr.js 的 transcribeVoice（= 生产代码同一函数、
 * 同一获取方式 get_record、同一 ASR 端点）。
 *
 * 与"再造一条假音频"的区别：这些是 QQ 里真实存在过的语音，file 标识、SILK 编码、
 * 时长都来自真实消息。唯一不能覆盖的是"事件推送那一刻"，那部分由 bridge 的
 * 挂接代码负责（已静态核对 + 进程已加载）。
 *
 * 用法：node scripts/verify-voice-e2e.mjs [--count 60] [--no-cache]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { transcribeVoice, __clearVoiceCache } from '../src/voice-asr.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const COUNT = Number((args.find((a) => a.startsWith('--count=')) || '').split('=')[1]) || 60;
if (args.includes('--no-cache')) __clearVoiceCache();

// 只读配置里的连接信息，绝不打印 token
const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const httpUrl = String(cfg.snowluma?.httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const token = cfg.snowluma?.accessToken || '';

// 签名必须与 bridge 的 onebotHttpAction 一致：第三参是 { timeoutMs } 对象。
// 写成数字会让 AbortSignal.timeout(对象) 抛
// "The delay argument must be of type number"（2026-10-28 实测踩到）。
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

/** 从 message 数组里挑 record 段，带出来源描述 */
function pickRecords(messages, convLabel) {
  const out = [];
  for (const m of messages ?? []) {
    const segs = Array.isArray(m?.message) ? m.message : [];
    for (const s of segs) {
      if (s?.type !== 'record') continue;
      const d = s.data ?? {};
      const file = d.file ?? d.fileName ?? d.file_id ?? d.fileId ?? '';
      if (!file) continue;
      const sender = m?.sender?.card || m?.sender?.nickname || String(m?.sender?.user_id ?? m?.user_id ?? '?');
      const ts = Number(m?.time ?? 0) * 1000;
      out.push({ convLabel, file, sender, ts, raw: d });
    }
  }
  return out;
}

const conversations = [
  { label: 'group:<group-id>', fn: () => action('get_group_msg_history', { group_id: <group-id>, count: COUNT }) },
  { label: 'private:<qq-id>', fn: () => action('get_friend_msg_history', { user_id: 2210609682, count: COUNT }) },
  { label: 'private:<qq-id>', fn: () => action('get_friend_msg_history', { user_id: <qq-id>, count: COUNT }) }
];

const records = [];
for (const c of conversations) {
  try {
    const body = await c.fn();
    const msgs = body?.data?.messages ?? body?.data ?? [];
    const list = Array.isArray(msgs) ? msgs : [];
    const found = pickRecords(list, c.label);
    console.log(`[拉取] ${c.label}: ${list.length} 条消息，其中语音 ${found.length} 条`);
    records.push(...found);
  } catch (err) {
    console.log(`[跳过] ${c.label}: ${err?.message ?? err}`);
  }
}

if (!records.length) {
  console.log('\n未在历史里找到语音段 —— 无法用历史语音验证，需要一条新语音。');
  process.exit(2);
}

console.log(`\n共 ${records.length} 条真实语音，开始逐条转写（真实 get_record + 百炼 ASR）\n`);
records.sort((a, b) => b.ts - a.ts);

let ok = 0;
let fail = 0;
const failures = [];
for (const [i, r] of records.entries()) {
  const when = r.ts ? new Date(r.ts).toLocaleString('zh-CN') : '时间未知';
  const t0 = Date.now();
  const res = await transcribeVoice({
    file: r.file,
    callAction: action,
    log: () => {} // 静默，统一在表格里输出
  });
  const ms = Date.now() - t0;
  if (res.ok && res.text) {
    ok++;
    console.log(`${i + 1}. [OK] ${r.convLabel} ${r.sender} ${when}${res.cached ? ' (缓存)' : ''} ${ms}ms`);
    console.log(`   └─ ${res.text}`);
  } else {
    fail++;
    failures.push({ ...r, error: res.error });
    console.log(`${i + 1}. [FAIL] ${r.convLabel} ${r.sender} ${when} ${ms}ms`);
    console.log(`   └─ ${res.error}`);
  }
}

console.log(`\n===== 结果：成功 ${ok} / 失败 ${fail} / 共 ${records.length} =====`);
if (failures.length) {
  console.log('\n失败明细：');
  for (const f of failures) console.log(`- ${f.convLabel} ${f.sender} file=${f.file}: ${f.error}`);
}
process.exit(fail === 0 ? 0 : 1);
