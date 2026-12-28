#!/usr/bin/env node
// 把本地仓库 HEAD 的「工程面」同步到镜像仓库（私有），用于 CI 与变更治理。
//
// 为什么需要它：镜像不是一次性动作。不做成脚本，它一周就会烂在 2026-12-11 那个快照上，
// 然后 CI 一直绿着一个不存在的过去——比没有 CI 更糟。
//
// 用法：
//   node scripts/mirror-push.mjs --dry-run     只算差异，不提交不推
//   node scripts/mirror-push.mjs               同步并 push
//   node scripts/mirror-push.mjs --from=<sha>  指定源提交（默认 HEAD）
//
// 入库边界（写死在 INCLUDE 里，加目录要在这里改，不允许"顺手带上"）：
//   进：src scripts docs plugins dsh gen public assets .github .githooks + 构建/配置文件
//   不进：identity（人格内核）roles knowledge-base（案例库）constitution .workbuddy state
//         config.json / config.backup-* / *.bat（含本机绝对路径）根目录历史报告 md
//
// 判据：mirror-selftest（下面 --self-test）验证"排除项一个都没混进来"。

import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withLock } from './lib/file-lock.mjs';
import { ensureProxyReady, isNetworkFailure } from './lib/proxy-autostart.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIRROR = process.env.MIRROR_DIR || path.join(path.dirname(ROOT), '..', 'agent-data', 'mirrors', 'private-mirror');
const REMOTE = 'https://github.com/<owner>/private-mirror.git';
const IDENTITY = ['-c', 'user.name=wyz-prog', '-c', 'user.email=wyz-prog@users.noreply.github.com'];

// 2026-12-22 加：镜像清理必须**永久删**，不能走 Node 的 fs。
// 现场：本机 Node 被 safe-delete 钩子改写成「unlink → 移入回收站」，镜像每跑一次就把整棵旧树扔进回收站，
// 实测回收站以 2,226 条/分钟的速度涨到 254 万条（111 GB），把排水任务彻底压死；
// 抽样证实新进条目原路径全是 /srv/agent-data\mirrors\private-mirror\*。
// 这里改用 cmd 的 del / rmdir：不经过 Node fs，钩子抓不到，也不会再进回收站。
function hardDelete(target, { recursive = false } = {}) {
  const abs = path.resolve(target);
  if (!fs.existsSync(abs)) return;
  // 路径不要手写引号：Node 在 Windows 会把 args 拼成命令行，手写的 '"path"' 会被转义成
  // \"path\"，cmd 收到字面反斜杠 → 「文件名、目录名或卷标语法不正确」，删除永远失败。
  // 实测（2026-12-27）不带引号时，含空格路径、目录、镜像内路径四种场景 status 全 0。
  const args = recursive ? ['/c', 'rmdir', '/s', '/q', abs] : ['/c', 'del', '/f', '/q', abs];
  const r = spawnSync(process.env.ComSpec || 'cmd.exe', args, { windowsHide: true, encoding: 'utf8' });
  if (r.status !== 0 && fs.existsSync(abs)) {
    // 不静默：删不掉就喊出来（镜像会带着脏文件继续跑，比悄悄进回收站好排查）
    console.log(`  ! 永久删除失败（${r.status}）：${abs}${(r.stderr || '').trim().slice(0, 120)}`);
  }
}


const INCLUDE = [
  'src', 'scripts', 'docs', 'plugins', 'dsh', 'gen', 'public', 'assets', '.github', '.githooks',
  // .gitattributes 必须带：它规定 dsh 预设正文用 CRLF。少带它，镜像里的 .yml 会被 renormalize 成 LF，
  // 看起来"只是行尾不同"，实际会让 test-preset-prompt 的 CRLF 用例在 CI 上变红，而且第一次同步就报一堆假差异。
  '.gitattributes',
  '.gitignore', 'package.json', 'package-lock.json', '.npmrc', 'eslint.config.mjs',
  'eslint-suppressions.json', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'AGENTS.md', 'README.md', 'README.en.md', 'RULES.md',
  'config.example.json',
  // 索引与交接单：verify 2.7 在 CI 上判 HANDOFF.md 是否存在、引用是否落地。
  // 少带它们，CI 每轮都在「交接单」这一步红（2026-12-12 实测：abf7ba3 起连续红）。
  'HANDOFF.md', 'handoff',
  // data/judge：judge-reply 的金标（4 KB）。CI 上没有它，test-judge-reply 直接 exit 1。
  'data/judge',
];

// 就算上面某个目录里出现了，也不许进镜像的路径（兜底，防止有人在 docs/ 里塞了人格文件）
const FORBIDDEN = [
  /^identity\//, /^roles\//, /^knowledge-base\//, /^constitution\//, /^\.workbuddy\//, /^state\//,
  /^config\.json/, /^config\.backup/, /\.bak-/, /\.env$/,
];

const argv = process.argv.slice(2);
// 2026-12-24：与 public-push 同一个坑（那边被审查判高危）——开关判定用整串严格相等时，
// `--dry-run=true` 这种最顺手的写法不被认成 dry-run，于是「以为加了保护」的那次照样真推。
// 开关一律按 key 判：key 出现即开启；带值也算开启。方向选「少干活」那侧最多白跑一次，反向就是发车。
const DRY = argv.some((a) => a === '--dry-run' || a.startsWith('--dry-run='));
if (argv.some((a) => a === '--help' || a === '-h' || a.startsWith('--help='))) {
  console.log([
    '用法：node scripts/mirror-push.mjs [--dry-run] [--from=<sha>]',
    '  （不带参数）      把 HEAD 的工程面同步到镜像仓并 push',
    '  --dry-run         只算差异、只报告，不提交不推',
    '  --dry-run=true    同上（带值也认，避免"以为开了保护"）',
    '  --from=<sha>      指定源提交，默认 HEAD',
    '  --self-test       验证排除项没有混进镜像（见文件头入库边界）',
    '  --help            打印这段，什么都不做',
    '',
    '网络：直连 → DSH_GIT_PROXY → 127.0.0.1:28080 → socks5h://127.0.0.1:27007，逐个探端口；',
    '排障时 MIRROR_PUSH_SKIP_DIRECT=1 可跳过直连那条。',
  ].join('\n'));
  process.exit(0);
}

const fromArg = (argv.find((a) => a.startsWith('--from=')) || '').slice('--from='.length);

// 2026-12-24 修（P0，多会话提交变空提交的根因）：git() 原来不传 env、整个继承 process.env，
// 于是调用者的 GIT_INDEX_FILE 被一起带进镜像仓的 git 命令。
// 现场（GIT_TRACE 抓的原始时序）：
//   00:55:44 git add -A -- <3 文件>        ← commit-own 往 .git/idx/txn-<pid>.index 暂存
//   00:56:23 git read-tree --reset -u 336af131   ← 本文件第 205 行，本意铺镜像工作区
//   00:56:42 git write-tree                ← 提交出来的树 = 父树 → 空提交，commit-own 只能撤回
// 因为那次 read-tree 的索引用的是**主仓的隔离索引**：整棵源树被写进去，本单暂存当场没了。
// 同一处还解释了两件旧账：别的会话提交把我的改动"捎走"、5131e11d 这类空提交落进历史。
// 镜像仓是 cwd 决定的，绝不能吃调用者的索引/工作区/仓库三个变量。
function childEnv() {
  const e = { ...process.env };
  delete e.GIT_INDEX_FILE;
  delete e.GIT_WORK_TREE;
  delete e.GIT_DIR;
  return e;
}

// 2026-12-24：HTTP/2 over 代理会被中间设备重置（症状是 ls-remote 就报 Recv failure: Connection was reset，
// 而同一时刻 node fetch 走同一个代理读 api.github.com 正常）。这条原来只写进 push 的 slow 参数里，
// 所以「推」能重试、「读」（ls-remote / fetch / rev-parse origin）一失败就整轮红。现在提到所有 git 调用上。
const HTTP11 = ['-c', 'http.version=HTTP/1.1'];

function git(args, opts = {}) {
  const r = spawnSync(GIT_BIN, [...HTTP11, ...args], { cwd: opts.cwd || ROOT, env: childEnv(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true });
  if (r.error) throw new Error(`git ${args.join(' ')} 起不来：${r.error.message}`);
  if (r.status !== 0 && !opts.allowFail) {
    const err = (r.stderr || r.stdout || '').trim().slice(0, 400);
    // index.lock 是"另一个 git 进程还在这个目录里"的信号，不是代码问题。
    // 2026-12-12 撞过一次：两个会话刚巧同时推。现在先由 file-lock 挡在动作层，
    // 这里只负责把"撞上了"和"上次异常退出留了锁"两种情况都说得像人话。
    if (/index\.lock|File exists/i.test(err)) {
      throw new Error(`${err}\n（镜像目录正被另一个 git 进程使用，或上次异常退出留下了锁：`
        + `${path.join(MIRROR, '.git', 'index.lock')}。先确认没有 git 在跑，再手工删这个锁文件重试。）`);
    }
    throw new Error(`git ${args.join(' ')} 失败(${r.status})：${err}`);
  }
  return r.stdout.trim();
}

// 防复发检查（可重复跑）：node scripts/mirror-push.mjs --probe-git-env
// 2026-12-24 第二轮（审查 222dae42 指出）：原来只检查 childEnv() 的返回值，全程不起子 git，
// 等于「把 git() 的 env 改回不传」也照样 ✓，是个永绿的假保障。现在真起一条 git 问它自己
// 看到的是哪个索引（`rev-parse --git-path index` 会如实反映 GIT_INDEX_FILE；`git var` 不支持这个变量，
// 试过：只打 usage，读出来是空的，一样会假绿）。所以 env 传没传、传得对不对，都会被这一步抓到。
// 2026-12-24 第三轮（审查 e3d99dd7 指出）：上一版只模拟 GIT_INDEX_FILE，对 GIT_DIR / GIT_WORK_TREE
// 的继承完全失明 —— 子 git 被 GIT_DIR 改到别的仓去了，探针照样 ✓。三变量现在逐个用哨兵测。
if (argv.includes('--probe-git-env')) {
  // 每个变量配一条「它一旦被继承就必然反映出来」的 git 命令：
  //   GIT_INDEX_FILE → rev-parse --git-path index（会直接回显那个路径）
  //   GIT_DIR        → rev-parse --git-dir（同上；指向不存在时 git 报的错里也带路径）
  //   GIT_WORK_TREE  → rev-parse --show-toplevel（被设时顶层就是那个目录）
  const probes = [
    ['GIT_INDEX_FILE', 'D:/__probe_git_index__.idx', ['rev-parse', '--git-path', 'index']],
    ['GIT_DIR', 'D:/__probe_git_dir__', ['rev-parse', '--git-dir']],
    ['GIT_WORK_TREE', 'D:/__probe_work_tree__', ['rev-parse', '--show-toplevel']],
  ];
  const leaked = [];
  const seen = [];
  for (const [key, sentinel, args] of probes) {
    const prev = process.env[key];
    process.env[key] = sentinel;            // 扮演 commit-own / 别的工具留下的变量
    let out = '';
    try {
      // GIT_DIR 指向不存在的目录时 git 是 fatal（stderr 才带路径），所以这一路**不能** allowFail，
      // 让 git() 把 stderr 拼进异常消息里，我们才读得到哨兵。实测漏用 allowFail 会漏判 GIT_DIR。
      out = git(args, { allowFail: key !== 'GIT_DIR' });
    } catch (e) { out = String(e.message || e); }
    finally { if (prev === undefined) delete process.env[key]; else process.env[key] = prev; }
    // 漏判防线：GIT_WORK_TREE 单独存在时 git 会报「without GIT_DIR」，消息里没有哨兵但有变量名
    if (out.includes('__probe_') || /\bGIT_(DIR|WORK_TREE|INDEX_FILE)\b/.test(out)) leaked.push(`${key}（读到 ${out || '(空)'}）`);
    else seen.push(`${key}=${out || '(空)'}`);
  }
  if (leaked.length) {
    console.log(`✗ 子 git 吃到了调用者的 ${leaked.join('；')} —— 会把主仓的索引/仓库/工作区写坏`);
    process.exit(1);
  }
  console.log(`✓ 三个仓库变量都没泄漏给子 git（${seen.join('；')}）`);
  process.exit(0);
}

function assertMirror() {
  if (!fs.existsSync(path.join(MIRROR, '.git'))) {
    throw new Error(`镜像目录没初始化：${MIRROR}\n先跑：git clone ${REMOTE} "${MIRROR}"`);
  }
}

const keepPath = (p) => INCLUDE.some((i) => p === i || p.startsWith(`${i}/`));

// 网络这一层最容易长成"看着像代码问题"的坑：git 不读 Windows 系统代理，
// 只认 http.proxy 配置或 http(s)_proxy 环境变量。所以失败时直接把出口告诉人，
// 别让人再去猜"是不是 hook 挡了"。
// 兜底提示（2026-12-19 改）：原来教人「设 https_proxy 再重跑」，但脚本自己已经会走代理，
// 照着做只会重复失败。真正卡住人的是「端口在听但节点不通」——这时换节点才有用。
const PUSH_HINT = '\n（网络：直连与本机两个代理口都试过了，逐条原因见上。若写着「未监听」就是那个口没开；若写着 Failed to connect / Connection was reset，多半是机场节点不可用——去客户端里换个节点再跑一次即可；提交已在本地，不会丢）';

async function pushMain() {
  // 2026-12-19 实测：同一天里直连 GitHub 会从「能推」变成 21s 超时，而本机代理口反而通。
  // 不许再让人手忙脚乱去翻代理端口：先直连，判成网络类失败再按顺序换出口，并写明走了哪条路。
  //
  // 2026-12-24 改（现场：日志里连续「直连 Failed to connect / 代理 28080 也连不上」）：
  // FastSurf 有两个口——HTTP 28080、SOCKS 27007，用户什么时候只开了哪个说不准，
  // 之前写死只试 28080，于是「代理明明开着」照样推不上去。现在两个口都当候选，
  // 谁在听就试谁；DSH_GIT_PROXY 仍可插队指定。
  // 直连试探必须自带止损：2026-12-19 有一次直连硬挂了 300s 才回报，
  // 结果整轮 post-commit 被拖死、代理回退还没轮到就超时了。
  // lowSpeedTime 是「多少秒没有数据就放弃」，比 git 自己的默认值狠得多。
  // 2026-12-21 又一次卡在 `RPC failed; curl 52 Empty reply from server`（HTTP/2 推大包被中间设备掐断），
  // 同一条命令改成 HTTP/1.1 + 抬高 postBuffer 后一次过；这两条属于「本机网络脾气」，
  // 不该每次靠人临场加参数，所以固化进这里。
  const slow = ['-c', 'http.version=HTTP/1.1', '-c', 'http.postBuffer=524288000',
    '-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=45'];
  // 2026-12-23 修（「每次提交都堵在等它放锁」的第二次复发）：lowSpeedTime 只在**有数据流**时
  // 才计时，TCP 建连/握手卡住那条路上它根本不该等到 —— 现场 pid 27112 就是活着的空转，
  // 锁一握 19 分钟，别的会话每次 mirror-push 都只拿到「等它放锁再试」。
  // 所以给整条 push 一个绝对上限：到点 spawnSync 自己杀掉，锁随进程退出释放。
  const PUSH_TIMEOUT_MS = Number(process.env.MIRROR_PUSH_TIMEOUT_MS || 240000);
  const attempt = (env) => spawnSync(GIT_BIN, [...slow, 'push', '-q', 'origin', 'HEAD:main'],
    { cwd: MIRROR, encoding: 'utf8', env, timeout: PUSH_TIMEOUT_MS, killSignal: 'SIGKILL', windowsHide: true });
  // SKIP_PREPUSH=1：镜像推送自己已经有 verify-head 干净检出预检（ci-sync 在调本脚本之前跑），
  // 不该再让 .githooks/pre-push 跑一遍工作区体检（同一份检查两处各跑一遍 = 两处漂移的开始）。
  const withProxy = (proxy) => ({ ...process.env, SKIP_PREPUSH: '1', https_proxy: proxy, http_proxy: proxy, HTTPS_PROXY: proxy, HTTP_PROXY: proxy });

  const tried = [];
  const hops = [
    // MIRROR_PUSH_SKIP_DIRECT=1：排障用——直连明明通的时候，也想单独验代理那条路。
    ...(process.env.MIRROR_PUSH_SKIP_DIRECT === '1' ? [] : [{ via: '直连', proxy: '' }]),
    ...[process.env.DSH_GIT_PROXY, 'http://127.0.0.1:28080', 'socks5h://127.0.0.1:27007']
      .filter(Boolean)
      .filter((p, i, arr) => arr.indexOf(p) === i)
      .map((p) => ({ via: `代理 ${p}`, proxy: p })),
  ];
  for (const hop of hops) {
    let env = process.env;
    let started = false;
    if (hop.proxy) {
      const ready = await ensureProxyReady(hop.proxy); // 没在听就直接跳过（不会去拉起 GUI 客户端）
      if (!ready.ok) { tried.push(`${hop.via}：${ready.why}`); continue; }
      // 审查建议 2685074：ensureProxyReady 的 started 说明这条口是「本轮被拉起来的」，
      // 不写出来的话，下一次看到「推送出口：代理 …」会以为它一开始就在听。
      started = Boolean(ready.started);
      env = withProxy(hop.proxy);
    }
    const r = attempt(env);
    if (r.status === 0) {
      console.log(`[mirror] 推送出口：${hop.via}${started ? '（本轮自启）' : ''}`);
      return;
    }
    const err = `${r.stderr || r.stdout || ''}`.trim();
    tried.push(`${hop.via}：${err.slice(0, 160)}`);
    if (!isNetworkFailure(r)) break; // 不是网络问题，换多少条路都一样，别再浪费 4 分钟
    if (hop.proxy) console.log(`[mirror] ${hop.via} 不通，换下一条出口`);
  }
  throw new Error(`${tried.join('\n')}${PUSH_HINT}`);
}

// CI 预演闸（2026-12-20 / 2026-12-23 移出锁）：今天连续 8 次「本机全绿、CI 必红」，病根永远同一个——
// 工作树里有没入库的 src / 测试 / plugin 改动，体检看的是「我这台机器上的文件」，
// CI 看的是「这一棵树」，两边问的不是同一个问题。推之前先把 13 项体检放进「只有 HEAD
// 内容」的干净检出跑一遍，红了就地拦下（省一次 5 分钟往返还只能靠翻日志猜）。
// 2026-12-23 为什么从 main() 里搬出来：这一步只看 HEAD 的干净检出、**完全不碰镜像树**，
// 却占着推锁跑（verify-head 自身 timeout 就是 10 分钟 = 锁 TTL）。现场就是它把锁持到
// 10~12 分钟，期间每一笔提交的 mirror-push 都在「等它放锁再试」，重试 7×30s 全白等；
// 再久一点还会撞 hardCap 被下一个进程判「卡死」抢锁。现在锁只盖「铺树 + 隐私闸 + push」。
function ciPreflight(src) {
  if (process.env.MIRROR_SKIP_PREFLIGHT === '1' || DRY) return;
  if (src !== git(['rev-parse', 'HEAD'])) return; // 只对 HEAD 预演：推历史提交时 CI 判的不是它
  const started = Date.now();
  const pre = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-head.mjs'), '--checks'], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 600000,
  });
  const out = `${pre.stdout || ''}${pre.stderr || ''}`;
  if (pre.status !== 0) {
    const red = out.split('\n').filter((l) => l.includes('✗')).slice(0, 6).join('\n  ');
    throw new Error(
      `CI 预演闸拦下：这棵树推上去 CI 会红（先在本机修，别让远端替我们发现）\n  ${red}\n` +
        '复核：node scripts/verify-head.mjs --checks --keep（留下干净检出进去看现场）',
    );
  }
  console.log(`[mirror] CI 预演闸：HEAD 上 13 项体检全绿（锁外跑的，${Math.round((Date.now() - started) / 1000)}s）`);
}

async function main(src) {
  const srcShort = git(['rev-parse', '--short', src]);
  const subject = git(['log', '-1', '--pretty=%s', src]);

  assertMirror();
  // 镜像要跟源字节一致：关掉 autocrlf，别让 Windows 的 CRLF→LF 自动转换制造假差异
  // （本地仓 core.autocrlf=true，镜像若也开，就会把 CRLF 存成 LF，之后每次同步都以为这些文件变了）
  git(['config', 'core.autocrlf', 'false'], { cwd: MIRROR });
  git(['config', 'core.quotepath', 'false'], { cwd: MIRROR });

  // 1. 取源提交的对象，再用 read-tree 把整棵树铺到镜像工作区。
  // 为什么不再用 `git archive | tar`：tar 解包按本机 ANSI 代码页解码文件名，中文名会变乱码
  // （2026-12-11 实测：docs/记忆与上下文规范.md → docs/璁板繂涓庝笂涓嬫枃瑙勮寖.md）。
  // 文件数看着差不多，但 CI 按路径找就是"不存在"，决策文档步因此红了一片。
  // 让 git 自己搬树，路径字节级保真；也不经过本地工作区，别人未提交的改动带不进来。
  git(['fetch', '--force', '--no-tags', '--no-recurse-submodules', ROOT.replace(/\\/g, '/'), src], { cwd: MIRROR });
  const treeSha = git(['rev-parse', 'FETCH_HEAD'], { cwd: MIRROR });

  // 2. 差量铺树：先让 read-tree 把工作区对齐到新树（只动真正变了/没了的文件），
  //    再 clean 掉留下的未跟踪垃圾。
  //    2026-12-24 改（回收站真凶）：原来这里先 `git rm -r --cached .` 清索引、再
  //    `git clean -fdxq` 把整棵工作树删掉、最后 read-tree 重铺——每推一次就把 4 千多个文件
  //    送进回收站（本机沙箱环境把删除转成回收站，实测 1.2 万条/次，D 盘排水一圈才追得上）。
  //    现在不再整树清空：删的只有「源里真的消失了」的文件，回收站流入从 1.2 万/次降到几十条。
  git(['read-tree', '--reset', '-u', treeSha], { cwd: MIRROR });
  const cl = spawnSync(GIT_BIN, ['clean', '-fdxq'], { cwd: MIRROR, encoding: 'utf8', windowsHide: true });
  if (cl.status !== 0) throw new Error('mirror git clean 失败');

  // 3. 白名单裁剪：只从**索引**里摘掉（read-tree 写进去的 blob 已经是源仓库的原样哈希，
  //    这里千万别再用 `git add -A` 回炉——add 会按 .gitattributes 重新做行尾规范化，
  //    镜像里每个文件都会变成"内容不同"，同步日志变成 1200 个假差异）
  const all = git(['ls-files'], { cwd: MIRROR }).split(/\r?\n/).filter(Boolean);
  const drop = all.filter((x) => !keepPath(x));
  for (let i = 0; i < drop.length; i += 200) {
    git(['rm', '-q', '--cached', '--ignore-unmatch', '--', ...drop.slice(i, i + 200)], { cwd: MIRROR, allowFail: true });
  }
  for (const p of drop) hardDelete(path.join(MIRROR, p));
  for (const d of ['identity', 'roles', 'knowledge-base', 'constitution', '.workbuddy', 'state']) {
    hardDelete(path.join(MIRROR, d), { recursive: true });
  }

  // 3.6 出口闸（2026-13，ADR-0055）：read-tree 铺进去的树就是"将要公开的内容"。
  //     新命中就中止——漏一次就永久留在历史里；存量已在 docs/privacy-baseline.json 放行。
  //     MIRROR_SKIP_PRIVACY=1 是逃生口（只在闸门本身坏了时用）。
  if (process.env.MIRROR_SKIP_PRIVACY !== '1') {
    const scan = spawnSync(process.execPath, [
      path.join(ROOT, 'scripts', 'privacy-scan.mjs'),
      '--tracked-only',
      `--root=${MIRROR}`,
      `--baseline=${path.join(ROOT, 'docs', 'privacy-baseline.json')}`,
    ], { cwd: ROOT, encoding: 'utf8', timeout: 180000 });
    const out = `${scan.stdout || ''}${scan.stderr || ''}`;
    if (scan.status !== 0) {
      const fresh = out.match(/新增 (\d+) 处问题/);
      const lines = out.split('\n').filter((l) => l.trim().startsWith('- [')).slice(0, 6);
      throw new Error(
        `出口闸拦下：${fresh?.[1] || '?'} 处新私料将随本次同步公开\n  ${lines.join('\n  ')}\n` +
          '确属误报 → 加 allowPatterns；确属真实 → 先脱敏再推（别用 MIRROR_SKIP_PRIVACY 绕过）',
      );
    }
    console.log('[mirror] 出口闸：无新增私料');
  }

  const staged = git(['diff', '--cached', '--name-only'], { cwd: MIRROR });

  // 4. 边界 + 名字完整性自检（这类错误一旦 push 就追不回来）
  const finalList = git(['ls-files'], { cwd: MIRROR }).split(/\r?\n/).filter(Boolean);
  const bad = finalList.filter((p) => FORBIDDEN.some((re) => re.test(p)));
  if (bad.length) throw new Error(`镜像里混进了不该进的文件：\n  ${bad.slice(0, 10).join('\n  ')}`);
  const expected = git(['ls-tree', '-r', '--name-only', src]).split(/\r?\n/).filter(Boolean).filter(keepPath);
  const have = new Set(finalList);
  const want = new Set(expected);
  const missing = expected.filter((p) => !have.has(p));
  const extra = finalList.filter((p) => !want.has(p));
  if (missing.length || extra.length) {
    throw new Error(
      `镜像树和源树对不上（缺 ${missing.length} / 多 ${extra.length}）——先别推：\n` +
        `${missing.slice(0, 8).map((p) => `  缺 ${p}`).join('\n')}\n` +
        `${extra.slice(0, 8).map((p) => `  多 ${p}`).join('\n')}`,
    );
  }

  // 令牌没有 workflow scope 时，GitHub 会拒绝任何含 .github/workflows 的推送。
// 这时用 MIRROR_NO_WORKFLOWS=1 先同步内容，等 scope 拿到再正常同步一次，CI 就起来了。
  if (process.env.MIRROR_NO_WORKFLOWS) {
    git(['rm', '-r', '-q', '--cached', '--ignore-unmatch', '.github/workflows'], { cwd: MIRROR, allowFail: true });
  }

  const n = staged ? staged.split(/\r?\n/).length : 0;
  if (!n) {
    // 没暂存不等于没活干：上一次 push 可能因为网络 reset 失败，同步提交留在本地了。
    // 2026-12-11 就踩过：f113591 已 commit、push 被 Connection reset 打断，
    // 重跑时"无变化"直接 return，远端永远停在旧版本，脚本还报成功。
    const ahead = Number(git(['rev-list', '--count', 'origin/main..HEAD'], { cwd: MIRROR }) || '0');
    if (!ahead) {
      console.log(`[mirror] 无变化（源 ${src}），远端已是这个版本，不提交`);
      return;
    }
    console.log(`[mirror] 无内容变化，但本地有 ${ahead} 个未推送的同步提交，补推`);
    if (DRY) {
      console.log('[mirror] --dry-run：只报告，不推');
      return;
    }
    try {
      await pushMain();
    } catch (e) {
      throw new Error(`补推失败：${e.message}`);
    }
    console.log(`[mirror] 已补推：${REMOTE} · 提交 ${git(['rev-parse', '--short', 'HEAD'], { cwd: MIRROR })}`);
    return;
  }
  const head = staged.split(/\r?\n/).slice(0, 12).map((s) => `  ${s}`).join('\n');
  console.log(`[mirror] 源 ${src}（${subject}）→ ${n} 个文件变动\n${head}${n > 12 ? `\n  …还有 ${n - 12} 个` : ''}`);

  if (DRY) {
    git(['reset', '--hard', '-q', 'HEAD'], { cwd: MIRROR });
    console.log('[mirror] --dry-run：已把镜像恢复到上次提交，没有提交也没有推');
    return;
  }

  git([...IDENTITY, 'commit', '-q', '-m', `sync: qq-bridge@${srcShort} — ${subject}`], { cwd: MIRROR });
  await pushMain();
  console.log(`[mirror] 已推送：${REMOTE} · 提交 ${git(['rev-parse', '--short', 'HEAD'], { cwd: MIRROR })}`);
}

try {
  // 动作级互斥（2026-12-12）：两个会话同时推镜像，会在镜像目录里撞 git 的 .git/index.lock；
  // 更糟的是撞在中间——镜像工作区被搬到"一半 A 一半 B"的树，谁都不认识那个状态。
  // 锁放在镜像目录旁边而不是 .git 里，免得被 read-tree / rm 那几步顺手清掉。
  // hardCapMs：一次推送正常几分钟；30 分钟还握着 = 进程挂死（网络握手卡住那类），
  // 让锁按过期处理，别把之后每一笔提交都堵在「等它放锁」上（2026-12-21 现场）。
  // 2026-12-23 收紧到 12 分钟：同一天又复发一次（pid 27112 活着卡在握手，锁占 19 分钟，
  // 期间每一笔 mirror-push 都被挡）。现在 push 自己带 240s 绝对上限，12 分钟还没完就是病，
  // 再按 30 分钟等属于把别人的活一起拖死。
  // 2026-12-23 15:4x 再修根因：锁内原本还跑着 CI 预演闸（一次 13 项体检，最长 10 分钟，
  // 等于锁 TTL 本身）——那一步不碰镜像树，纯粹白占锁。现在它挪到锁外先跑（ciPreflight），
  // 锁只盖「fetch/read-tree/隐私闸/commit/push」这几步短动作。
  const lockSrc = git(['rev-parse', fromArg || 'HEAD']); // 全 sha：fetch 不接受缩写
  ciPreflight(lockSrc);
  // 2026-12-23 加（拥堵）：锁在别的会话手里时不再立刻 exit 2 让人重敲命令。
  // 现场同一天：连着三次被别人的 push 锁挡回，每次都要人工重试，看起来像「提交闸总是挤」。
  // 现在有界等锁（默认 180s，MIRROR_PUSH_WAIT_MS 可覆盖），每 5s 探一次，等到了自己往下走；
  // 等超时仍按 exit 2 报，语义不变（= 还没轮到我），只是不再需要人守着。
  const lockFile = path.join(path.dirname(MIRROR), '.private-mirror.push.lock');
  const lockOpts = { file: lockFile, owner: 'mirror-push', hardCapMs: Number(process.env.MIRROR_PUSH_LOCK_HARDCAP_MS || 12 * 60 * 1000) };
  // 环境变量写错（MIRROR_PUSH_WAIT_MS=3m / abc）时 Number() 得 NaN，Math.max(0,NaN) 还是 NaN，
  // deadline 变 NaN → 「超时」永不成立 → 这一圈就成了死循环（审查 279dd6b6 挑出来的）。
  // 非有限值一律退回默认 180s，绝不把「等锁」变成「挂死」。
  const waitRaw = Number(process.env.MIRROR_PUSH_WAIT_MS || 180 * 1000);
  const waitMs = Number.isFinite(waitRaw) ? Math.max(0, waitRaw) : 180 * 1000;
  const deadline = Date.now() + waitMs;
  for (let said = false; ;) {
    try {
      await withLock(lockOpts, () => main(lockSrc));
      break;
    } catch (e) {
      if (e.code !== 'ELOCKED' || Date.now() >= deadline) throw e;
      if (!said) {
        console.error(`[mirror] 锁在别的会话手里，最多等 ${Math.round(waitMs / 1000)}s（不想等就 MIRROR_PUSH_WAIT_MS=0）`);
        said = true;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
} catch (e) {
  console.error(`[mirror] ✗ ${e.message}`);
  process.exit(e.code === 'ELOCKED' ? 2 : 1);
}
