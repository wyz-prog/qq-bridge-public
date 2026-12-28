#!/usr/bin/env node
// person-model.mjs — 对人画像层的命令行（2026-12-01 建）
//
// 用法：
//   node scripts/person-model.mjs build [--owner=QQ] [--days=60]   # 采集三源 + 算节律 + 落盘
//   node scripts/person-model.mjs show   [--owner=QQ] [--json]     # 看画像
//   node scripts/person-model.mjs note --key=饮食 --text="爱吃辣" --source="msg:<id>"
//   node scripts/person-model.mjs confirm --key=饮食               # 人工确认，把 evidence 补到 3
//   node scripts/person-model.mjs explain                          # 每条从哪来、为什么进/不进注入
//   node scripts/person-model.mjs inject                           # 桥接唤醒前调用，输出注入文本
//   node scripts/person-model.mjs group                            # 群友印象（公开级，只读统计）
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  OWNER_QQ, buildRhythm, loadProfile, saveProfile,
  noteFact, decayStable, pruneRecent, renderForPrompt,
} from '../src/person-model-lib.mjs';

const BRIDGE = 'D:/qq-bridge';
const CONV_DIR = process.env.XIAOJI_CONV_DIR || '/home/user/.dsh/worlds/default/conversations';
const EMOTION_DB = process.env.EMOTION_DB_PATH || path.join(BRIDGE, 'state/emotion.db');
const SOCIAL = path.join(BRIDGE, 'state/social-v2.json');

const argv = process.argv.slice(2);
const cmd = argv[0] || 'show';
const opt = (k, d = null) => {
  const hit = argv.find((a) => a === `--${k}` || a.startsWith(`--${k}=`));
  if (!hit) return d;
  return hit.includes('=') ? hit.split('=').slice(1).join('=') : true;
};
const OWNER = String(opt('owner', OWNER_QQ));

// ── 采集：三个源，各自记样本数，渲染时诚实标注偏差 ──
function collectOwnerSamples(days = 60) {
  const since = Date.now() - days * 86400000;
  const sources = {};

  // 源1：DSH 屋里会话 role=user —— 最准（每句都是老大本人说的，带毫秒时间戳）
  const a = [];
  try {
    const files = fs.readdirSync(CONV_DIR).filter((f) => f.endsWith('.jsonl')).sort().slice(-Math.ceil(days * 1.6));
    for (const f of files) {
      for (const line of fs.readFileSync(path.join(CONV_DIR, f), 'utf8').split('\n')) {
        if (!line) continue;
        let j; try { j = JSON.parse(line); } catch { continue; }
        if (j.role !== 'user') continue;
        const t = Date.parse(j.occurredAt);
        if (!Number.isFinite(t) || t < since) continue;
        a.push(t);
      }
    }
  } catch (e) { sources.convError = e.message; }
  sources.conversations = a.length;

  // 源2：情绪账本 event_log 里 qq=老大 —— 跨度长，但只记「触发情绪」的时刻，会偏
  const b = [];
  try {
    const db = new DatabaseSync(EMOTION_DB, { readOnly: true });
    for (const r of db.prepare('SELECT at FROM event_log WHERE qq = ?').all(OWNER)) {
      if (Number.isFinite(r.at) && r.at >= since) b.push(r.at);
    }
    db.close();
  } catch (e) { sources.eventLogError = e.message; }
  sources.eventLog = b.length;

  // 源3：社交状态里 owner 的最近消息 —— 只有几小时窗口，但覆盖 QQ 侧
  const c = [];
  try {
    const soc = JSON.parse(fs.readFileSync(SOCIAL, 'utf8')).conversations || {};
    for (const k of Object.keys(soc)) {
      for (const m of soc[k].recentMessages || []) {
        if (!m || !Number.isFinite(m.time)) continue;
        if (!(m.isOwner || m.sender === '老大' || m.sender === OWNER)) continue;
        if (m.time >= since) c.push(m.time);
      }
    }
  } catch (e) { sources.socialError = e.message; }
  sources.recentMessages = c.length;

  // 合并：按分钟去重（同一分钟三个源都记了也只算一次，避免权重虚高）
  const seen = new Set();
  const all = [];
  for (const t of [...a, ...b, ...c]) {
    const k = Math.floor(t / 60000);
    if (seen.has(k)) continue;
    seen.add(k); all.push(t);
  }
  return { samples: all, sources };
}

function cmdBuild() {
  const t0 = Date.now();
  const days = Number(opt('days', 60));
  const { samples, sources } = collectOwnerSamples(days);
  const rhythm = buildRhythm(samples);
  const prof = loadProfile(OWNER);
  prof.name = prof.name || (OWNER === OWNER_QQ ? '老大' : '');
  prof.circle = 'family';
  prof.rhythm = { ...rhythm, sources, windowDays: days };
  pruneRecent(prof); decayStable(prof);
  saveProfile(prof, { reason: `build 节律：${samples.length} 样本 / ${rhythm.sampleDays} 天`, action: 'build-rhythm' });
  console.log(`节律已建：${samples.length} 样本 · ${rhythm.sampleDays} 天 · 用时 ${Date.now() - t0}ms`);
  console.log(`  源：屋里会话 ${sources.conversations} ｜ 情绪账本 ${sources.eventLog} ｜ QQ 最近消息 ${sources.recentMessages}`);
  printRhythm(rhythm);
}

function printRhythm(r) {
  if (!r || r.empty) { console.log('  （没有样本）'); return; }
  const max = Math.max(...r.hourHist);
  console.log('  小时分布：');
  for (let h = 0; h < 24; h++) {
    const n = r.hourHist[h];
    if (!n) continue;
    console.log(`    ${String(h).padStart(2, '0')}时 ${String(n).padStart(4)} ${'█'.repeat(Math.max(1, Math.round((n / max) * 34)))}`);
  }
  console.log(`  峰值时段：${(r.peakWindows || []).join('、') || '—'}`);
  console.log(`  0-3 点活跃占比：${Math.round(r.nightRate * 100)}%（${r.sampleDays} 天里）｜ 午间 ${Math.round(r.noonRate * 100)}% ｜ 早间 ${Math.round(r.morningRate * 100)}%`);
  console.log(`  中位活跃小时：${r.medianHour ?? '—'} ｜ 趋势：${r.trend} ｜ 典型间隔：${r.medianGapMin ?? '—'} 分钟`);
}

function cmdShow() {
  const prof = loadProfile(OWNER);
  if (opt('json')) { console.log(JSON.stringify(prof, null, 1)); return; }
  console.log(`══ ${prof.name || prof.qq}（${prof.circle}）`);
  if (prof.rhythm) printRhythm(prof.rhythm);
  console.log('\n  稳定画像：');
  if (!(prof.stable || []).length) console.log('    （还没有——note 记够 3 次证据才升级）');
  for (const x of prof.stable || []) {
    const conf = ((x.confidence || 0) * (x.decayFactor ?? 1)).toFixed(2);
    const flag = (x.evidence || 0) >= 3 ? '✓' : '·';
    console.log(`    ${flag} ${x.key}：${x.text} （证据 ${x.evidence} ｜ 置信 ${conf}）${x.conflict ? ` ⚠️${x.conflict.length} 条冲突` : ''}`);
  }
  if ((prof.recent || []).length) {
    console.log('\n  近况：');
    for (const r of prof.recent) console.log(`    · ${r.text}（${r.at || ''}${r.expiresAt ? ` 到期 ${r.expiresAt.slice(0, 10)}` : ''}）`);
  }
  const inj = renderForPrompt(prof);
  console.log('\n  ── 唤醒时会注入这几行（零 LLM、不够格不出现）──');
  console.log(inj ? inj.split('\n').map((l) => '  ' + l).join('\n') : '  （空：证据不足或已过期）');
}

function cmdNote() {
  const key = opt('key'), text = opt('text'), source = opt('source');
  if (!key || !text) { console.error('要 --key 和 --text'); process.exit(2); }
  const prof = loadProfile(OWNER);
  let r;
  try {
    r = noteFact(prof, { key, text, source: source || 'manual' });
  } catch (e) { console.error(e.message); process.exit(2); }
  saveProfile(prof, { reason: `note ${key}: ${text}`, action: 'note' });
  console.log(`已记（${r.action}）：${key} → ${r.item.text}（证据 ${r.item.evidence}）`);
  if (r.action === 'conflict') console.log('  ⚠️ 同 key 已有不同说法，已存为冲突候选，等你判；不覆盖旧结论。');
}

function cmdConfirm() {
  const key = opt('key');
  const prof = loadProfile(OWNER);
  const it = (prof.stable || []).find((x) => x.key === key);
  if (!it) { console.error(`没有「${key}」这条`); process.exit(2); }
  it.evidence = Math.max(3, it.evidence || 1);
  it.confidence = Math.min(0.95, 0.25 + 0.16 * (it.evidence - 1));
  it.lastConfirmedAt = new Date().toISOString();
  it.confirmedBy = 'owner';
  saveProfile(prof, { reason: `人工确认 ${key}`, action: 'confirm' });
  console.log(`已确认「${key}」，证据 ${it.evidence}，置信 ${it.confidence}`);
}

function cmdExplain() {
  const prof = loadProfile(OWNER);
  console.log('每条画像的来路（能复核才留）：');
  for (const x of prof.stable || []) {
    const pass = (x.evidence || 0) >= 3 && (x.confidence || 0) * (x.decayFactor ?? 1) >= 0.5;
    console.log(`\n  [${pass ? '注入' : '不注入'}] ${x.key}：${x.text}`);
    console.log(`    证据 ${x.evidence} ｜ 置信 ${x.confidence} ｜ 衰减 ${x.decayFactor ?? 1} ｜ 首次 ${String(x.firstSeenAt || '').slice(0, 10)}`);
    if (!pass) console.log(`    原因：${(x.evidence || 0) < 3 ? '证据不足 3 次' : '置信/衰减不达 0.5'}`);
    (x.sources || []).forEach((s) => console.log(`    来源：${s}`));
    (x.conflict || []).forEach((c) => console.log(`    ⚠️ 冲突说法：${c.text}（${c.source}）`));
  }
  const r = prof.rhythm;
  if (r && !r.empty) {
    console.log(`\n  [注入] 作息：${r.samples} 样本 / ${r.sampleDays} 天，纯统计无 LLM`);
    console.log(`    源样本：${JSON.stringify(r.sources || {})}`);
    console.log('    偏差提醒：情绪账本只记「触发记账」的时刻，会偏向情绪波动大的时段；屋里会话是最准的源。');
  }
}

function cmdInject() {
  const prof = pruneRecent(decayStable(loadProfile(OWNER)));
  const txt = renderForPrompt(prof);
  if (txt) process.stdout.write(txt + '\n');
}

// ── 自动抽取：从老大原话里捞偏好句，攒证据（规则版，零 LLM）──
// 为什么先做规则版：LLM 抽取是概率性的，一句「今天先吃辣也行」能被记成「爱吃辣」（Mem0 的记忆幻觉）。
// 规则版只认「第一人称 + 偏好动词」的句式，宁可少抽，不抽错；抽错的代价是画像长期带偏。
const PREF_RULES = [
  { re: /(我|俺)(最|超|特|真|很|挺|也)?(喜欢吃|爱吃|爱喝|喜欢喝|喜欢)/, key: '喜好' },
  { re: /(我|俺)(最|超|特|真|很|挺)?(讨厌|不喜欢|受不了|不吃|不喝|不想吃)/, key: '厌恶' },
  { re: /(我|俺)(最|超|很|特别)?(怕|害怕|不敢)/, key: '忌惮' },
  { re: /(我|俺)(一般|平时|每天|总是|习惯|从来不|很少)/, key: '习惯' },
];

function cmdScan() {
  const days = Number(opt('days', 30));
  const since = Date.now() - days * 86400000;
  const prof = loadProfile(OWNER);
  const stat = { scanned: 0, hit: 0, add: 0, reinforce: 0, conflict: 0 };
  const samples = [];
  let files = [];
  try { files = fs.readdirSync(CONV_DIR).filter((f) => f.endsWith('.jsonl')).sort().slice(-Math.ceil(days * 1.6)); } catch {}
  for (const f of files) {
    const lines = fs.readFileSync(path.join(CONV_DIR, f), 'utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i]) continue;
      let j; try { j = JSON.parse(lines[i]); } catch { continue; }
      if (j.role !== 'user') continue;
      const t = Date.parse(j.occurredAt);
      if (!Number.isFinite(t) || t < since) continue;
      const text = String(j.content || '').replace(/\s+/g, ' ').trim();
      stat.scanned++;
      if (!text || text.length > 30) continue;
      // 严格过滤（12-01 首跑教训：484 句只命中 5 句，且 5 句全是情话）。
      // 「我也喜欢你」「我以前是真的…」被当成了偏好/忌惮——带第二人称的就是对话，不是画像事实。
      if (/你|他|她|咱|吗|呢|吧$|[?？]$/.test(text)) continue;
      if (!/^(我|俺)/.test(text)) continue; // 必须整句以第一人称开头，排除「要是陪我的是你…」这种
      const rule = PREF_RULES.find((r) => r.re.test(text));
      if (!rule) continue;
      stat.hit++;
      // key = 类别 + 句子前 6 字：让「爱吃辣」和「爱喝可乐」各算各的，不互相判冲突
      const key = `${rule.key}:${text.slice(0, 6)}`;
      const source = `${f.replace('.jsonl', '')}:L${i + 1}`;
      const r = noteFact(prof, { key, text: text.slice(0, 60), source, now: t });
      stat[r.action] = (stat[r.action] || 0) + 1;
      if (samples.length < 8) samples.push(`${r.action} ${key} ← ${text.slice(0, 40)}`);
    }
  }
  saveProfile(prof, { reason: `scan 近 ${days} 天：扫 ${stat.scanned} 句，命中 ${stat.hit}`, action: 'scan' });
  console.log(`扫描近 ${days} 天：${stat.scanned} 句 → 命中偏好句 ${stat.hit}`);
  console.log(`  新增 ${stat.add || 0} ｜ 补强 ${stat.reinforce || 0} ｜ 冲突待判 ${stat.conflict || 0}`);
  if (samples.length) { console.log('  样例：'); samples.forEach((s) => console.log('    ' + s)); }
  console.log('  下一步：node scripts/person-model.mjs show 看哪些攒够 3 次进了注入');
}

// ── 自检：证明「桥接里这层到底会不会生效」，四道条件逐条过 ──
function cmdSelfcheck() {
  const cfgPath = path.join(BRIDGE, 'config.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8').replace(/^\uFEFF/, '')); } catch (e) { console.log('✗ 读不到 config.json：' + e.message); }
  const checks = [];
  checks.push(['config.ownerQQ 有值', cfg.ownerQQ || OWNER_QQ, Boolean(cfg.ownerQQ || OWNER_QQ)]);
  // 老大 12-01 定调：画像本地化、按需查，不每轮注入。所以 inject 默认 false 才是对的。
  const injectOn = Boolean(cfg.personModel && cfg.personModel.inject === true);
  checks.push(['注入开关（false=按需查，默认）', injectOn ? 'personModel.inject=true（常驻注入）' : 'false（本地存，她用 person_model_owner 现查）', !injectOn]);
  const qq = String(cfg.ownerQQ || OWNER_QQ);
  const prof = loadProfile(qq);
  checks.push([`画像文件存在（${qq}.json）`, fs.existsSync(path.join(BRIDGE, 'state/person-model', qq + '.json')) ? '有' : '没有', fs.existsSync(path.join(BRIDGE, 'state/person-model', qq + '.json'))]);
  const txt = renderForPrompt(decayStable(pruneRecent(prof)));
  checks.push(['查询时能渲染出内容', txt ? `${txt.length} 字符` : '空', Boolean(txt)]);
  checks.push(['节律样本够（≥3 天）', prof.rhythm && prof.rhythm.sampleDays ? prof.rhythm.sampleDays + ' 天' : '无', Boolean(prof.rhythm && !prof.rhythm.empty && prof.rhythm.sampleDays >= 3)]);
  checks.push(['稳定画像够格进画像', String((prof.stable || []).filter((x) => (x.evidence || 0) >= 3).length) + ' 条', true]);

  console.log('对人画像自检（默认：本地存 + 按需查，不注入）：');
  for (const [name, val, ok] of checks) console.log(`  ${ok ? '✓' : '✗'} ${name}：${val}`);
  console.log('\n老大画像：state/person-model/' + qq + '.json ｜ 她查的入口：MCP person_model_owner');
  console.log('  私聊的她：传 window=private:' + qq + '（prompt 里给了值，群里给不到）｜屋里的她：传小道钥匙');
  console.log('群友画像：同一目录，入口 person_model_read（公开层，不要钥匙）');
  const acc = path.join(BRIDGE, 'state/person-model/access.jsonl');
  let lines = [];
  try { lines = fs.readFileSync(acc, 'utf8').split('\n').filter(Boolean); } catch {}
  const hits = lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  const reads = hits.filter((x) => x.tool === 'owner');
  const notes = hits.filter((x) => x.tool === 'note');
  console.log('\n她查过没有（审计：state/person-model/access.jsonl，只记谁查的、不记内容）：');
  console.log(`  读画像 ${reads.length} 次${reads.length ? '，最近 ' + reads[reads.length - 1].at.slice(0, 16).replace('T', ' ') + '（' + (reads[reads.length - 1].by === 'window' ? '私聊窗口' : '钥匙') + '）' : '——还没查过'}`);
  console.log(`  记印象 ${notes.length} 次${notes.length ? '，最近 ' + notes[notes.length - 1].at.slice(0, 16).replace('T', ' ') : ''}`);
  console.log('查询时才返回的内容：');
  console.log(txt ? txt.split('\n').map((l) => '  ' + l).join('\n') : '  （空——查上面哪条红了）');
}

// ── 群友：公开级，只从群聊消息统计，不碰私密内容 ──
function cmdGroup() {
  let soc = {};
  try { soc = JSON.parse(fs.readFileSync(SOCIAL, 'utf8')).conversations || {}; } catch {}
  const out = [];
  for (const k of Object.keys(soc)) {
    if (!k.startsWith('group:')) continue;
    const by = new Map();
    for (const m of soc[k].recentMessages || []) {
      if (!m || m.isSelf || !Number.isFinite(m.time)) continue;
      const who = m.sender || '?';
      if (!by.has(who)) by.set(who, []);
      by.get(who).push(m.time);
    }
    for (const [who, ts] of by) {
      const r = buildRhythm(ts);
      if (r.empty) continue;
      out.push({ conv: k, who, n: ts.length, peak: (r.peakWindows || [])[0], night: r.nightRate });
    }
  }
  out.sort((a, b) => b.n - a.n);
  console.log('群友活跃画像（只基于群聊最近消息，公开可及）：');
  for (const x of out.slice(0, 20)) {
    console.log(`  ${x.conv} ${x.who}：${x.n} 条 ｜ 常在 ${x.peak || '—'} ｜ 深夜 ${Math.round(x.night * 100)}%`);
  }
  if (!out.length) console.log('  （群聊 recentMessages 里没有可用样本——桥接的最近消息只留 200 条，样本会随时间滚掉）');
}

const map = { build: cmdBuild, show: cmdShow, note: cmdNote, confirm: cmdConfirm, explain: cmdExplain, inject: cmdInject, group: cmdGroup, scan: cmdScan, selfcheck: cmdSelfcheck };
(map[cmd] || cmdShow)();
