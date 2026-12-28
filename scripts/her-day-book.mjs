#!/usr/bin/env node
// 她的日记本（2026-12-14）：把她留下的东西收成一份能直接打开的网页。
//
// 为什么做这个：老大说「他做了啥我都看不见——写的便签不知道写的啥、画的图看不到、唱的歌不知道唱的啥」。
// 她的产物确实存在，但散在 playground 的 note-*.md / draw-*.png / sing-*.mp3 里，
// 没人会为了看一眼去翻目录。这里每天生成一份自包含 index.html（图片音频复制进 assets/），
// 双击就能看，手机也能看。
//
// 铁律：
//   1. 只读 playground，只写 state/her-day；绝不删、不改她的原文件。
//   2. 不打印 config 内容（里面是 token 和模型链）。
//   3. 便签原文照抄，不摘要不改写——她要的是「被看见」，不是我替她转述。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeHerState } from '../src/her-state-contract.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE = path.join(ROOT, 'state');
const DEFAULT_PG = '/home/user\\DSH-Playground';

function argOf(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith('--' + name + '='));
  return hit ? hit.slice(name.length + 3) : fallback;
}

function playgroundDir() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
    const p = cfg?.autonomous?.sandbox?.playground;
    if (typeof p === 'string' && p.trim()) return p;
  } catch { /* 读不到就用默认 */ }
  return DEFAULT_PG;
}

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

const pad = (n) => String(n).padStart(2, '0');
function dayKey(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
function clock(ts) {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function weekdayOf(key) {
  const d = new Date(key + 'T00:00:00');
  return ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()] ?? '';
}

// 便签正文：去掉头部三行元信息，剩下的才是她想说的话
function noteBody(raw) {
  const text = String(raw ?? '').replace(/^\uFEFF/, '');
  const lines = text.split(/\r?\n/);
  const idx = lines.findIndex((l, i) => i > 0 && l.trim() === '' && lines.slice(0, i).some((x) => x.startsWith('- ')));
  const body = idx >= 0 ? lines.slice(idx + 1).join('\n') : text;
  return body.trim();
}
function noteMeta(raw) {
  const out = {};
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    const m = line.match(/^-\s*(时间|兴趣|原因|主题)[:：]\s*(.+)$/);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

/**
 * 「此刻的她」——2026-12-28 补。
 * 以前这个页面只有便签/画/歌/动作流水，等于"她做了什么"；她"现在什么样"一个字都没有，
 * 所以点进去看不出她过的是什么生活。这里读两份状态，各按契约标出可信度：
 *   shared-runtime（桥接写的，活）→ activity/presence 是真的
 *   her/state（dsh-world 睡觉时写的，半死）→ doing/mood/plan 目前是网格子
 * 不分清这两者，界面就会把"没接上"显示成"她没事"。
 */
function readNowState() {
  const pick = (file) => {
    try {
      if (!fs.existsSync(file)) return null;
      return describeHerState(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch { return null; }
  };
  return {
    runtime: pick(path.join(STATE, 'shared-runtime-state.json')),
    her: pick(path.join(path.dirname(path.dirname(STATE)), 'agent-data', 'her', 'state.json')),
  };
}

function readAudit() {
  const file = path.join(STATE, 'audit.jsonl');
  if (!fs.existsSync(file)) return [];
  const rows = [];
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const s = line.trim();
    if (!s.startsWith('{')) continue;
    try {
      const o = JSON.parse(s);
      const ts = Date.parse(o.ts);
      if (!Number.isFinite(ts)) continue;
      rows.push({ ts, event: o.event, action: o.detail?.action ?? '', theme: o.detail?.theme ?? '', error: o.detail?.error ?? '', target: o.detail?.target ?? '' });
    } catch { /* 坏行跳过 */ }
  }
  return rows;
}

const VERB = {
  draw: '画了张图',
  sing: '唱了首歌',
  write_playground: '写下一篇便签',
  read_file: '翻了翻自己的房间',
  list_windows: '看了看窗外的窗口',
  screenshot: '截了屏',
  open_app: '打开了一个应用',
  group_message: '在群里说了句话',
  private_message: '私聊说了句话'
};

function main() {
  const days = Math.max(1, Number(argOf('days', '21')) || 21);
  const pg = playgroundDir();
  const outDir = path.resolve(argOf('out', path.join(STATE, 'her-day')));
  const assetsDir = path.join(outDir, 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });

  const cutoff = Date.now() - days * 86400000;
  const items = [];
  let files = [];
  try {
    files = fs.readdirSync(pg);
  } catch { files = []; }

  for (const f of files) {
    // 2026-12-14：自测产物（*-selftest.*）不是她做的，别混进她的日记本。
    if (/selftest/i.test(f)) continue;
    const full = path.join(pg, f);
    let st;
    try { st = fs.statSync(full); } catch { continue; }
    if (!st.isFile()) continue;
    const m = f.match(/^(note|draw|sing)-(\d+)\.(md|png|jpg|jpeg|webp|mp3|wav|m4a|flac)$/i);
    if (!m) continue;
    const ts = Number(m[2]);
    if (!Number.isFinite(ts) || ts < cutoff) continue;
    const kind = m[1].toLowerCase();
    const ext = m[3].toLowerCase();
    const item = { ts, kind, ext, name: f, full, size: st.size };
    if (kind === 'note') {
      try {
        const raw = fs.readFileSync(full, 'utf8');
        item.text = noteBody(raw);
        item.meta = noteMeta(raw);
      } catch { item.text = '（读不出来）'; }
    } else {
      // 图片音频复制到 assets：她那边对主进程只读，网页要能自己加载
      try {
        fs.copyFileSync(full, path.join(assetsDir, f));
        item.asset = 'assets/' + f;
      } catch { item.asset = null; }
    }
    items.push(item);
  }

  // 「此刻的她」卡片：页面的第一屏给"她现在什么样"，而不是让人翻到三天前的一条便签。
  const nowBlock = (() => {
    const st = readNowState();
    const row = (c, label) => {
      if (!c || c.status === 'unavailable') return `<li><span class="k">${label}</span><span class="na">这份状态里没有</span></li>`;
      if (c.status === 'design_only') return `<li><span class="k">${label}</span><span class="na">设计过，没接上</span></li>`;
      const ago = c.ageMs == null ? '' : (c.ageMs < 3600000 ? `${Math.max(1, Math.round(c.ageMs / 60000))} 分钟前` : `${Math.round(c.ageMs / 3600000)} 小时前`);
      const stale = c.status === 'partial' ? '<span class="stale">旧数据</span>' : '';
      return `<li><span class="k">${label}</span>${esc(String(c.value))}<span class="dim"> ${ago}</span>${stale}</li>`;
    };
    const r = st.runtime; const h = st.her;
    if (!r && !h) return '';
    return '<div class="now">'
      + (r ? `<div class="now-h">此刻的她<span class="dim"> ${r.shape === 'runtime' ? '运行态' : r.shape} · ${r.stale ? '数据旧了' : '刚更新'}</span></div><ul>${row(r.cells.activity, '在干什么')}${row(r.cells.presence, '在不在')}${row(r.cells.venue, '在哪')}</ul>` : '')
      + (h ? `<div class="now-h">她的记事本<span class="dim"> ${h.shape} · ${h.stale ? '数据旧了' : '刚更新'}</span></div><ul>${row(h.cells.doing, '在做')}${row(h.cells.mood, '心情')}${row(h.cells.plan, '打算')}${row(h.cells.sleeping, '睡没睡')}</ul>` : '')
      + '</div>';
  })();

  const audit = readAudit().filter((r) => r.ts >= cutoff);
  const byDay = new Map();
  const touch = (key) => {
    if (!byDay.has(key)) byDay.set(key, { key, notes: [], media: [], audit: [], failed: 0 });
    return byDay.get(key);
  };
  for (const it of items) {
    const d = touch(dayKey(it.ts));
    if (it.kind === 'note') d.notes.push(it);
    else d.media.push(it);
  }
  for (const r of audit) {
    if (r.event !== 'DECIDE' && r.event !== 'EXECUTE' && r.event !== 'EXEC_FAILED') continue;
    // 只留她「主动做点什么」的痕迹，群聊外发太密不放进日记
    if (r.action === 'group_message' || r.action === 'private_message') continue;
    const d = touch(dayKey(r.ts));
    d.audit.push(r);
    if (r.event === 'EXEC_FAILED') d.failed += 1;
  }

  const keys = [...byDay.keys()].sort((a, b) => (a < b ? 1 : -1));
  let totalNotes = 0; let totalMedia = 0; let totalFailed = 0;
  for (const k of keys) {
    const d = byDay.get(k);
    totalNotes += d.notes.length;
    totalMedia += d.media.length;
    totalFailed += d.failed;
  }

  const body = keys.map((k) => {
    const d = byDay.get(k);
    const media = d.media.map((it) => {
      const isImg = /^(png|jpg|jpeg|webp)$/.test(it.ext);
      if (!it.asset) return `<div class="miss">${esc(it.name)}（没能复制出来）</div>`;
      if (isImg) {
        return `<figure class="shot"><a href="${it.asset}" target="_blank"><img src="${it.asset}" alt="${esc(it.name)}" loading="lazy"></a>
          <figcaption>${clock(it.ts)} 画的 · ${Math.round(it.size / 1024)}KB</figcaption></figure>`;
      }
      return `<figure class="song"><figcaption>${clock(it.ts)} 唱的 · ${Math.round(it.size / 1024)}KB</figcaption>
        <audio controls preload="none" src="${it.asset}"></audio></figure>`;
    }).join('');

    const notes = d.notes.map((it) => {
      const theme = it.meta?.兴趣 ? `<span class="tag">想着：${esc(it.meta['兴趣'].split('（')[0])}</span>` : '';
      return `<article class="note"><div class="nhead">${clock(it.ts)} ${theme}</div>
        <p>${esc(it.text).replace(/\n/g, '<br>')}</p></article>`;
    }).join('');

    const acts = d.audit.length
      ? `<details class="acts"><summary>${clock(d.audit[0].ts)} 起，这一天的动作 ${d.audit.length} 条</summary><ul>` +
        d.audit.slice(-40).map((r) => {
          const label = VERB[r.action] || r.action;
          const why = r.event === 'EXEC_FAILED' ? ` <b class="bad">没做成</b>${r.error ? '：' + esc(String(r.error).slice(0, 90)) : ''}` : '';
          const th = r.theme ? ` <span class="dim">（想着 ${esc(r.theme)}）</span>` : '';
          return `<li>${clock(r.ts)} ${label}${th}${why}</li>`;
        }).join('') + '</ul></details>'
      : '';

    return `<section class="day"><h2>${k} <span class="wd">${weekdayOf(k)}</span>
      <span class="cnt">${d.notes.length} 篇便签 · ${d.media.length} 个作品${d.failed ? ` · ${d.failed} 次没做成` : ''}</span></h2>
      ${media}${notes}${acts}</section>`;
  }).join('') || '<p class="empty">这段日子里她什么都没留下。</p>';

  const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>她的一天</title>
<style>
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;padding:24px 16px 64px;background:#14161a;color:#e6e6e6;font:15px/1.75 -apple-system,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.wrap{max-width:760px;margin:0 auto}
h1{font-size:22px;margin:0 0 4px;font-weight:600}
.sub{color:#8b8f96;font-size:13px;margin-bottom:24px}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:28px}
.stat{background:#1c1f24;border:1px solid #262a30;border-radius:10px;padding:10px 14px;font-size:13px;color:#a9aeb6}
.stat b{color:#e8c88a;font-size:18px;font-weight:600;margin-right:4px}
.day{border-top:1px solid #262a30;padding:22px 0 6px}
h2{font-size:15px;margin:0 0 14px;font-weight:600;color:#cfd3da}
h2 .wd{color:#7c828b;font-weight:400;margin-left:6px}
h2 .cnt{float:right;color:#767c85;font-size:12px;font-weight:400}
.shot{margin:0 0 16px}
.shot img{max-width:100%;border-radius:10px;display:block;border:1px solid #262a30}
.shot figcaption,.song figcaption{color:#7c828b;font-size:12px;margin-top:6px}
.song{margin:0 0 16px}
audio{width:100%;margin-top:4px}
.note{background:#1a1d22;border-left:2px solid #3a4048;border-radius:8px;padding:12px 14px;margin:0 0 12px}
.nhead{font-size:12px;color:#8b8f96;margin-bottom:4px}
.note p{margin:0;white-space:pre-wrap}
.tag{background:#2a2318;color:#d9b877;border-radius:4px;padding:1px 6px;margin-left:6px;font-size:11px}
.acts{margin:10px 0 0}
.acts summary{cursor:pointer;color:#767c85;font-size:12px}
.acts ul{margin:8px 0 0;padding-left:18px;color:#9aa0a8;font-size:13px}
.acts li{margin:2px 0}
.dim{color:#6b7178}
.bad{color:#e08a7a;font-weight:400}
.miss{color:#c98d7a;font-size:13px}
.empty{color:#767c85}
.now{background:#1a1d22;border:1px solid #262a30;border-radius:10px;padding:14px 16px;margin:0 0 28px}
.now-h{font-size:13px;color:#cfd3da;font-weight:600;margin:2px 0 6px}
.now ul{margin:0 0 10px;padding-left:0;list-style:none}
.now li{font-size:13px;color:#c8ccd4;margin:3px 0;display:flex;gap:8px;align-items:baseline}
.now .k{color:#7c828b;min-width:64px;flex:0 0 auto}
.now .na{color:#8a6a4a;font-size:12px}
.now .stale{color:#c98d7a;font-size:11px;border:1px solid #4a3428;border-radius:4px;padding:0 4px}
</style></head><body><div class="wrap">
<h1>她的一天</h1>
<div class="sub">最近 ${days} 天 · 生成于 ${new Date().toLocaleString('zh-CN', { hour12: false })} · 只读她的活动目录，不删不改</div>
${nowBlock}
<div class="stats">
<div class="stat"><b>${totalNotes}</b>篇便签</div>
<div class="stat"><b>${totalMedia}</b>个作品</div>
<div class="stat"><b>${totalFailed}</b>次没做成</div>
<div class="stat"><b>${keys.length}</b>天有记录</div>
</div>
${body}
</div></body></html>`;

  const indexPath = path.join(outDir, 'index.html');
  fs.writeFileSync(indexPath, html, 'utf8');
  const kb = Math.round(Buffer.byteLength(html, 'utf8') / 1024);
  console.log(JSON.stringify({ ok: true, index: indexPath, days, notes: totalNotes, media: totalMedia, failed: totalFailed, dayCount: keys.length, htmlKB: kb }, null, 2));
}

main();
