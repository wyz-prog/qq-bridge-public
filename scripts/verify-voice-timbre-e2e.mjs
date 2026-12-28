/**
 * 音色档案端到端验证（生产函数直连 + 真实 QQ 语音）
 *
 * 验四件事：
 *   1. 渲染形态：`（语音·女声·青年·偏高｜俏皮带笑）「原话」`，且仍以 `」` 结尾
 *      （不能破 verify-voice-fn 的旧断言）；
 *   2. 按人归档：样本落在 state/voice-timbre.json（测试用临时文件，不污染真档案）；
 *   3. 攒满冻结：样本数达到 voice.timbre.samples 后，再听同一个人**不再发请求**、
 *      desc 不变 —— 这是「标签不抖 + 不重复花钱」的实证；
 *   4. 不传 speaker 时完全不出音色（回归兼容）。
 *
 * 用法：node scripts/verify-voice-timbre-e2e.mjs [--count=6]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const STORE = path.join(root, 'state', 'voice-timbre.selftest.json');
// 必须在 import voice-asr 之前设好（模块顶层读一次）
process.env.VOICE_TIMBRE_STORE = STORE;
try {
  fs.rmSync(STORE, { force: true });
} catch {}

const { describeVoiceSegment, __clearVoiceCache } = await import('../src/voice-asr.js');

const args = process.argv.slice(2);
const COUNT = Number((args.find((a) => a.startsWith('--count=')) || '').split('=')[1]) || 6;
__clearVoiceCache();

const cfg = JSON.parse(fs.readFileSync(path.join(root, 'config.json'), 'utf8'));
const SAMPLES = Number(cfg.voice?.timbre?.samples) > 0 ? Number(cfg.voice.timbre.samples) : 3;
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
  ['group:<group-id>', () => action('get_group_msg_history', { group_id: <group-id>, count: 100 })],
  ['private:<qq-id>', () => action('get_friend_msg_history', { user_id: 2210609682, count: 100 })],
  ['private:<qq-id>', () => action('get_friend_msg_history', { user_id: <qq-id>, count: 100 })]
];

const bySpeaker = new Map();
for (const [label, fn] of convs) {
  try {
    const b = await fn();
    const list = b?.data?.messages ?? b?.data ?? [];
    for (const m of Array.isArray(list) ? list : []) {
      for (const s of Array.isArray(m?.message) ? m.message : []) {
        if (s?.type !== 'record') continue;
        const d = s.data ?? {};
        const file = d.file ?? d.fileName ?? d.file_id ?? d.fileId ?? '';
        const uid = m?.sender?.user_id ?? m?.user_id;
        if (!file || uid == null) continue;
        const sp = String(uid);
        if (!bySpeaker.has(sp)) bySpeaker.set(sp, []);
        bySpeaker.get(sp).push({ seg: s, file, sp, label, ts: Number(m?.time ?? 0) * 1000 });
      }
    }
  } catch (e) {
    console.log(`[跳过] ${label}: ${e?.message ?? e}`);
  }
}

// 优先选语音最多的人（才验得出冻结），且带上一个「只有一条」的人做对照
const ranked = [...bySpeaker.entries()].sort((a, b) => b[1].length - a[1].length);
if (!ranked.length) {
  console.log('没有取到任何真实语音，无法验证（IsQQ 未登录或最近没有语音）');
  process.exit(2);
}
const [mainSp, mainList] = ranked[0];
const picked = mainList.sort((a, b) => b.ts - a.ts).slice(0, Math.min(COUNT, mainList.length));
console.log(`真实语音：${bySpeaker.size} 个说话人；主测 ${mainSp}（${mainList.length} 条），取最近 ${picked.length} 条`);
console.log(`voice.timbre.samples=${SAMPLES}\n`);

let pass = 0;
let fail = 0;
const outs = [];

for (const r of picked) {
  const t0 = Date.now();
  const out = await describeVoiceSegment(r.seg, { callAction: action, speaker: r.sp });
  const ms = Date.now() - t0;
  const isSkip = out === '[语音]';
  // 形态：以（语音· 开头、以 」结尾（旧回归的硬断言）
  const shapeOk = isSkip || (out.startsWith('（语音·') && out.endsWith('」'));
  if (shapeOk) pass++;
  else fail++;
  if (!isSkip) outs.push(out.slice(0, out.indexOf('）')));
  console.log(`[${shapeOk ? 'PASS' : 'FAIL'}] ${ms}ms → ${out}`);
}

const store = JSON.parse(fs.readFileSync(STORE, 'utf8'));
const rec = store[mainSp] ?? { samples: [] };
console.log(`\n档案：samples=${rec.samples.length} desc=${rec.desc || '(空)'} frozen=${!!rec.frozen}`);
console.log(`样本原文：${JSON.stringify(rec.samples)}`);

// 断言 1：形态
const shapeFail = fail;
// 断言 2：归档
const archived = Array.isArray(rec.samples) && rec.samples.length > 0;
// 断言 3：desc 必须是「X声·年龄段」且不含第 4 层形容词
const descOk = /^(男|女)声(·(少年|青年|中年|老年))?(·(偏低|偏高))?$/.test(rec.desc || '');
// 断言 4：同一人所有输出里的音色前缀完全一致（不抖）
const tags = new Set(outs.map((s) => (s.match(/^（语音·([^｜]+)/) || [])[1]).filter(Boolean));
const tagStable = tags.size <= 1;

console.log(`\n形态 ${shapeFail === 0 ? 'PASS' : `FAIL(${shapeFail})`} ｜ 归档 ${archived ? 'PASS' : 'FAIL'} ｜ desc 受控词表 ${descOk ? 'PASS' : 'FAIL'} ｜ 同人标签唯一 ${tagStable ? 'PASS' : `FAIL(${[...tags].join(' / ')})`}`);

// 断言 5：攒满后冻结（不再采样）
let frozenOk = 'SKIP';
if (rec.samples.length >= SAMPLES) {
  const before = rec.samples.length;
  const last = picked[0];
  const out2 = await describeVoiceSegment(last.seg, { callAction: action, speaker: mainSp });
  __clearVoiceCache();
  const out3 = await describeVoiceSegment(last.seg, { callAction: action, speaker: mainSp });
  const after = (JSON.parse(fs.readFileSync(STORE, 'utf8'))[mainSp] ?? {}).samples?.length ?? -1;
  const same = out2.split('）')[0] === out3.split('）')[0];
  frozenOk = after === before && same ? 'PASS' : `FAIL(before=${before} after=${after} same=${same})`;
  console.log(`冻结 ${frozenOk}（连听两次，样本数不变=${after === before}，前缀一致=${same}）`);
}

// 断言 6：不传 speaker 不出音色
let noSpeakerOk = 'SKIP';
if (picked[0]) {
  __clearVoiceCache();
  const plain = await describeVoiceSegment(picked[0].seg, { callAction: action });
  noSpeakerOk = !/（语音·[^）]*声/.test(plain) ? 'PASS' : `FAIL(${plain})`;
  console.log(`不传 speaker 不出音色 ${noSpeakerOk} → ${plain}`);
}

try {
  fs.rmSync(STORE, { force: true });
} catch {}

const allOk = shapeFail === 0 && archived && descOk && tagStable && !String(frozenOk).startsWith('FAIL') && !String(noSpeakerOk).startsWith('FAIL');
console.log(`\n===== ${allOk ? 'ALL PASS' : 'HAS FAIL'} =====`);
process.exit(allOk ? 0 : 1);
