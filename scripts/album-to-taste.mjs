#!/usr/bin/env node
/**
 * album-to-taste.mjs — 把她相册里带 feeling 标记的照片回流入好恶账本（2026-12-14）。
 *
 * 用法：
 *   node scripts/album-to-taste.mjs                  # 默认 dry-run：只打印将写入什么，不落盘
 *   node scripts/album-to-taste.mjs --apply          # 真写 state/taste.json + 更新游标
 *   node scripts/album-to-taste.mjs --since=2026-12-01   # 回溯：只收该日（含）之后
 *   ALBUM_DB=/path/album.sqlite node scripts/album-to-taste.mjs   # 换相册库位置
 *
 * 边界：
 *   · 相册 sqlite 只读打开（readOnly:true），绝不写 ~/.dsh 下任何文件。
 *   · 默认 dry-run，不加 --apply 不写 taste.json、不更新游标。
 *   · 判读逻辑全在 src/taste-scene-lib.js（纯函数），本脚本只做 I/O 壳。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createTasteStore } from '../src/taste/taste-lib.js';
import { planAlbumRecords } from '../src/taste/taste-scene-lib.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DEFAULT_DB = process.env.ALBUM_DB || '/home/user/.dsh/worlds/default/photos/album.sqlite';
const TASTE_FILE = path.join(ROOT, 'state', 'taste.json');
const CURSOR_FILE = path.join(ROOT, 'state', 'taste-album-cursor.json');

// ── 参数解析（--flag value 与 --flag=value 都收）─────────────────────────────
const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
function getFlag(name) {
  const i = argv.indexOf(name);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('-')) return argv[i + 1];
  const hit = argv.find((a) => a.startsWith(`${name}=`));
  return hit ? hit.slice(name.length + 1) : '';
}

if (has('--help') || has('-h')) {
  console.log(`album-to-taste — 相册照片回流好恶账本

  node scripts/album-to-taste.mjs                 dry-run（默认，不落盘）
  node scripts/album-to-taste.mjs --apply          真写账本 + 更新游标
  node scripts/album-to-taste.mjs --since=YYYY-MM-DD   回溯补账
  ALBUM_DB=<路径>  指定相册库（默认 /home/user/.dsh/worlds/default/photos/album.sqlite）
`);
  process.exit(0);
}

const apply = has('--apply');
const dry = has('--dry-run');
if (apply && dry) {
  console.error('--apply 与 --dry-run 互斥：二选一（不加参数默认就是 dry-run）。');
  process.exit(2);
}
const since = getFlag('--since');

// ── 相册不存在：人话提示，退出码 0（不是错误，她还没收过图而已）─────────────
if (!fs.existsSync(DEFAULT_DB)) {
  console.log(`相册库还没找到：${DEFAULT_DB}`);
  console.log('（她还没收过照片，或库在别处时用 ALBUM_DB 指定。）');
  process.exit(0);
}

// ── 只读扫描：readOnly:true，绝不写相册本体 ─────────────────────────────────
let rows = [];
try {
  const db = new DatabaseSync(DEFAULT_DB, { readOnly: true });
  try {
    rows = db.prepare('SELECT id,savedAt,description,tags FROM photos ORDER BY savedAt ASC').all();
  } finally {
    db.close();
  }
} catch (error) {
  console.log(`相册库读不出来（只读模式，未做任何写入）：${error?.message || error}`);
  process.exit(0);
}

// ── 幂等游标：记最后处理到的 savedAt + id，重跑不重复入账 ───────────────────
let cursor = null;
try {
  const parsed = JSON.parse(fs.readFileSync(CURSOR_FILE, 'utf8'));
  if (parsed && typeof parsed === 'object' && parsed.savedAt) cursor = parsed;
} catch { /* 没有游标 = 从头扫 */ }

const { records, nextCursor, scanned, noFeelingCount } = planAlbumRecords(rows, cursor, { since });

if (!records.length) {
  const why = scanned === 0
    ? '没有新照片需要检查（游标已覆盖全部，或 --since 之前没有照片）。'
    : `扫了 ${scanned} 张，其中 ${noFeelingCount} 张没有她亲手打的 feeling 标记（like/dislike），没有要入账的口味。`;
  console.log(`相册回流：${why}`);
  console.log('（meh 与无标记的照片不记偏好，这是设计，不是漏。）');
  process.exit(0);
}

// ── 明细：dry-run 与 apply 都先打印，apply 前可肉眼复核 ─────────────────────
console.log(apply
  ? `—— --apply：准备写入 ${records.length} 条 ——`
  : `—— dry-run：将写入 ${records.length} 条（不落盘）——`);
for (const r of records) {
  const sign = r.sentiment > 0 ? '+' : '';
  const stamp = String(r.photoId || '').slice(0, 20);
  console.log(`  [${sign}${r.sentiment}] ${r.thing} — ${r.why || '（没写说明）'}  (${stamp})`);
}

if (!apply) {
  console.log(`\ndry-run 结束：未写 taste.json，未更新游标。确认无误后再加 --apply。`);
  process.exit(0);
}

// ── --apply：醒目缓存警告（已知限制，不改 taste-lib 缓存策略去绕过）─────────
console.log('\n' + '!'.repeat(64));
console.log('⚠️  警告：桥接进程持有 state/taste.json 的内存缓存。');
console.log('    运行前请确认桥接不忙或已停——否则桥接稍后写盘会把这里刚记的口味覆盖掉。');
console.log('    这是已知限制，本脚本不改 taste-lib 的缓存策略去绕过。');
console.log('!'.repeat(64) + '\n');

const store = createTasteStore(TASTE_FILE, { log: (m) => console.log('  [账本]', m) });
let written = 0;
for (const r of records) {
  const ts = Date.parse(r.savedAt) || Date.now();
  const res = store.record({
    thing: r.thing,
    sentiment: r.sentiment,
    why: r.why,
    key: r.photoId,
    now: ts,
    source: 'self',
    category: 'image'
  });
  if (res) written += 1;
}
const total = Object.keys(store.snapshot().things).length;
console.log(`\n已写入 ${written} 条；账本现有 ${total} 条口味。`);

// ── 游标落盘（tmp + rename 原子写，与账本同款）─────────────────────────────
if (nextCursor) {
  fs.mkdirSync(path.dirname(CURSOR_FILE), { recursive: true });
  const tmp = `${CURSOR_FILE}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(nextCursor, null, 2), 'utf8');
  fs.renameSync(tmp, CURSOR_FILE);
  console.log(`游标已更新 → ${CURSOR_FILE}`);
}
