// DSH 会话残留清理（2026-12-27 重写，原 2026-11-17 方案 A+C）
//
// 为什么重写：老版把靶子写死成 `~/.dsh/sessions/--D-qq-bridge*/<id>/`（DSH 旧存储形态，
// 每个会话一个目录 + session.v4.jsonl.zstd）。DSH 0.3 改成
// `~/.dsh/storages/session_projcache/sessions/session-<uuid>.json`（v7 单文件）之后，
// 老脚本 dry-run 实测「命中 0 个可清目录」，但日志照旧每天说跑过了 —— 于是 2524 个文件
// 327MB 一直堆着，还把 DSH 启动拖到 100 秒量级（session-projection-cache 单条 20 秒）。
//
// 社区同类方案（fountunt/dsh-session-cleaner、dsh-conversation-cleaner、
// dsh-history-cleanup-plugin、@kissblank/dsh-session-manager）的共识是：DSH 官方只有
// `workspace.archiveSession`（把会话从列表里藏起来，文件一个不删），所以「清残留」必须
// 自己删文件；并且判据不能靠猜目录，要靠「DSH 认不认这个 id」。
//
// 本版的判据（顺序执行，任一命中就跳过，宁可漏删不可错删）：
//   1. 只扫两个已知根（新形态 + 旧形态），别的一概不碰；
//   2. 被 `state/*.json` 任何一处引用的会话永不搬（含在用、退役、管家、黑话清单）；
//   3. `--ids=<file>` 给了 DSH 白名单（桥接导出的 API 清单）时，清单里的一律不搬；
//   4. 五个主会话硬保护（私聊 / 群 / 家 / 另两个活跃私聊），id 前缀写死，改会话要同步改这里；
//   5. 只搬「N 天没写过」的，且目录里带 lock 的一律跳过；
//   6. 不是直接删，是搬到 `~/.dsh/_session-trash/<日期>/` 隔离，默认留 7 天再清。
//
// 用法：
//   node scripts/prune-dsh-sessions.mjs                      # 只报告（dry-run）
//   node scripts/prune-dsh-sessions.mjs --apply               # 搬到隔离区
//   node scripts/prune-dsh-sessions.mjs --empty-trash         # 清掉隔离区里超过 7 天的
//   参数：--days=30（多久没写算老） --trash-days=7（隔离保留天数） --ids=<白名单 json 路径>

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const args = process.argv.slice(2);
const argOf = (name, dflt) => {
  const i = args.findIndex((a) => a.startsWith(`${name}=`));
  return i >= 0 ? Number(args[i].split('=')[1]) : dflt;
};
const strOf = (name) => {
  const i = args.findIndex((a) => a.startsWith(`${name}=`));
  return i >= 0 ? args[i].slice(name.length + 1) : '';
};
const APPLY = args.includes('--apply');
const EMPTY = args.includes('--empty-trash');
const DAYS = argOf('--days', 30);
const TRASH_DAYS = argOf('--trash-days', 7);
const IDS_FILE = strOf('--ids');

const HOME = os.homedir();
// DSH_HOME 可注入（测试用临时目录造样本，生产不设就走真实 ~/.dsh），与 src/bridge-io-utils.js 的 dshHome() 同口径。
const DSH_HOME = String(process.env.DSH_HOME || '').trim() || path.join(HOME, '.dsh');
// 新形态（DSH 0.3）：一层目录里全是 session-<uuid>.json 单文件。
const NEW_ROOT = path.join(DSH_HOME, 'storages', 'session_projcache', 'sessions');
// 旧形态（DSH 0.2）：<项目目录>/<会话id>/session.v4.jsonl.zstd。
const OLD_ROOT = path.join(DSH_HOME, 'sessions');
const TRASH = path.join(DSH_HOME, '_session-trash');
// --state=<dir> 可注入：默认取仓库的 state，测试要造「被 state 引用」的样本时必须能指到临时目录。
// 不注入的话，引用集这道闸永远只能跑在真实 state 上，测试里无法覆盖（=闸绿着但没人验）。
const STATE = strOf('--state') || path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..', 'state');

// 五个主会话：她的私聊、群、家会话，以及另外两个活跃私聊。改会话映射时要同步改这里。
const PROTECTED_PREFIXES = [
  'session-25fb1c0a-a5a4-4c83-bbec-7293d4f54242',
  'session-0402c828-d2c7-4992-ae51-b1ab67ccb264',
  'session-4d1ec5a6-fc01-4130-b537-6b51d260487d',
  'session-4eded6ba-d7c5-49ee-b2b2-fd1d5f5d9237',
  'session-c27c5bc2-9245-4e54-b7e0-42522e5a935e',
];
const isProtected = (id) => PROTECTED_PREFIXES.some((p) => id === p || id.startsWith(p));

// 旧形态根（~/.dsh/sessions）里允许我们扫的项目目录前缀。DSH 0.2 时期桥接建的会话
// 都在这些前缀下；其他前缀属于别的工作区，绝不能动（越界删别人的会话是不可逆事故）。
const OLD_PROJECT_ALLOW = ['--D-qq-bridge'];

const stamp = (ts) => new Date(ts).toISOString().slice(0, 10);
const sizeOfFile = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };

if (EMPTY) {
  let n = 0;
  let bytes = 0;
  if (fs.existsSync(TRASH)) {
    for (const day of fs.readdirSync(TRASH)) {
      const dayDir = path.join(TRASH, day);
      let mt = 0;
      try { mt = fs.statSync(dayDir).mtimeMs; } catch { continue; }
      const ageDays = (Date.now() - mt) / 86400000;
      if (ageDays < TRASH_DAYS) continue;
      // 隔离区里既有平铺单文件（DSH 0.3），也有保留项目层级的目录（DSH 0.2），递归算大小。
      const sumDir = (p) => {
        let s = 0;
        let ents = [];
        try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch { return 0; }
        for (const e of ents) {
          const full = path.join(p, e.name);
          s += e.isDirectory() ? sumDir(full) : sizeOfFile(full);
        }
        return s;
      };
      bytes += sumDir(dayDir);
      fs.rmSync(dayDir, { recursive: true, force: true });
      n++;
    }
  }
  console.log(`清隔离区：删了 ${n} 个日期批次，约 ${Math.round(bytes / 1048576)}MB（保留 ${TRASH_DAYS} 天内）`);
  process.exit(0);
}

// id 形态归一：磁盘文件名的 id 一律是 `session-<uuid>`，而 state 里存的常是裸 UUID。
// 任何一处「按 id 比对」都必须两种形态都收，否则闸看起来是绿的、实际永不命中
// （2026-12-27 审查抓到的回归就是这个）。收进同一个 Set，比对时直接 has。
const addIdVariants = (set, raw) => {
  const s = String(raw ?? '').trim();
  if (!s) return;
  set.add(s);
  set.add(s.startsWith('session-') ? s.slice(8) : `session-${s}`);
};

// 1) 引用集：state 下所有 .json 文本里出现过的 UUID 都算「有人在用」。
const refs = new Set();
const stateFiles = fs.existsSync(STATE) ? fs.readdirSync(STATE).filter((f) => f.endsWith('.json')) : [];
for (const f of stateFiles) {
  let raw = '';
  try { raw = fs.readFileSync(path.join(STATE, f), 'utf8'); } catch { continue; }
  for (const m of raw.matchAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g)) addIdVariants(refs, m[0]);
}

// 2) DSH 白名单（可选）：桥接导出的「API 认可的 sessionId」全集。给了就绝不碰清单里的。
//    同样两种形态都收：宿主给裸 UUID 还是 session-<uuid> 目前没有实证，不能赌其中一种。
//    关键词 `whitelist` 保留在源码里，测试与审查都按这个名字找。
let whitelist = null;
if (IDS_FILE && fs.existsSync(IDS_FILE)) {
  try {
    const raw = JSON.parse(fs.readFileSync(IDS_FILE, 'utf8'));
    const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.ids) ? raw.ids : []);
    whitelist = new Set();
    for (const v of list) addIdVariants(whitelist, v);
  } catch { whitelist = null; }
}

// 3) 扫候选：新形态单文件 + 旧形态目录，两条路都只认自己那一层的形态。
const cands = [];
const stats = { newRoot: { total: 0, keepRef: 0, keepList: 0, keepMain: 0, keepNew: 0, locked: 0, cand: 0 }, oldRoot: { total: 0, keepRef: 0, keepList: 0, keepMain: 0, keepNew: 0, locked: 0, cand: 0 } };
const judge = (st, { id, mtimeMs, locked, target, proj = '' }) => {
  st.total++;
  if (refs.has(id)) { st.keepRef++; return; }
  if (whitelist && whitelist.has(id)) { st.keepList++; return; }
  if (isProtected(id)) { st.keepMain++; return; }
  if (locked) { st.locked++; return; }
  if (Date.now() - mtimeMs < DAYS * 86400000) { st.keepNew++; return; }
  st.cand++;
  cands.push({ id, mtime: mtimeMs, bytes: sizeOfFile(target), target, proj, kind: target.endsWith('.json') ? 'file' : 'dir' });
};

if (fs.existsSync(NEW_ROOT)) {
  for (const name of fs.readdirSync(NEW_ROOT)) {
    if (!name.startsWith('session-') || !name.endsWith('.json')) continue;
    const full = path.join(NEW_ROOT, name);
    let mt = 0;
    try { mt = fs.statSync(full).mtimeMs; } catch { continue; }
    judge(stats.newRoot, { id: name.slice(0, -5), mtimeMs: mt, locked: false, target: full });
  }
}
if (fs.existsSync(OLD_ROOT)) {
  for (const proj of fs.readdirSync(OLD_ROOT)) {
    // 旧形态根是 DSH 0.2 的遗留，里面可能还有别的工作区的项目目录。别人的会话不归我们清 ——
    // 2026-12-27 审查指出：全扫会把其他工作区的会话一起搬走（7 天后真删），这是越界。
    // 只认桥接自己建的这几个项目前缀，其余一概不碰。
    if (!OLD_PROJECT_ALLOW.some((p) => proj.startsWith(p))) continue;
    const pdir = path.join(OLD_ROOT, proj);
    let ents = [];
    try { ents = fs.readdirSync(pdir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (!e.isDirectory()) continue;
      const dir = path.join(pdir, e.name);
      const id = e.name.startsWith('session-') ? e.name : `session-${e.name}`;
      let files = [];
      try { files = fs.readdirSync(dir); } catch { continue; }
      const locked = files.some((f) => f.toLowerCase().includes('lock'));
      const sessionFile = path.join(dir, 'session.v4.jsonl.zstd');
      let mt = 0;
      try { mt = fs.existsSync(sessionFile) ? fs.statSync(sessionFile).mtimeMs : fs.statSync(dir).mtimeMs; } catch { continue; }
      // 旧形态搬目录时带上项目层级，否则不同项目下的同名会话会互相覆盖、也找不到还原路径。
      judge(stats.oldRoot, { id, mtimeMs: mt, locked, target: dir, proj });
    }
  }
}

const totalBytes = cands.reduce((a, c) => a + c.bytes, 0);
console.log(`${APPLY ? '执行' : '演练（dry-run）'}：命中 ${cands.length} 个可清项，约 ${Math.round(totalBytes / 1048576)}MB（阈值 ${DAYS} 天未写${whitelist ? `，白名单 ${whitelist.size} 条` : '，无白名单'}）`);
for (const [k, s] of Object.entries(stats)) {
  console.log(`  ${k.padEnd(8)} 总${s.total} 引用${s.keepRef} 白名单${s.keepList} 主会话${s.keepMain} 太新${s.keepNew} 加锁${s.locked} 候选${s.cand}`);
}
for (const c of cands.slice(0, 8)) {
  console.log(`    ${c.id.slice(0, 44)} ${new Date(c.mtime).toISOString().slice(0, 10)} ${Math.round(c.bytes / 1024)}KB`);
}

if (!APPLY) {
  console.log('（只报告，未动任何文件；确认后加 --apply）');
  process.exit(0);
}

// 4) 搬到隔离区：单文件直接 rename，目录形态整目录搬；跨盘失败退化为复制后删。
const batch = path.join(TRASH, stamp(Date.now()));
fs.mkdirSync(batch, { recursive: true });
let moved = 0;
let failed = 0;
for (const c of cands) {
  // 目录形态（旧存储）保留项目层级，避免不同项目下同名会话互相覆盖、还原时找不到原路径；
  // 单文件形态（DSH 0.3）本身就在同一层，平铺即可。
  const dest = c.kind === 'dir' && c.proj ? path.join(batch, c.proj, path.basename(c.target)) : path.join(batch, path.basename(c.target));
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    try {
      fs.renameSync(c.target, dest);
    } catch {
      fs.cpSync(c.target, dest, { recursive: true });
      fs.rmSync(c.target, { recursive: true, force: true });
    }
    moved++;
  } catch (e) {
    failed++;
    console.log(`  跳过 ${c.id.slice(0, 20)}：${e?.message || e}`);
  }
}
console.log(`已搬入隔离区：${moved} 个（失败 ${failed}），约 ${Math.round(totalBytes / 1048576)}MB`);
console.log(`还原：把 ${batch}\\<文件名> 搬回原目录即可`);
console.log(`清理隔离区：node scripts/prune-dsh-sessions.mjs --empty-trash（默认保留 ${TRASH_DAYS} 天）`);
