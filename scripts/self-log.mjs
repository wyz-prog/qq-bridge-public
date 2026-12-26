#!/usr/bin/env node
/**
 * 她的账本 CLI。
 *
 *   node scripts/self-log.mjs append --event turn.in --place group:123 --who 白衣 --text "…"
 *   node scripts/self-log.mjs tail --n 20
 *   node scripts/self-log.mjs project      # 重算 state.md / commitments.md / index.json
 *   node scripts/self-log.mjs state        # 打印此刻的账
 *   node scripts/self-log.mjs check        # 幂等自检（重算两次必须逐字一致）
 *   node scripts/self-log.mjs seed         # 一次性把 social-v2 的近期消息导进来打底
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { appendSelfEvent, readSelfEvents, reduceSelf as _reduceSelf, selfLogStats } from '../src/self/self-log.js';
import { projectSelf, readSelfBrief } from '../src/self/self-project.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE_DIR = path.join(ROOT, 'state');

function arg(name, def = '') {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? String(process.argv[i + 1] ?? def) : def;
}

function fmt(ts) {
  const d = new Date(Number(ts) + 8 * 3600 * 1000);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

const cmd = process.argv[2] || 'state';

if (cmd === 'append') {
  const r = appendSelfEvent(STATE_DIR, {
    event: arg('event'),
    place: arg('place', 'self'),
    actor: arg('actor', ''),
    who: arg('who'),
    text: arg('text'),
    ref: arg('ref'),
    due: arg('due'),
    src: arg('src', 'cli')
  });
  if (!r.ok) {
    console.error(`写了没成：${r.reason}`);
    process.exit(1);
  }
  const pr = projectSelf(STATE_DIR);
  console.log(`记下了 ${r.event.event} @ ${r.event.place}；投影 ${pr.ok ? '已重算' : `没重算（${pr.reason}）`}`);
  process.exit(0);
}

if (cmd === 'tail') {
  const n = Number(arg('n', '20')) || 20;
  for (const e of readSelfEvents(STATE_DIR, { limit: n })) {
    console.log(`${fmt(e.ts)} ${e.event} ${e.place} ${e.who ? `${e.who}:` : ''} ${e.text || ''}`);
  }
  process.exit(0);
}

if (cmd === 'project') {
  const r = projectSelf(STATE_DIR);
  console.log(r.ok ? `投影好了：${r.counts ? JSON.stringify(r.counts) : ''} hash=${r.hash}` : `投影失败：${r.reason}`);
  process.exit(r.ok ? 0 : 1);
}

if (cmd === 'state') {
  const p = path.join(STATE_DIR, 'self', 'state.md');
  try {
    console.log(fs.readFileSync(p, 'utf8'));
  } catch {
    console.log('还没有投影，先跑 node scripts/self-log.mjs project');
  }
  const brief = readSelfBrief(STATE_DIR);
  if (brief) console.log(`\n唤醒用 brief：${brief}`);
  process.exit(0);
}

if (cmd === 'check') {
  const a = projectSelf(STATE_DIR);
  const first = fs.readFileSync(path.join(STATE_DIR, 'self', 'state.md'), 'utf8');
  const b = projectSelf(STATE_DIR, { now: 1 });
  const second = fs.readFileSync(path.join(STATE_DIR, 'self', 'state.md'), 'utf8');
  const stats = selfLogStats(STATE_DIR);
  const same = first === second && a.hash === b.hash;
  console.log(`${same ? '✅' : '❌'} 幂等：两次投影 ${same ? '逐字一致' : '不一致'}`);
  console.log(`${stats.total > 0 ? '✅' : '❌'} 日志：${stats.total} 条${stats.total ? `，${fmt(stats.first)} → ${fmt(stats.last)}` : ''}`);
  process.exit(same ? 0 : 1);
}

if (cmd === 'seed') {
  // 只打底，不是真相：social-v2 里的近期消息一次性搬进账本，标 src=bootstrap。
  // id 用确定性哈希，重复跑不会重复记。
  const file = path.join(STATE_DIR, 'social-v2.json');
  let st = {};
  try { st = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { }
  const convs = st?.conversations && typeof st.conversations === 'object' ? st.conversations : {};
  let added = 0;
  for (const [key, conv] of Object.entries(convs)) {
    const msgs = Array.isArray(conv?.recentMessages) ? conv.recentMessages.slice(-40) : [];
    for (const m of msgs) {
      const txt = String(m?.plain ?? m?.text ?? '').trim();
      if (!txt) continue;
      const at = Number(m?.time) || Date.now();
      // id 与旁路采集器（self-log-tap.mjs）用同一套哈希：打底和实时采集撞车时自动去重。
      const id = `tap-${crypto.createHash('sha1').update(`${key}|${m?.seq ?? ''}|${at}|${m?.isSelf ? 1 : 0}|${txt}`).digest('hex').slice(0, 16)}`;
      const r = appendSelfEvent(STATE_DIR, {
        id,
        at,
        event: m?.isSelf ? 'turn.out' : 'turn.in',
        place: key,
        actor: m?.isSelf ? 'self' : 'human',
        who: m?.isSelf ? '' : String(m?.sender ?? ''),
        text: txt,
        src: 'bootstrap'
      });
      if (r.ok) added += 1;
    }
  }
  const pr = projectSelf(STATE_DIR);
  console.log(`打底导入 ${added} 条（重复的会按 id 去重）；投影 ${pr.ok ? '已重算' : `失败（${pr.reason}）`}`);
  process.exit(0);
}

console.log('用法：append | tail | project | state | check | seed');
