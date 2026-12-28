#!/usr/bin/env node
/**
 * session-display-audit.mjs —— DSH 会话列表堆积诊断（只读，不改任何会话）
 *
 * 背景（2026-12-08）：
 *   老大截图问「为什么一堆不该在此区的会话堆在未分组、清理为什么不行、小吉的家没清会不会精神分裂」。
 *   查实的真根因不是桥接清扫没跑，而是：
 *     ① 那批「大善人的养鱼群（旧）」会话**已经在 DSH 归档台账**（workspace.json
 *        global.archivedSessionIds），但 DSH Desktop 会话列表仍按 projcache 投影显示，
 *        没有按归档标记过滤 → 界面看着像没清；桥接清扫判据看到已归档就跳过，是对的。
 *     ② 少数会话标题被写成裸 JSON 数组（titleInput = [{content:...}]），是标题提取 bug。
 *     ③ 「小吉的家」是 DSH home session，不是桥接会话，也走不到桥接清扫；必须保护。
 *
 * 本脚本只做三件事：
 *   - 把 projcache 里每个会话按「已归档 / 活跃 / 标题类型」分类，出只读清单；
 *   - 列出已归档但仍投影显示的会话（界面堆积的根）；
 *   - 检查小吉的家记忆文件存活（证明不会精神分裂）。
 *
 * 用法：
 *   node scripts/session-display-audit.mjs              # 只读诊断
 *   node scripts/session-display-audit.mjs --json       # 机器可读
 *   node scripts/session-display-audit.mjs --selftest   # 自检分类判据（能变红）
 *
 * ⚠️ 本脚本不删、不归档、不重启任何东西；清界面需老大拍板走 DSH 侧路径。
 */

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = process.argv.slice(2);
const AS_JSON = args.includes('--json');
const SELFTEST = args.includes('--selftest');

const HOME = os.homedir();
const DSH = path.join(HOME, '.dsh');
const WS_FILE = path.join(DSH, 'storages', 'workspace.json');
const PC_DIR = path.join(DSH, 'storages', 'session_projcache', 'sessions');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const STATE = path.join(ROOT, 'state', 'sessions.json');

const HOME_SESSION = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';
const MEMORY_FILES = [
  ['我们的记忆.md', path.join(DSH, 'worlds/default/room/我们的记忆.md')],
  ['memory-digest.jsonl', path.join(DSH, 'worlds/default/memory-digest.jsonl')],
  ['shared-journal.jsonl', path.join(DSH, 'worlds/default/shared-journal.jsonl')],
  ['archive.sqlite', path.join(DSH, 'worlds/default/archive.sqlite')],
  ['memory.db', path.join(ROOT, 'state/xiaoji-memory/memory.db')],
];

const readJson = (p, dflt) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return dflt; } };
const sidOf = (fn) => fn.endsWith('.json') ? fn.slice(0, -5) : fn;

/** 分类判据：抽成纯函数，selftest 可注入假数据验证 */
export function classifySession({ id, title, archived, active }) {
  if (id === HOME_SESSION) return 'home-protected';
  if (active.has(id)) return 'active';
  if (archived.has(id)) {
    if (/^\[\s*\{/.test(title) || (title.includes('"content"') && title.startsWith('['))) return 'archived-rawtitle';
    if (/[（(]旧[）)]/.test(title)) return 'archived-old';
    return 'archived-other';
  }
  if (/^\[\s*\{/.test(title) || (title.includes('"content"') && title.startsWith('['))) return 'orphan-rawtitle';
  return 'orphan';
}

function titleOf(rec) {
  const t = rec?.rows?.title;
  if (typeof t === 'string') return t;
  if (t && typeof t === 'object') return typeof t.val === 'string' ? t.val : '';
  return '';
}

function cwdOf(rec) {
  const c = rec?.identity?.cwd;
  return typeof c === 'string' ? c : '';
}

function main() {
  if (SELFTEST) {
    const archived = new Set(['session-aaa', 'session-bbb']);
    const active = new Set(['session-ccc']);
    const cases = [
      [{ id: HOME_SESSION, title: '小吉的家', archived, active }, 'home-protected'],
      [{ id: 'session-aaa', title: '大善人的养鱼群（旧）', archived, active }, 'archived-old'],
      [{ id: 'session-bbb', title: '[{"content":"引气入体","source_id":"1"}]', archived, active }, 'archived-rawtitle'],
      [{ id: 'session-ccc', title: '正常会话', archived, active }, 'active'],
      [{ id: 'session-ddd', title: '没人管的', archived, active }, 'orphan'],
    ];
    let pass = 0;
    for (const [input, want] of cases) {
      const got = classifySession(input);
      if (got !== want) { console.error(`FAIL want=${want} got=${got}`); process.exit(1); }
      pass++;
    }
    // 反向：把已归档标记去掉，判据必须跟着变（证明不是写死）
    if (classifySession({ id: 'session-aaa', title: '大善人的养鱼群（旧）', archived: new Set(), active: new Set() }) !== 'orphan') {
      console.error('FAIL 反向注入：去掉归档标记后应判 orphan'); process.exit(1);
    }
    console.log(`selftest PASS ${pass + 1}/${pass + 1}`);
    process.exit(0);
  }

  const ws = readJson(WS_FILE, {});
  const archived = new Set(ws?.global?.archivedSessionIds || []);
  const active = new Set(Object.values(readJson(STATE, {})?.sessions || {}));

  const buckets = {};
  const rows = [];
  let total = 0;
  if (fs.existsSync(PC_DIR)) {
    for (const fn of fs.readdirSync(PC_DIR)) {
      if (!fn.endsWith('.json')) continue;
      total++;
      const id = sidOf(fn);
      const rec = readJson(path.join(PC_DIR, fn), {})?.record;
      const title = titleOf(rec);
      const cwd = cwdOf(rec);
      const kind = classifySession({ id, title, archived, active });
      buckets[kind] = (buckets[kind] || 0) + 1;
      if (kind === 'archived-old' || kind === 'archived-rawtitle' || kind === 'orphan-rawtitle') {
        rows.push({ id, kind, title: title.slice(0, 50), cwd: cwd.slice(-42) });
      }
    }
  }

  const mem = MEMORY_FILES.map(([name, p]) => {
    try { const st = fs.statSync(p); return { name, ok: st.size > 0, size: st.size }; }
    catch { return { name, ok: false, size: 0 }; }
  });
  const homeOk = mem.every((m) => m.ok);

  if (AS_JSON) {
    console.log(JSON.stringify({ total, archivedCount: archived.size, activeCount: active.size, buckets, problemRows: rows, home: { ok: homeOk, files: mem } }, null, 2));
    return;
  }

  console.log('=== DSH 会话列表堆积诊断（只读，未动任何会话）===');
  console.log(`projcache 会话总数 ${total} ｜ 归档台账 ${archived.size} ｜ 活跃映射 ${active.size}`);
  console.log('--- 分类统计 ---');
  for (const [k, v] of Object.entries(buckets).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${k.padEnd(20)} ${v}`);
  }
  const stacked = (buckets['archived-old'] || 0) + (buckets['archived-rawtitle'] || 0);
  console.log(`--- 界面堆积根：已归档但仍投影显示 ${stacked} 条（前 8 条）---`);
  for (const r of rows.filter((x) => x.kind.startsWith('archived')).slice(0, 8)) {
    console.log(`  ${r.id.slice(0, 22)} | ${r.title} | ${r.cwd}`);
  }
  console.log(`--- 裸 JSON 标题 ${rows.filter((x) => x.kind.includes('rawtitle')).length} 条 ---`);
  for (const r of rows.filter((x) => x.kind.includes('rawtitle')).slice(0, 8)) {
    console.log(`  ${r.id.slice(0, 22)} | ${r.title}`);
  }
  console.log('--- 小吉的家（保护，不碰）---');
  console.log(`  记忆文件 ${homeOk ? '全部存活' : '有缺失'}：${mem.map((m) => `${m.name}${m.ok ? '✓' : '✗'}`).join('  ')}`);
  console.log('  home session 走 DSH，不走桥接清扫；换 id = 653 轮历史不可见，禁止清理。');
  console.log('--- 结论 ---');
  console.log('  已归档仍显示 = DSH 展示层没按 archivedSessionIds 过滤；桥接清扫判据是对的，改桥接没用。');
  console.log('  本脚本只读；清界面需老大拍板走 DSH 侧路径（重启重读 / 界面手动），不在桥接侧擅动。');
}

main();
