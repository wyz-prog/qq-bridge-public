#!/usr/bin/env node
// git 可执行文件定位（2026-12-21）
//
// 为什么要它：本机 git 不在 PATH 里（装在 /srv/tools\Git2\cmd），于是
// `spawnSync('git', ['ls-files'])` 直接失败、stdout 为空 —— 而按「过滤未入库文件」写的闸
// 会把空集合当成「没有要查的文件」照常报绿。判据静默空转比判据红更危险：它会让人以为查过了。
// 所以统一走这里：能定位就返回路径，定位不到就抛，调用方按失败处理（fail closed）。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CANDIDATES = [
  'git',
  'D:/tools/Git2/cmd/git.exe',
  'C:/Program Files/Git/cmd/git.exe',
  '/usr/bin/git',
  '/usr/local/bin/git',
];

let cached;

/** 返回可用的 git 可执行文件；定位不到抛错。opts 只给测试用（不走缓存）。 */
export function gitBin(opts = {}) {
  const explicit = opts.env?.GIT_BIN ?? process.env.GIT_BIN;
  const noCache = Boolean(opts.candidates || explicit);
  if (cached && !noCache) return cached;
  const list = opts.candidates ?? (explicit ? [explicit, ...CANDIDATES] : CANDIDATES);
  for (const candidate of list) {
    if (candidate.includes('/') || candidate.includes('\\')) {
      if (!fs.existsSync(candidate)) continue;
    }
    const r = spawnSync(candidate, ['--version'], { encoding: 'utf8', windowsHide: true });
    if (r.status === 0) {
      if (!noCache) cached = candidate;
      return candidate;
    }
  }
  throw new Error(`找不到可用的 git（试过：${list.join(' / ')}）；设 GIT_BIN 指过去，别让判据静默空转`);
}

/**
 * 当前目录属于哪个 git 仓库的根（取不到返回空串）。
 *
 * 2026-12-27（发布 git-guards 后实测发现）：五道闸里有三道把仓根写成
 * 「脚本自己所在目录的上一级」。在主仓内跑是对的，但装成 npm 包后上一级是
 * node_modules/git-guards，不是用户的仓库 —— `npx git-guards` 会直接崩在
 * git diff（fatal: not a git repository），而包页面上承诺的是「装了就拦」。
 * 改为先问 git 这个工作目录属于哪个仓，问不到再由调用方退回脚本相对位置。
 */
export function repoRootOf(cwd = process.cwd()) {
  const r = spawnSync(gitBin(), ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  if (r.status !== 0) return '';
  // git 在 Windows 上回的是正斜杠（D:/repo），下游 path.join 能吃但拼出来的字符串会混斜杠；
  // 统一 resolve 成本平台本地的规范形态，调用方拿到的就一定是可直接比对的绝对路径。
  const trimmed = String(r.stdout || '').trim();
  return trimmed ? path.resolve(trimmed) : '';
}

/**
 * 「脚本自己所在位置 → 该扫哪个根」的统一解（2026-12-27）。
 *
 * 背景：三个发到 npm 的工具（privacy-scan / spawn-safety / test-teeth）都把默认根写成
 * 「脚本的上一级目录」。在主仓里那正好是仓库根，一切正常；装成包后它是 `node_modules/<pkg>`，
 * 于是用户第一次跑扫的是**它自己**，还照样报绿（privacy-scan 实测：干净目录里放一行
 * `-----BEGIN … PRIVATE KEY-----`，输出「扫描 8 个文件 / ✅ 没有新增敏感信息 / exit 0」，
 * 那 8 个文件正是包自己的 src + README + action.yml + demo.svg）。
 *
 * 两条约束同时满足才算对：
 *  ① **主仓内行为零变化**：脚本在 `<repo>/scripts/` 且该目录 package.json 的 name 是 `qq-bridge`
 *     时，仍然返回脚本相对位置 —— 仓里几十个调用方（含各道闸）拿到的根不能变。
 *  ② **装成包后跟着用户走**：不属于本仓时问 git「当前目录属于哪个仓」，问不到退回 cwd。
 *     退回 cwd 而不是退回 `node_modules/<pkg>`，是为了让「扫自己」这件事根本没机会发生。
 */
/**
 * 读 dir/package.json 里的 name（读不到 / 不是合法 JSON / name 不是字符串 → 空串）。
 *
 * 抽出来的原因：repoRootOr 的主仓判定与 privacy-scan 的「搜索根是不是本包自身」判据，
 * 问的是同一个问题（这个目录的包名叫什么）。两处各写一遍 JSON.parse + catch，
 * 错误处理迟早分叉，判据就会一处松一处紧。
 */
export function pkgNameOf(dir) {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return pj && typeof pj.name === 'string' ? pj.name : '';
  } catch { return ''; }
}

export function repoRootOr(ownRoot) {
  if (pkgNameOf(ownRoot) === 'qq-bridge') return ownRoot;
  return repoRootOf() || process.cwd();
}

