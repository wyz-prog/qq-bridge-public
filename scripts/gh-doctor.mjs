#!/usr/bin/env node
/**
 * GitHub 连不上时，一条命令判断是「钥匙问题」还是「线路问题」。
 *
 * 为什么要有它（2026-12-25 实测踩出来的）
 * ---------------------------------------
 * 公开仓分叉后 git fetch 连续失败，我先怀疑密钥没配好，去网页加了 SSH key，
 * 加完仍然 Permission denied。但 `ssh -v` 里出现了决定性证据：
 *   · 服务器已经 "Server accepts key"（说明公钥确实登记了），紧接着却拒绝认证；
 *   · 对方报的版本号是 f2a366d0，而正常 GitHub 应是 babeld-<hash>。
 * 三条判据合起来指向「链路被中间设备干扰」，不是钥匙坏。
 * 当时真正的解法是：别再折腾 SSH 配置，改回 HTTPS 隔一会儿重试——2 秒就通了。
 *
 * 所以本脚本只回答一个问题：这次到底该换钥匙、换协议，还是等一会儿。
 *
 * 用法
 *   node gh-doctor.mjs                      人话结论（默认测 qq-bridge-toolkit）
 *   node gh-doctor.mjs --json               机器可读
 *   node gh-doctor.mjs --repo=owner/name    指定仓库
 *   node gh-doctor.mjs --no-ssh             跳过 SSH（只想看 HTTPS 时更快）
 * 退出码：0 = 至少一条通道能干活；1 = 全不通
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import net from 'node:net';
import tls from 'node:tls';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const exec = promisify(execFile);
const SSH_DIR = path.join(os.homedir(), '.ssh');
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const skipSsh = args.includes('--no-ssh');
const repoArg = (args.find((a) => a.startsWith('--repo=')) || '').slice(7);
const REPO = repoArg || 'wyz-prog/qq-bridge-toolkit';

/** 跑一条外部命令，永不抛；超时单独标记。 */
async function run(cmd, argv, timeoutMs) {
  try {
    const { stdout, stderr } = await exec(cmd, argv, { timeout: timeoutMs, windowsHide: true });
    return { ok: true, stdout: String(stdout || ''), stderr: String(stderr || '') };
  } catch (err) {
    const timedOut = err.killed === true || /ETIMEDOUT|timed out/i.test(String(err.message));
    return {
      ok: false,
      timedOut,
      code: err.code ?? null,
      stdout: String(err.stdout || ''),
      stderr: String((err.stderr || '') + (timedOut ? ' [TIMEOUT]' : '')),
      message: String(err.message || ''),
    };
  }
}

/** 从 ~/.ssh/config 里挑出指向 github 的 IdentityFile；没有就退回扫 id_* 私钥。 */
function sshKeyCandidates() {
  const out = [];
  const cfg = path.join(SSH_DIR, 'config');
  try {
    const lines = fs.readFileSync(cfg, 'utf8').split(/\r?\n/);
    let inGithubBlock = false;
    for (const raw of lines) {
      const line = raw.trim();
      if (/^host\s+/i.test(line)) inGithubBlock = /\bgithub\.com\b/i.test(line);
      if (inGithubBlock) {
        const m = line.match(/^IdentityFile\s+(.+)$/i);
        if (m) out.push(m[1].replace(/^~/, os.homedir()).replace(/"/g, '').trim());
      }
    }
  } catch { /* 没有 config 就继续扫目录 */ }
  try {
    for (const name of fs.readdirSync(SSH_DIR)) {
      if (/^id_/.test(name) && !name.endsWith('.pub')) out.push(path.join(SSH_DIR, name));
    }
  } catch { /* 没有 .ssh 目录 */ }
  const seen = new Set();
  return out
    .map((p) => path.resolve(p))
    .filter((p) => {
      try {
        if (!fs.existsSync(p)) return false;
        const dedupKey = p.toLowerCase(); // Windows 路径不区分大小写
        if (seen.has(dedupKey)) return false; // config 的 ~/ 与目录扫描指向同一把时只留一条
        seen.add(dedupKey);
        return true;
      } catch {
        return false;
      }
    });
}

/**
 * 用私钥派生出公钥 blob，算 GitHub 展示同款指纹（SHA256:base64）。
 * 注意：Windows 上 ssh-keygen 只认字面的 -P ""（两个引号字符）；
 * 传空字符串会被判成「incorrect passphrase」，从而把无口令的钥匙误报成有口令。
 */
async function keyFingerprint(keyPath) {
  const derivedRun = await run('ssh-keygen', ['-y', '-P', '""', '-f', keyPath], 8000);
  const splitOf = (text) => {
    const parts = String(text || '').trim().split(/\s+/);
    return parts.length >= 2 && /^ssh-|^ecdsa-|^sk-/.test(parts[0]) ? parts : null;
  };
  const derived = derivedRun.ok ? splitOf(derivedRun.stdout) : null;
  let published = null;
  try {
    published = splitOf(fs.readFileSync(`${keyPath}.pub`, 'utf8'));
  } catch { /* 没有 .pub 就只靠私钥派生 */ }

  const use = derived || published;
  if (!use) {
    return { ok: false, reason: derivedRun.timedOut ? 'timeout' : 'unreadable' };
  }
  const blob = Buffer.from(use[1], 'base64');
  const digest = crypto.createHash('sha256').update(blob).digest('base64').replace(/=+$/, '');
  return {
    ok: true,
    type: use[0],
    fingerprint: `SHA256:${digest}`,
    source: derived ? 'private-key' : 'pub-file',
    // 能两边都读到才谈得上核对；不一致通常意味着换过钥匙但 .pub 没更新
    pairMatches: derived && published ? derived[1] === published[1] : null,
  };
}

/**
 * 共用 socket 探针：tcp 与 tls 只有「怎么开连接、哪个事件算连上」不同，
 * 幂等 settled 守卫 + 超时 + close 兜底是同一套，抽出来免得两份各写一遍、改一处漏一处（审查 a53d83f 收低）。
 */
function probeSocket(open, successEvent, okLabel, timeoutMs) {
  return new Promise((resolve) => {
    // 结算只走 settle 这一条路径：开连接同步抛错和事件失败都从它出口（审查 9bcd45a 收中）。
    // 差别只在「手上有没有 socket」——创建失败时 socket 为 null，settle 里的 destroy 自然跳过。
    let socket = null;
    let settled = false;
    const settle = (ok, why) => {
      if (settled) return;
      settled = true;
      try { socket?.destroy(); } catch { /* 已经关了，无所谓 */ }
      resolve({ ok, why });
    };
    try {
      socket = open();
    } catch (e) {
      settle(false, e.code || e.message || 'error');
      return;
    }
    socket.setTimeout(timeoutMs);
    socket.once(successEvent, () => settle(true, typeof okLabel === 'function' ? okLabel(socket) : okLabel));
    socket.once('timeout', () => settle(false, 'timeout'));
    socket.once('error', (e) => settle(false, e.code || e.message || 'error'));
    socket.once('close', () => settle(false, 'closed'));
  });
}

/** 裸 TCP 是否连得上（判断「完全没网」还是「只有 HTTPS 被搅」）。 */
function tcpProbe(host, port, timeoutMs) {
  return probeSocket(() => net.connect({ host, port }), 'connect', 'connected', timeoutMs);
}

/** TLS 握手是否成功（TCP 通但证书/握手被掐，也是常见干扰形态）。 */
function tlsProbe(host, timeoutMs) {
  return probeSocket(
    () => tls.connect({ host, port: 443, servername: host, rejectUnauthorized: false }),
    'secureConnect',
    (socket) => `TLS ${socket.getProtocol()}`,
    timeoutMs,
  );
}

/**
 * 把 SSH 的 -v 日志翻译成判定（纯函数，便于单测把「版本号正常/异常」两种情况都守住）。
 * 判 intercepted 必须两条同时成立：①日志里有 Server accepts key（协商过了）②banner 不带 babeld- 前缀。
 */
export function classifySshLog(log) {
  const banner = (log.match(/remote software version (\S+)/) || [])[1] || null;
  const acceptsKey = /Server accepts key/.test(log);
  const succeeded = /Authentication succeeded/.test(log);
  const connects = /Connection established|Entering interactive session/i.test(log) || /remote software version/.test(log);
  const bannerAnomalous = !!banner && !/^babeld-/.test(banner);

  let verdict;
  if (succeeded) verdict = 'ok';
  // 「接受了 key 之后仍拒」+「版本号也不对」两条同时成立，才算链路被中间设备干扰；
  // 只凭 acceptsKey 就判 intercepted 会把 banner 正常的普通认证失败也说成链路问题（审查 2026-12-25 指出）。
  else if (acceptsKey && bannerAnomalous) verdict = 'intercepted';
  else if (!connects) verdict = 'unreachable';
  else if (/Permission denied \(publickey\)/.test(log)) verdict = 'key-not-registered';
  else if (/no mutual signature algorithm|Host key verification failed/.test(log)) verdict = 'algorithm';
  else verdict = 'unknown';

  return { ok: verdict === 'ok', verdict, banner, bannerAnomalous, acceptsKey, succeeded, connects };
}

/** SSH 认证探测：跑一次 ssh -v，把日志交给 classifySshLog 判定。 */
async function sshProbe(keyPaths) {
  const argv = ['-v', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=12'];
  if (keyPaths.length) argv.push('-i', keyPaths[0]);
  argv.push('-T', 'git@github.com');
  const r = await run('ssh', argv, 25000);
  const log = r.stderr + r.stdout;
  const d = classifySshLog(log);
  return { ...d, raw: log.split(/\r?\n/).filter(Boolean).slice(-6) };
}

/**
 * 由探测结果推结论（纯函数，不联网、不读盘，便于单测把五种分支都跑到）。
 * 入参只取四块：keys / net / gitHttps / ssh；缺项按「不通」处理。
 */
export function decide(input = {}) {
  const keys = Array.isArray(input.keys) ? input.keys : [];
  const net = input.net || {};
  const sshOk = !!(input.ssh && input.ssh.ok);
  const sshSkipped = input.ssh == null; // --no-ssh：没测，不等于不通
  const httpsOk = !!(input.gitHttps && input.gitHttps.ok);
  const apiOk = !!(net.api && net.api.ok);

  let verdict, advice;
  if (sshOk && httpsOk) {
    verdict = 'both-ok'; advice = '两条通道都能干活。哪个都行。';
  } else if (sshOk) {
    verdict = 'ssh-only'; advice = 'HTTPS 的 git 通道现在不通，用 SSH 干活（git remote 改成 git@github.com:owner/repo.git）。';
  } else if (httpsOk) {
    verdict = 'https-only';
    advice = sshSkipped
      ? 'HTTPS 的 git 通道能干活——直接用 HTTPS。（本次跳过 SSH 探测，不代表 SSH 不通）'
      : 'SSH 现在不通但 HTTPS 通——直接用 HTTPS，别为了 SSH 去改密钥或重配；等网络好转再回头看 SSH。';
  } else if (apiOk) {
    verdict = 'api-only';
    advice = '能读不能传：api.github.com 通（可查远端状态），但 github.com 的 git 传输被掐。别改密钥，隔 10~30 分钟重试 fetch/push。';
  } else {
    verdict = 'blocked';
    advice = '连 TCP/TLS 都不通。检查网络或代理；本机没有代理时，直连 GitHub 时通时断是常态。';
  }

  if (input.ssh && input.ssh.verdict === 'intercepted') {
    advice += `\n⚠ 关键判据：SSH 出现「Server accepts key 后仍拒绝」，且对方版本号是 ${input.ssh.banner || '异常值'}（正常应是 babeld-*）——这是链路被中间设备干扰，不是钥匙没配好。别反复换 key、别重配 SSH。`;
  }
  if (input.ssh && !input.ssh.ok && net.tcpSsh443 && net.tcpSsh443.ok) {
    advice += '\n· ssh.github.com:443 的 TCP 是通的，说明 443 端口没被封，堵在握手/认证层——先用 HTTPS 干活，别去改防火墙或安全软件。';
  }
  if (keys.length && keys.every((k) => !k.ok)) {
    advice += '\n⚠ 本地私钥都读不出来（有口令或文件损坏）。带口令的私钥在非交互环境会被直接拒，这不是网络问题。';
  }
  return { verdict, advice, ok: sshOk || httpsOk };
}

async function main() {
  const report = { repo: REPO, at: new Date().toISOString(), keys: [], ssh: null, net: {}, gitHttps: null };

  // 1) 本地钥匙自检（不联网，先排除「钥匙本身坏了」；多把并行，每把 8s 上限）
  const keyList = sshKeyCandidates().slice(0, 4);
  report.keys = await Promise.all(
    keyList.map(async (keyPath) => ({ path: keyPath, ...(await keyFingerprint(keyPath)) })),
  );

  // 2~4) 网络分层 + git 传输 + SSH：彼此独立，全部并发，总时长由最慢的一项决定
  const gitUrl = `https://github.com/${REPO}.git`;
  const apiProbe = async () => {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 12000);
      const res = await fetch('https://api.github.com/zen', {
        headers: { 'User-Agent': 'gh-doctor' },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      return { ok: res.ok, status: res.status };
    } catch (e) {
      return { ok: false, why: e.name === 'AbortError' ? 'timeout' : String(e.message || e) };
    }
  };
  const keyPaths = report.keys.filter((k) => k.ok).map((k) => k.path);
  const [tcpGithub, tlsGithub, tcpSsh443, api, gitRun, ssh] = await Promise.all([
    tcpProbe('github.com', 443, 8000),
    tlsProbe('github.com', 12000),
    tcpProbe('ssh.github.com', 443, 8000),
    apiProbe(),
    run('git', ['ls-remote', '--heads', gitUrl], 30000),
    skipSsh ? Promise.resolve(null) : sshProbe(keyPaths),
  ]);
  report.net.tcpGithub = tcpGithub;
  report.net.tlsGithub = tlsGithub;
  report.net.tcpSsh443 = tcpSsh443;
  report.net.api = api;
  report.gitHttps = { ok: gitRun.ok, timedOut: !!gitRun.timedOut, exit: gitRun.code ?? 0 };
  if (!gitRun.ok) {
    report.gitHttps.detail = (gitRun.stderr || gitRun.message || '').split(/\r?\n/).filter(Boolean).slice(-2);
  }
  report.ssh = ssh;

  // 5) 给结论（口径在 decide()，五种分支由 test-gh-doctor.mjs 覆盖）
  const d = decide(report);
  const verdict = d.verdict;
  report.verdict = verdict;
  report.advice = d.advice;

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const mark = (b) => (b ? '✅' : '❌');
    console.log(`GitHub 通道体检（${REPO}） ${new Date().toLocaleString('zh-CN')}\n`);
    console.log('本地钥匙');
    if (!report.keys.length) console.log('  （~/.ssh 下没找到私钥）');
    for (const k of report.keys) {
      const extra = k.ok ? `  ${k.fingerprint}` : `  [${k.reason}]`;
      const warn = k.pairMatches === false ? '  ⚠ .pub 与私钥不匹配' : '';
      console.log(`  ${mark(k.ok)} ${k.path}${extra}${warn}`);
    }
    console.log('\n网络分层');
    console.log(`  ${mark(report.net.tcpGithub.ok)} TCP  github.com:443      ${report.net.tcpGithub.why}`);
    console.log(`  ${mark(report.net.tlsGithub.ok)} TLS  github.com:443      ${report.net.tlsGithub.why}`);
    console.log(`  ${mark(report.net.tcpSsh443.ok)} TCP  ssh.github.com:443  ${report.net.tcpSsh443.why}`);
    console.log(`  ${mark(report.net.api.ok)} API  api.github.com      ${report.net.api.ok ? 'HTTP ' + report.net.api.status : report.net.api.why}`);
    console.log(`  ${mark(report.gitHttps.ok)} GIT  HTTPS 传输          ${report.gitHttps.ok ? '可用' : (report.gitHttps.timedOut ? '超时' : '失败')}`);
    if (report.ssh) {
      console.log(`  ${mark(report.ssh.ok)} SSH  认证                ${report.ssh.verdict}${report.ssh.banner ? `  banner=${report.ssh.banner}` : ''}`);
    }
    console.log(`\n结论：${verdict}`);
    console.log(report.advice);
  }

  process.exit(d.ok ? 0 : 1);
}

// 只有被直接执行时才跑 main；被 import（单测）时不联网
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main().catch((e) => {
    console.error('gh-doctor 自身出错：', e && e.message ? e.message : e);
    process.exit(2);
  });
}
