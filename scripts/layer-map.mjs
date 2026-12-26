#!/usr/bin/env node
// 分层盘点（2026-12-13，ADR-0042）：把"哪一层落在哪个文件、还活着吗"变成一条命令。
//
// 为什么要有：分层项的扣分理由一直是"定义文档才补、没人能说清七层是什么"。
// 说清楚靠嘴没用，得拿磁盘对：每一域有没有专属文件、文件能不能解析、最后写于何时。
// 这一页只量"落盘存在性与活跃度"，不判断层间语义——那是 docs/记忆七层对账 的事。
//
// 用法：node scripts/layer-map.mjs [--json] [--max-age=30] [--probe]
//   退出码：0 = 每域都有专属落盘（或通路可用但零数据）；1 = 有域缺失且通路不通/坏文件
//   --probe：对"文件不存在"的域，调它自己的读函数确认通路是否还活着——
//           区分"路径写错/模块死了"和"层空着但随时能写"，这两件事处置完全不同。

import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const STATE = process.env.QQ_BRIDGE_STATE || path.join(ROOT, 'state');
const args = process.argv.slice(2);
const JSON_OUT = args.includes('--json');
const PROBE = args.includes('--probe');
const MAX_AGE = Number((args.find((a) => a.startsWith('--max-age=')) || '').split('=')[1] || 30);

// 域 → 专属落盘。来源：docs/记忆七层对账-20261211.md §七 的 11 组模块，
// 路径取自各 lib 里的 storePath/path.join（不是凭记忆写的）。
const LAYERS = [
  { domain: '宪法', file: '_constitution_new.md', kind: 'md' },
  { domain: '自我', file: 'self/self.md', kind: 'md' },
  { domain: '人格', file: 'persona.json', kind: 'json' },
  { domain: '经验', file: 'experience/policy.json', kind: 'json' },
  { domain: '学习', file: 'learning/store.json', kind: 'json' },
  { domain: '情绪', file: 'emotion.db', kind: 'sqlite' },
  { domain: '心智', file: 'mind.json', kind: 'json' },
  { domain: '人生线', file: 'life-line/store.json', kind: 'json' },
  { domain: '性情', file: 'disposition.json', kind: 'json' },
  { domain: '好恶', file: 'taste.json', kind: 'json' },
  { domain: '日记', file: 'diary.db', kind: 'sqlite' },
];

function countOf(abs, kind, raw) {
  if (kind === 'json') {
    try {
      const d = JSON.parse(raw);
      if (Array.isArray(d)) return `${d.length} 条`;
      if (Array.isArray(d?.items)) return `${d.items.length} 条`;
      if (Array.isArray(d?.entries)) return `${d.entries.length} 条`;
      return `${Object.keys(d || {}).length} 键`;
    } catch {
      return '解析失败';
    }
  }
  if (kind === 'md') return `${raw.split('\n').filter((l) => l.trim()).length} 行`;
  return '表';
}

// 「有没有运行数据」和「有没有 state 目录」不是一回事。
// 2026-12-13：CI 上这一步从长期绿变成长期红。根因不是分层坏了：验证流程里更早的步骤
// 会顺手 `mkdir -p state`（backup-prune / config-guard / bridge-daemon 都这么干），
// 于是在一本没有运行时数据的机器上留下一个目录（有时还带着一两个无关文件）。
// 本脚本原先只看目录在不在，于是 11 个域全缺 → exit 1，而本机 state 有 784 项，
// 这个 bug 永远不会在这里露头。
//
// 判据改成「11 个域里有没有任何一个专属落盘文件」：
//   · 一个都没有 = 这台机器不是运行态（干净检出 / CI），按不适用跳过；
//   · 只要有一个在 = 这是真运行态，照原样盘点、照原样判红（缺的域、坏的文件都还是要红）。
const hasAnyLayerFile = LAYERS.some((L) => {
  try { return fs.existsSync(path.join(STATE, L.file)); } catch { return false; }
});
const stateHasContent = (() => {
  if (!hasAnyLayerFile) return false;
  if (!fs.existsSync(STATE)) return false;
  try { return fs.readdirSync(STATE).length > 0; } catch { return false; }
})();
if (!stateHasContent) {
  console.log('[分层盘点] 没有 state 目录，跳过（不是失败）');
  process.exit(0);
}

// 通路探针：文件不在时，用域自己的读函数确认"是空着还是坏了"。
// 只在 --probe 下跑；返回 { alive, note }。
const PROBES = {
  学习: async () => {
    const { listLearning } = await import('../src/learning-lib.js');
    const r = listLearning(STATE, { limit: 1 });
    if (!Array.isArray(r)) return { alive: false, note: '读函数返回异常' };
    return { alive: true, note: r.length ? `读函数可用（${r.length} 条）` : '通路可用 · 0 条' };
  },
};

async function probeOf(domain) {
  const fn = PROBES[domain];
  if (!fn) return { alive: false, note: '没有探针（不知道这层怎么读）' };
  try {
    return await fn();
  } catch (e) {
    return { alive: false, note: `读函数报错：${e.message}` };
  }
}

const rows = [];
let missing = 0;
let broken = 0;
let fresh = 0;
let emptyOk = 0;
const now = Date.now();

for (const L of LAYERS) {
  const abs = path.join(STATE, L.file);
  const row = { ...L, exists: false, bytes: 0, ageDays: null, count: '', ok: false, fresh: false };
  if (fs.existsSync(abs)) {
    row.exists = true;
    const st = fs.statSync(abs);
    row.bytes = st.size;
    row.ageDays = Math.floor((now - st.mtimeMs) / 86400000);
    row.fresh = row.ageDays <= MAX_AGE;
    if (L.kind !== 'sqlite') {
      const raw = fs.readFileSync(abs, 'utf8');
      row.count = countOf(abs, L.kind, raw);
      row.ok = row.bytes > 0 && row.count !== '解析失败';
      if (row.count === '解析失败') broken += 1;
    } else {
      // sqlite 只判"文件存在且 >1 页"（不打开库，免得和桥接抢锁）
      row.ok = row.bytes > 4096;
      row.count = row.bytes > 4096 ? '库' : '空库';
      // WAL 没 checkpoint 会一直长（2026-12-13：emotion.db-wal 已 4.1 MB > 主库的 1 倍）
      try {
        const wal = fs.statSync(`${abs}-wal`);
        row.walBytes = wal.size;
        if (wal.size > 1024 * 1024) row.walWarn = `${(wal.size / 1048576).toFixed(1)} MB 未 checkpoint`;
      } catch { /* 没有 wal 正常 */ }
    }
    if (row.fresh) fresh += 1;
  } else {
    missing += 1;
    if (PROBE) {
      const p = await probeOf(L.domain);
      row.emptyUsable = p.alive;
      row.count = p.note;
      if (p.alive) emptyOk += 1;
    }
  }
  rows.push(row);
}

const total = rows.length;
const present = total - missing;
const parseOk = rows.filter((r) => r.exists && r.ok).length;

if (JSON_OUT) {
  console.log(JSON.stringify({ total, present, parseOk, fresh, maxAge: MAX_AGE, rows }, null, 2));
} else {
  console.log(`[分层盘点] ${total} 域 · 有专属落盘 ${present}/${total} · 可解析 ${parseOk}/${present} · ${MAX_AGE} 天内有写入 ${fresh}/${total}`);
  for (const r of rows) {
    const mark = !r.exists ? (r.emptyUsable ? '○ 空层（通路可用）' : '✗ 缺失') : !r.ok ? '✗ 坏文件' : r.fresh ? '✓' : `⚠ ${r.ageDays} 天没写`;
    const size = r.exists ? `${r.bytes} B` : '-';
    console.log(`  ${r.domain.padEnd(4, '　')} ${String(r.file).padEnd(24, ' ')} ${size.padStart(9, ' ')}  ${String(r.count).padEnd(16, ' ')} ${mark}`);
  }
  if (missing) console.log(`  ✗ ${missing} 域没有专属落盘：${rows.filter((r) => !r.exists).map((r) => r.domain).join('、')}${emptyOk ? `（其中 ${emptyOk} 个探针确认通路可用）` : ''}`);
  if (broken) console.log(`  ✗ ${broken} 个文件解析失败`);
  const stale = rows.filter((r) => r.exists && r.ok && !r.fresh);
  if (stale.length) console.log(`  · 久未更新（不判红，只是告警）：${stale.map((r) => `${r.domain} ${r.ageDays} 天`).join('、')}`);
  const wal = rows.filter((r) => r.walWarn);
  if (wal.length) console.log(`  · WAL 未回收（不判红）：${wal.map((r) => `${r.domain} ${r.walWarn}`).join('、')}`);
}

const hardMissing = missing - emptyOk;
// 不改 exit code 语义，只把「立即 process.exit」换成 exitCode：
// process.exit 会丢掉还没 flush 的 stdout（管道下是异步写），CI 上表现为
// 「FAIL + 空 detail」，排障时连它到底缺哪几域都看不到。2026-12-13 踩过一次。
process.exitCode = hardMissing || broken ? 1 : 0;