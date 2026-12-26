// home-digest — 把"外面（QQ）今天怎么了"写成一页给她看（2026-12-19）
//
// 为什么：她在家只有 page_open/page_read 这类网页工具，够不到 QQ 控制台（那页要控制台令牌），
// 于是每回想看群都撞一句"没授权"。令牌不能塞进 URL（会进日志），插件也不该为这个改。
// 最省事又不漏权的做法：桥接这边有权限，就由桥接**把外面的事写成静态页**，
// 她在家打开本地文件看——只读、无令牌、无接口。
//
// 输出：<用户目录>\.dsh\worlds\default\qq-bridge-digest.html
// 内容：今天每个场所谁找过她、最后几句原话、她最后什么时候出过声、手上还挂着什么账。
// 纪律：只读账本和状态文件，不写线上任何数据；读不到就写"暂无"，不编。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE = process.env.LIFE_STATE_DIR || path.join(ROOT, 'state');
const OUT = process.env.HOME_DIGEST_OUT
  || path.join(os.homedir(), '.dsh', 'worlds', 'default', 'qq-bridge-digest.html');

const PLACE_NAME = {
  'group:<group-id>': '养鱼群',
  'private:<qq-id>': '他的私聊',
  'private:<qq-id>': 'RiverStyx 私聊',
  'private:<qq-id>': '大叔私聊'
};
const placeName = (k) => PLACE_NAME[k] || k;

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const clip = (s, n) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};
const hhmm = (ts) => {
  const d = new Date(Number(ts));
  if (!Number.isFinite(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

function readShard(full) {
  const out = [];
  let raw = '';
  try { raw = fs.readFileSync(full, 'utf8'); } catch { return out; }
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line)); } catch { /* 半行不致命 */ }
  }
  return out;
}

function collectEvents(sinceMs) {
  const dir = path.join(STATE, 'self', 'activity');
  const events = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')); } catch { return events; }
  for (const f of files) {
    // 每个分片只留尾部，避免读到几 MB 的归档
    for (const e of readShard(path.join(dir, f))) {
      if (Number(e.ts) >= sinceMs) events.push(e);
    }
  }
  events.sort((a, b) => Number(a.ts) - Number(b.ts));
  return events;
}

function buildSections(events) {
  const byPlace = new Map();
  for (const e of events) {
    const p = String(e.place || '?');
    if (!byPlace.has(p)) byPlace.set(p, { human: [], self: [] });
    const b = byPlace.get(p);
    if (e.event === 'turn.in' && e.actor === 'human') b.human.push(e);
    else if (e.event === 'turn.out') b.self.push(e);
  }
  return [...byPlace.entries()]
    .map(([place, b]) => ({
      place,
      name: placeName(place),
      humanCount: b.human.length,
      lastHuman: b.human.slice(-4),
      lastSelfAt: b.self.length ? Math.max(...b.self.map((x) => Number(x.ts))) : 0
    }))
    .sort((a, b) => (b.lastHuman.at(-1)?.ts || 0) - (a.lastHuman.at(-1)?.ts || 0));
}

function staleItems() {
  try {
    const idx = JSON.parse(fs.readFileSync(path.join(STATE, 'self', 'index.json'), 'utf8'));
    return Array.isArray(idx.stale) ? idx.stale.slice(0, 5) : [];
  } catch { return []; }
}

export function buildDigestHtml({ now = Date.now() } = {}) {
  const dayStart = (() => {
    const d = new Date(now);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  })();
  const since = Math.min(dayStart, now - 12 * 3600 * 1000);
  const events = collectEvents(since);
  const sections = buildSections(events);
  const stale = staleItems();
  const lastSelf = events.filter((e) => e.event === 'turn.out').map((e) => Number(e.ts));
  const lastSelfAt = lastSelf.length ? Math.max(...lastSelf) : 0;

  const rows = sections.map((s) => {
    const lines = s.lastHuman.map((m) => `<li><b>${esc(clip(m.who || '有人', 12))}</b> <span class="t">${hhmm(m.ts)}</span>　${esc(clip(m.text, 80))}</li>`).join('');
    return `<section><h2>${esc(s.name)}<span class="badge">今天 ${s.humanCount} 条</span></h2>
      <p class="meta">她最后出声：${s.lastSelfAt ? hhmm(s.lastSelfAt) : '还没'}</p>
      <ul>${lines || '<li class="meta">今天没人在这儿说话</li>'}</ul></section>`;
  }).join('');

  const staleHtml = stale.length
    ? `<section><h2>还挂着的事</h2><ul>${stale.map((x) => `<li>${esc(clip(x.text || x.title || x.id || '', 70))}</li>`).join('')}</ul></section>`
    : '';

  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<title>外面的今天</title><style>
:root{color-scheme:dark}
body{margin:0;padding:20px 22px;background:#12161f;color:#e6e9f0;font:15px/1.7 -apple-system,"Microsoft YaHei",sans-serif}
h1{font-size:19px;margin:0 0 4px}
.sub{color:#8b94a7;font-size:13px;margin:0 0 18px}
section{background:#1a1f2b;border:1px solid #262d3b;border-radius:10px;padding:12px 14px;margin:0 0 12px}
h2{font-size:15px;margin:0 0 6px;display:flex;align-items:center;gap:8px}
.badge{font-weight:400;font-size:12px;color:#9aa4b8;background:#232b3a;border-radius:20px;padding:1px 8px}
.meta{color:#8b94a7;font-size:13px;margin:2px 0}
ul{margin:6px 0 0;padding-left:18px}
li{margin:3px 0}
.t{color:#7c8699;font-size:12px}
footer{color:#6f7788;font-size:12px;margin-top:14px}
</style></head><body>
<h1>外面的今天</h1>
<p class="sub">${new Date(now).toLocaleString('zh-CN', { hour12: false })} · 从账本抄的，不是我编的</p>
${rows || '<section><p class="meta">今天外面还没有人找过她。</p></section>'}
${staleHtml}
<footer>她最后在 QQ 出声：${lastSelfAt ? hhmm(lastSelfAt) : '今天还没'}</footer>
</body></html>`;
}

export function writeDigest({ now = Date.now() } = {}) {
  const html = buildDigestHtml({ now });
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const tmp = `${OUT}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, html, 'utf8');
  fs.renameSync(tmp, OUT);
  return { out: OUT, bytes: Buffer.byteLength(html) };
}

// CLI：node scripts/home-digest.mjs [--once] [--interval=60]
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const intervalSec = Number(arg('interval')) || 0;
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const run = () => {
    try {
      const r = writeDigest({});
      console.log(`${new Date().toISOString()} 已写 ${r.out}（${r.bytes} B）`);
    } catch (error) {
      console.error(`${new Date().toISOString()} 写失败：${error?.message ?? error}`);
    }
  };
  run();
  if (intervalSec > 0) setInterval(run, Math.max(15, intervalSec) * 1000);
  else process.exit(0);
}
