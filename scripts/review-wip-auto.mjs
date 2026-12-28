// 「每轮自动审还没提交的改动」——独立成文件，不塞进 review-receipt.mjs。
//
// 为什么独立：review-receipt.mjs 是多会话都会改的热点文件。2026-12-22 实测——我把 50 行逻辑
// 写进去、dry 验证跑通，然后被别人写回时整块吞掉（`git log -S reviewed-wip` 查不到、
// `git status` 却显示干净，等于改动凭空消失）。放独立文件后，回执那边只剩 import + 调用三行，
// 冲突面从 50 行降到 3 行；别人怎么改回执都不会碰掉这里的逻辑。
//
// 判据用「文件内容 sha」台账，不用时间戳：
//   时间戳是全局单值，多会话共用一个文件会互相踩 —— A 跑回执把窗口推到 22:05，B 在 22:01
//   改的文件就永远落在窗口外，除非 B 再改一次。按内容记就跟「谁改的、改几次、几个会话并发」无关。
//
// 抓取范围 = 所有未提交文件 − 当前被存活租约占着的（别人正在改的，混进来会让结论针对别人半成品）。
// 首次运行（没有台账）只登记不审：否则开场就把 250+ 个历史积压全送去审，白烧一大笔。
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gitBin } from './lib/git-bin.mjs';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const STATE = path.join(ROOT, 'state');
const WIP_STATE = path.join(STATE, '.reviewed-wip.json');
/** WIP 审查子进程默认最多等多久出结论（原值 180000，写在 spawnSync 参数里，2026-12-28 提成常量）。 */
const WIP_WAIT_MS = 180_000;

function git(args) {
  const r = spawnSync(gitBin(), args, { cwd: ROOT, encoding: 'utf8' });
  return (r.stdout || '').trim();
}

function readWipState() {
  try { return JSON.parse(fs.readFileSync(WIP_STATE, 'utf8')) || null; } catch { return null; }
}

function writeWipState(obj) {
  const tmp = `${WIP_STATE}.tmp-${process.pid}`;
  try {
    fs.mkdirSync(STATE, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, WIP_STATE);
  } catch { try { fs.unlinkSync(tmp); } catch { /* 清不掉就算了 */ } }
}

// git hash-object 读工作区内容，未跟踪文件同样有效；删除态没有内容，用固定标记
function wipSha(rel) {
  const r = spawnSync(gitBin(), ['hash-object', '--', rel], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? (r.stdout || '').trim() : '';
}

// 存活租约覆盖的文件：pid 还活着就算「别人正在改」，一律排除
function leasedFiles() {
  const leased = new Set();
  let names = [];
  try { names = fs.readdirSync(STATE); } catch { return leased; }
  for (const f of names) {
    if (!f.startsWith('task-lease-hb-') || !f.endsWith('.json')) continue;
    let j;
    try { j = JSON.parse(fs.readFileSync(path.join(STATE, f), 'utf8')); } catch { continue; }
    let alive = false;
    try { process.kill(Number(j.pid), 0); alive = true; } catch { alive = false; }
    if (!alive) continue;
    for (const p of (Array.isArray(j.files) ? j.files : [])) {
      leased.add(String(p).replace(/\\/g, '/').replace(/^.*?qq-bridge\//, ''));
    }
  }
  return leased;
}

/**
 * @param {{dry?: boolean}} opts dry=true 只列清单、不送审、不写台账
 * @returns {string} 回执里那一段；不需要说的时候返回空串
 */
export function autoReviewWip(opts = {}) {
  if (process.env.RECEIPT_AUTO_WIP === '0') return '';
  const dry = opts.dry === true;
  const state = readWipState();
  const leased = leasedFiles();

  // 声明优先（2026-12-22）：COMMIT_BATCH 存在时，"这一单改了什么"由批次清单说了算，
  // 不再靠 git status 猜。实测：没占租约的**别人已跟踪文件**（scripts/audit-models-live.mjs）
  // 被一起送审，它自己的 4 条 FAIL 落到我的回执上 —— 「没租约」不等于「是我的」。
  // 清单读不到就退回下面的推断口径（不因读文件失败而少审）。
  const batch = process.env.COMMIT_BATCH || '';
  let declared = null;
  if (batch) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(ROOT, batch.replace(/\\/g, '/')), 'utf8'));
      if (Array.isArray(j.files) && j.files.length) declared = new Set(j.files.map((f) => String(f).replace(/\\/g, '/')));
    } catch { /* 退回推断 */ }
  }

  // 2026-12-23 修两处「静默漏审」（审查器挑出，逐条核实过）：
  // ① 默认 core.quotePath=true 会把非 ASCII 路径输出成 "docs/\345\267\245…" 这种八进制转义串。
  //    原来只去掉首尾引号、没做反转义 → wipSha 拿这个假路径去 hash-object 必然失败 → 静默 continue。
  //    改用 -z：NUL 分隔且**不做任何转义**，中文路径原样是 UTF-8。
  // ② `code !== '??'` 把新建未跟踪文件一律排除，注释写的是「提交时 post-commit 必审」——
  //    但那样**本轮**的自动审（回执的来源）根本看不见新文件，等于新代码在提交前无人看过。
  //    现在：批次清单声明过的（declared）新文件照样送审；没声明的仍排除
  //    （否则又会把别人新写的 scripts/recon-gate.mjs 审成我的，2026-12-22 实测过）。
  const raw = git(['status', '--porcelain', '-uall', '-z']);
  const parsed = [];
  const parts = raw.split('\0');
  for (let i = 0; i < parts.length; i += 1) {
    const l = parts[i];
    if (!l || l.length < 4) continue;
    const code = l.slice(0, 2);
    parsed.push({ code, p: l.slice(3) });
    // -z 下改名/复制条目会多带一个「原路径」，别把它当成一条改动（否则会拿不存在的路径去 hash）
    if (code.includes('R') || code.includes('C')) i += 1;
  }
  const norm = (p) => p.replace(/\\/g, '/');
  const rows = parsed
    .filter((x) => x.p && (x.code !== '??' || Boolean(declared && declared.has(norm(x.p)))) && !leased.has(norm(x.p)))
    // 有批次清单时进一步收窄到「本单声明过的文件」：别人改的已跟踪文件同样是 M 态，
    // 光靠状态+租约分不出来（2026-12-22 的 audit-models-live.mjs 就是这样漏进来的）。
    .filter((x) => (declared ? declared.has(norm(x.p)) : true));

  const next = {};
  const pend = [];
  for (const { code, p } of rows) {
    const sha = code.includes('D') ? '__DELETED__' : wipSha(p);
    if (!sha) continue;
    next[p] = sha;
    if (state && state[p] !== sha) pend.push(p);
  }

  if (!state) {
    if (dry) return `(dry) 首次运行，会把 ${Object.keys(next).length} 个未提交文件登记进台账（不送审）`;
    writeWipState(next);
    return `(首次) 已登记 ${Object.keys(next).length} 个未提交文件，从下一轮起只审有变化的`;
  }
  if (!pend.length) return '';
  // 只送代码文件。审查器对 json/md/txt 这类判「没有可审的代码文件（na）」按通过记 ——
  // 那是假绿灯：回执写着"通过"，其实一个字都没审。2026-12-22 实测撞到过（抓到 4 个批次清单，
  // 结论是 na 按通过记）。宁可在回执里明说"跳过，不算真审"。
  const CODE_EXT = /\.(mjs|cjs|js|jsx|ts|tsx|vue|css|scss|html|py|sh|ps1|yml|yaml)$/i;
  const codePend = pend.filter((p) => CODE_EXT.test(p));
  if (!codePend.length) {
    if (!dry) {
      for (const p of pend) if (next[p]) state[p] = next[p];
      writeWipState(state);
    }
    return `本轮未提交 ${pend.length} 个文件都不是代码（跳过，不算真审）`;
  }
  if (dry) {
    return `(dry) 本轮会送审 ${codePend.length} 个：${codePend.slice(0, 8).join(', ')}${codePend.length > 8 ? ' …' : ''}`;
  }

  // 2026-12-28 加（现场：跑 review-receipt.mjs --sha=… 四分钟一个字都不出，人被吓到以为挂了，
  // 实际是下面这行 spawnSync 在同步等 WIP 审查结论）。两处改动都不减审：
  // ① 送审前先往 stderr 打一行「在送审、最多等多久」，让"卡住"变成"看得见在干什么"；
  // ② 等待时长可被 REVIEW_WIP_WAIT_MS 覆盖（默认仍是 180 秒），只为测试能把 3 分钟压到几秒。
  const waitMs = Number(process.env.REVIEW_WIP_WAIT_MS || WIP_WAIT_MS);
  process.stderr.write(wipProgressLine(codePend.length, waitMs));
  const r = spawnSync(process.execPath,
    [path.join(ROOT, 'scripts', 'review-wip.mjs'), `--paths=${codePend.join(',')}`, `--wait-ms=${waitMs}`],
    { cwd: ROOT, encoding: 'utf8', timeout: waitMs + 60_000, windowsHide: true, maxBuffer: 32 * 1024 * 1024 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  // 2026-12-23 改（老大原话「你看审查回执多长」）：这行以前会把 wip 审查的 gate 结论整段搬出来
  // （「495c2d27 PASS（审过，没挑出缺陷） 发现 0 条」），和回执第一行重复报同一件事。
  // 现在只报「审了几个、结论是哪个档」，要细节看 --open。
  const label = wipLabel(r.status);
  // 只把「审成功」的写回台账；没审成/排队中的不记，下一轮继续重试。非代码的一并记账，避免每轮重复念。
  if (r.status === 0 || r.status === 1) {
    for (const p of pend) if (next[p]) state[p] = next[p];
    writeWipState(state);
  }
  void out;
  return `未提交改动 ${codePend.length} 个文件已送审（${label}）`;
}

/** 送审前打给 stderr 的一行进度（进不了回执正文，只让人看见没挂）。 */
export function wipProgressLine(n, waitMs) {
  return `[回执] ${n} 个未提交代码文件送审中，最多等 ${Math.round(waitMs / 1000)} 秒（急性子可设 RECEIPT_AUTO_WIP=0 跳过）\n`;
}

/** WIP 审查子进程的退出码 → 回执里那两个字。status===null 是真超时被杀，别写成「没审成(null)」。 */
export function wipLabel(status) {
  return status === 0 ? '为绿' : status === 1 ? '有发现' : status === 2 ? '排队中'
    : status === 3 ? '空跑' : status === null ? '没出结论(超时)' : `没审成(${status})`;
}

// 直接跑本文件时当命令行用：node scripts/review-wip-auto.mjs [--dry]
if (process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('scripts/review-wip-auto.mjs')) {
  const line = autoReviewWip({ dry: process.argv.includes('--dry') });
  console.log(line || '(无变化，不送审)');
}
