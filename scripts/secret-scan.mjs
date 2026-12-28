#!/usr/bin/env node
// 密钥扫描（2026-11-20）。
//
// ## 为什么不直接在 pre-commit 里调 gitleaks
//
// 因为 gitleaks 是外部二进制，换台机器、或 ~/.workbuddy/bin 被清掉，
// `gitleaks not found` 会让 pre-commit 变成**静默放行**——门禁看起来还在，
// 实际一次都没生效。这类"永远绿的检查等于没有检查"是本项目踩过多次的坑
// （见经验第 8 条）。所以本脚本做两件事：优先用真 gitleaks，缺了就退到
// 内置规则集继续扫，并且**明确告诉人现在是降级模式**。
//
// 内置规则只覆盖「一眼就知道是凭据」的形态，不追覆盖率——它的职责是
// 「二进制不在时也不至于全裸」，不是替代 gitleaks 的 200+ 条规则。
//
// ## 用法
//
//   node scripts/secret-scan.mjs --staged     # 扫暂存区（pre-commit 默认）
//   node scripts/secret-scan.mjs --history    # 扫全部 git 历史
//   node scripts/secret-scan.mjs --dir        # 扫工作区当前文件
//
// 退出码：0 干净 / 1 发现疑似凭据 / 2 用法错误。

import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');

/** 找 gitleaks 二进制：环境变量优先，其次本机约定目录，最后 PATH。 */
function findGitleaks() {
  const cands = [
    process.env.GITLEAKS_BIN,
    path.join(homedir(), '.workbuddy', 'bin', 'gitleaks', 'gitleaks.exe'),
    path.join(homedir(), '.workbuddy', 'bin', 'gitleaks.exe'),
  ].filter(Boolean);
  for (const c of cands) if (existsSync(c)) return c;
  const probe = spawnSync('gitleaks', ['version'], { encoding: 'utf8', windowsHide: true });
  return probe.status === 0 ? 'gitleaks' : null;
}

// ── 内置兜底规则 ────────────────────────────────────────────────
// 只收「形态即凭据」的：云厂商前缀、私钥头、带口令的连接串、赋值形态。
// 故意不收泛化的长十六进制串——那会把 session id、hash、构建产物全报出来，
// 第一次跑就满屏红，人会直接关掉告警（detect-secrets 的教训）。
const BUILTIN_RULES = [
  { id: 'aws-access-key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: 'github-token', re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { id: 'openai-style-key', re: /\bsk-[A-Za-z0-9_-]{32,}\b/ },
  { id: 'slack-token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { id: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: 'private-key-block', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { id: 'db-url-with-password', re: /\b(?:mongodb(?:\+srv)?|mysql|postgres(?:ql)?|redis|amqp):\/\/[^:\s/]+:[^@\s]+@/ },
  { id: 'jwt', re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  {
    id: 'credential-assignment',
    // 关键词 + 分隔符 + 一个"像值"的串。要求值里同时有字母和数字，
    // 或者长度足够，避免 `token: 'xxx'`、`password: '***'` 这类占位符刷屏。
    re: /\b(?:access_?token|console_?token|api_?key|secret_?key|client_?secret|password|passwd)\b["']?\s*[:=]\s*["'](?=[A-Za-z0-9_\-./]{16,}["'])(?=[^"']*\d)(?=[^"']*[A-Za-z])[^"']+["']/i,
  },
];

const PLACEHOLDER_RE = /(REDACTED|\*\*\*|xxxxxxxx|your[_-]?(api[_-]?)?(key|token|secret)|placeholder|example[_-]?token)/i;
/** 测试脚本本身就是假密钥语料库，与 .gitleaks.toml 的 allowlist 保持同一口径。 */
const ALLOW_PATH_RE = /^scripts\/test-[^/]+\.mjs$/;

function gitStagedFiles() {
  const out = execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACM'], {
    cwd: REPO, encoding: 'utf8',
  });
  return out.split(/\r?\n/).filter(Boolean);
}

/** 取暂存区版本的文本（不是工作区版本——提交进去的才是要拦的）。 */
function stagedContent(file) {
  try {
    return execFileSync('git', ['show', `:${file}`], { cwd: REPO, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
  } catch {
    return null;
  }
}

function scanBuiltinStaged() {
  const files = gitStagedFiles();
  const hits = [];
  for (const f of files) {
    if (ALLOW_PATH_RE.test(f)) continue;
    const text = stagedContent(f);
    if (!text || text.includes('\u0000')) continue; // 二进制跳过
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.length > 4000) continue; // 压缩过的单行产物，跳过避免误报
      for (const rule of BUILTIN_RULES) {
        if (!rule.re.test(line)) continue;
        if (PLACEHOLDER_RE.test(line)) continue;
        hits.push({ rule: rule.id, file: f, line: i + 1 });
        break;
      }
    }
  }
  return hits;
}

function main() {
  const mode = process.argv.includes('--history') ? 'history'
    : process.argv.includes('--dir') ? 'dir'
      : 'staged';

  const bin = findGitleaks();

  if (bin) {
    // gitleaks 的 -v 明细走 stderr，这里合并捕获后原样转出，
    // 行首加两个空格便于与 git 自己的输出区分。
    const args = mode === 'staged'
      ? ['git', REPO, '--staged', '--redact', '--no-banner', '-v']
      : mode === 'history'
        ? ['git', REPO, '--redact', '--no-banner', '-v']
        : ['dir', REPO, '--redact', '--no-banner', '-v'];
    const cfg = path.join(REPO, '.gitleaks.toml');
    if (existsSync(cfg)) args.push('--config', cfg);

    const r = spawnSync(bin, args, { cwd: REPO, encoding: 'utf8' });
    const log = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
    if (r.status === 0) {
      if (mode === 'staged') console.log('[secret-scan] 暂存区无凭据（gitleaks ' + gitleaksVersion(bin) + '）');
      return 0;
    }
    console.error('');
    console.error('【密钥扫描】发现疑似凭据，已拦下。');
    console.error(log.split(/\r?\n/).filter((l) => /WRN|ERR|Finding|RuleID|File|Secret|Line|Match|leaks found/i.test(l))
      .map((l) => '  ' + l).join('\n'));
    console.error('');
    console.error('确认是误报：把该处加进 .gitleaks.toml 的 allowlist，或在该行写 `gitleaks:allow`。');
    console.error('确认是真凭据：不要提交，先轮换 key 再改代码引用。');
    return 1;
  }

  // 降级路径
  const hits = scanBuiltinStaged();
  console.log('[secret-scan] ⚠ 未找到 gitleaks 二进制，已降级为内置规则（覆盖 9 类常见形态，不是全量）');
  console.log('[secret-scan]   安装：见 scripts/secret-scan.mjs 顶部说明，或设 GITLEAKS_BIN 指向可执行文件');
  if (!hits.length) {
    console.log('[secret-scan] 暂存区未命中');
    return 0;
  }
  console.error('');
  console.error('【密钥扫描·降级模式】发现疑似凭据，已拦下。');
  for (const h of hits) console.error(`  ${h.file}:${h.line}  [${h.rule}]`);
  console.error('');
  console.error('确认是误报：加进 .gitleaks.toml allowlist；确认是真凭据：先轮换再改代码。');
  return 1;
}

function gitleaksVersion(bin) {
  try {
    return execFileSync(bin, ['version'], { encoding: 'utf8' }).trim().split(/\s+/).pop();
  } catch {
    return '?';
  }
}

process.exit(main());
