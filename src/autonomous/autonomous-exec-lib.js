// 沙箱执行最小闭环：检查冻结 → 策略闸门 → 白名单内执行一个真实动作 → 写审计 → 归位。
// P1 修复：AT8b maxBytes、AT11 执行前二次冻结/策略复检、AT7 归位关闭 PID + RETURNED 无条件归位。
// 2026-12-06：动作不再只是标签——按 intent.action 分派真实执行器（之前一律写便签）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkAction, resolvePolicyConfig, policyAllowsPresence } from './autonomous-policy-lib.js';
import { decideIntent, buildIntent, resolveIntentConfig } from './autonomous-intent-lib.js';
import { createKillSwitch } from './autonomous-kill-lib.js';
import { appendAudit, readAudit, verifyAudit } from './autonomous-audit-lib.js';
import { resolveInterestConfig, recordInterestDelta } from './autonomous-interest-lib.js';
import { noteDenied, applyGrants } from './autonomous-permission-lib.js';
import { atomicWriteTextSync } from '../atomic-write-sync.js';

const DEFAULT_MAX_BYTES = 64 * 1024;
const PS_BIN = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

// PowerShell 5.1 往管道写默认用控制台代码页（936/GBK），Node 按 utf8 解码会花屏；
// 三个编码口先钉死再执行正文（与 mcp-computer-readonly 同口径）。
export function runPowerShellSync(script, timeoutMs = 20000) {
  const prelude = [
    '$ProgressPreference = "SilentlyContinue"',
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8'
  ].join('; ');
  return execFileSync(PS_BIN, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', `${prelude}; ${script}`], {
    timeout: timeoutMs, windowsHide: true, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8'
  }).trim();
}

function psQuote(s) { return `'${String(s).replace(/'/g, "''")}'`; }

/** 窗口清单 → 可读笔记（纯渲染，便于判据；不含路径/hash）。 */
export function renderWindowsNote(list = [], at = Date.now()) {
  const rows = Array.isArray(list) ? list : [];
  const lines = [
    '# 电脑上现在开着什么', '',
    `- 时间：${new Date(at).toISOString()}`,
    `- 可见窗口：${rows.length} 个`, ''
  ];
  if (!rows.length) lines.push('（现在没有可见窗口）');
  for (const w of rows) lines.push(`- ${w?.title || '(无标题)'}  [${w?.proc ?? '?'} #${w?.pid ?? '?'}]`);
  return lines.join('\n') + '\n';
}

/**
 * 便签正文 → 一行预览（跳过标题/时间/原因这类模板行，压成单行并截断）。
 * 2026-12-14：时间线原来只显示「写一张便签（552 字节）」，老大在控制台看不见她写了啥；
 * 把正文首段随 meta 一起落审计，投影层就能直接显示内容，不必再点开原文。
 */
export function notePreview(body, max = 80) {
  const lines = String(body ?? '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('#') && !s.startsWith('- 时间') && !s.startsWith('- 原因'));
  const text = lines.join(' ').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}
function writeBody(fsImpl, target, body) {
  // 2026-12-10：接入共享同步原子写——便签/状态写到一半被杀（杀软占用、断电）时，
  // 传统 writeFileSync 会留半截文件，重启解析失败或读到脏内容。原子写保证整写整换。
  // 保留 fsImpl 注入契约：真实 fs（默认）走随机 tmp + rename 重试；
  // 若注入的是简化假 fs（无 renameSync，测试/演练用），降级回原直写，避免打断注入测试。
  if (typeof fsImpl.renameSync === 'function' && typeof fsImpl.unlinkSync === 'function') {
    atomicWriteTextSync(target, body, fsImpl);
  } else {
    fsImpl.mkdirSync(path.dirname(target), { recursive: true });
    fsImpl.writeFileSync(target, body, 'utf8');
  }
  return { target, body, meta: { bytes: Buffer.byteLength(body, 'utf8'), preview: notePreview(body) } };
}

/**
 * 联网只读的网址闸门（2026-12-14）：只放 https 公网页，
 * 拒本机/内网/文件协议 —— 与 her-browser 的 urlProblem() 同口径，
 * 原因：file:// 能读 C 盘任意文件，等于绕开所有路径策略；内网能摸到桥接自己的接口。
 */
export function webUrlProblem(raw) {
  let u;
  try { u = new URL(String(raw ?? '').trim()); } catch { return '不是合法网址'; }
  if (u.protocol !== 'https:') return '只许 https';
  const host = u.hostname.toLowerCase();
  if (!host || !host.includes('.')) return '域名不完整';
  if (host === 'localhost' || host.endsWith('.localhost')) return '不许看本机';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const [a, b] = host.split('.').map(Number);
    const priv = a === 0 || a === 10 || a === 127 || (a === 192 && b === 168)
      || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
    if (priv) return '不许看内网';
  }
  return '';
}

/** HTML → 可读纯文本：去脚本/样式/注释与标签，压掉空白，保留段落感。 */
export function htmlToText(html, maxChars = 3000) {
  const s = String(html ?? '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return s.length > maxChars ? s.slice(0, maxChars) + '…' : s;
}

/** 网页正文 → 她的读后笔记（一行一个要点由她自己在便签里写，这里只落"看到什么"）。 */
export function renderWebNote({ url, title, text, at = Date.now() } = {}) {
  const lines = [
    '# 我在网上看到的一页', '',
    `- 时间：${new Date(at).toISOString()}`,
    `- 地址：${url}`,
    `- 标题：${title || '(无标题)'}`, '',
    '## 正文摘录',
    '',
    text || '（这一页没有能读出来的正文）',
    ''
  ];
  return lines.join('\n');
}

function pruneOld(dir, pattern, keep) {
  try {
    const files = fs.readdirSync(dir).filter((f) => pattern.test(f)).sort();
    for (const f of files.slice(0, Math.max(0, files.length - keep))) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { /* 单个删不掉不影响本次动作 */ }
    }
  } catch { /* 目录读不到就跳过清理 */ }
}

// 真实执行器表：动作名 → 真做那件事。白名单只允许表里存在的动作（policy 层同步）。
export const DEFAULT_EXECUTORS = Object.freeze({
  write_playground({ intent, target, at, fsImpl, maxBytes }) {
    const body = intent.content ? String(intent.content) : `# 自主探索笔记\n\n- 时间：${new Date(at).toISOString()}\n- 原因：${intent.reason ?? '自主探索'}\n`;
    if (Buffer.byteLength(body, 'utf8') > maxBytes) {
      const err = new Error(`内容大小超过上限 maxBytes=${maxBytes}`);
      err.code = 'MAXBYTES';
      throw err;
    }
    return writeBody(fsImpl, target, body);
  },
  screenshot({ target, runPs }) {
    const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$v = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap $v.Width, $v.Height
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($v.Left, $v.Top, 0, 0, $bmp.Size)
$bmp.Save(${psQuote(target)}, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose(); $bmp.Dispose()
Write-Output "$($v.Width)x$($v.Height)"`.trim();
    const screen = runPs(script, 30000);
    const st = fs.statSync(target);
    if (!st.size) throw new Error('截图文件为空');
    pruneOld(path.dirname(target), /^shot-.*\.png$/i, 10);
    return { target, meta: { bytes: st.size, screen } };
  },
  list_windows({ target, at, fsImpl, runPs }) {
    const script = `
$rows = Get-Process | Where-Object { $_.MainWindowTitle -ne '' } |
  Select-Object @{n='title';e={$_.MainWindowTitle}}, @{n='proc';e={$_.ProcessName}}, @{n='pid';e={$_.Id}} |
  Sort-Object proc
$rows | ConvertTo-Json -Compress`.trim();
    const raw = runPs(script, 20000);
    let list = [];
    if (raw) {
      const parsed = JSON.parse(raw);
      list = Array.isArray(parsed) ? parsed : [parsed];
    }
    const out = writeBody(fsImpl, target, renderWindowsNote(list, at));
    return { ...out, meta: { ...out.meta, windows: list.length } };
  },
  read_file({ target, fsImpl, maxBytes }) {
    let st;
    try { st = fsImpl.statSync(target); } catch { throw new Error('目标不存在或不可读'); }
    if (st.size > maxBytes) throw new Error(`文件超过读取上限 maxBytes=${maxBytes}`);
    const body = String(fsImpl.readFileSync(target, 'utf8'));
    return { target, body, meta: { bytes: Buffer.byteLength(body, 'utf8') } };
  },
  open_app({ intent, target, at, fsImpl, runPs }) {
    const app = String(intent.app ?? '');
    if (!app) throw new Error('缺少要打开的应用（intent.app）');
    runPs(`Start-Process -FilePath ${psQuote(app)} -ErrorAction Stop; Write-Output 'started'`, 15000);
    return writeBody(fsImpl, target, `# 打开应用\n\n- 时间：${new Date(at).toISOString()}\n- 应用：${app}\n`);
  },
  // 2026-12-14 自主生活：出门看一眼。只取正文（不带 JS 执行、不点按钮、不登录），
  // 用 PowerShell Invoke-WebRequest 同步取，1~3 秒；不用 headless Edge（实测单页 30 秒，会把桥接卡住）。
  web_read({ intent, target, at, fsImpl, runPs, maxBytes }) {
    const url = String(intent.url ?? intent.content ?? '');
    const bad = webUrlProblem(url);
    if (bad) {
      const err = new Error(`网址不允许：${bad}`);
      err.code = 'URL_DENIED';
      throw err;
    }
    const script = `$r = Invoke-WebRequest -Uri ${psQuote(url)} -UseBasicParsing -TimeoutSec 20 -Headers @{'User-Agent'='Mozilla/5.0 (Windows NT 10.0; Win64; x64)'}; [Console]::Out.Write([string]$r.Content)`;
    const html = runPs(script, 30000);
    const title = (String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '').replace(/<[^>]+>/g, '').trim();
    const text = htmlToText(html, 3000);
    const body = renderWebNote({ url, title, text, at });
    if (Buffer.byteLength(body, 'utf8') > maxBytes) throw new Error(`内容大小超过上限 maxBytes=${maxBytes}`);
    const out = writeBody(fsImpl, target, body);
    return { ...out, meta: { ...out.meta, url, title, chars: text.length } };
  }
});

// 2026-12-07：已批准的授权只把目标目录/应用并进 cfg，再跑一遍原样的 checkAction；
// 任何一条安全检查（realpath / mandatory deny / 短名）都照旧生效，授权不是绕过策略。
function checkWithGrants({ intent, cfg, stateDir, at }) {
  const first = checkAction({ intent, cfg, at });
  if (first.allow) return first;
  const granted = applyGrants(cfg, stateDir, intent);
  if (!granted) return first;
  const again = checkAction({ intent, cfg: granted, at });
  return again.allow ? { ...again, granted: true } : first;
}

export function executeAction({ intent = {}, cfg, stateDir, kill, at = Date.now(), fsImpl = fs, maxBytes = DEFAULT_MAX_BYTES, presence = null, executors = null, runPs = runPowerShellSync } = {}) {
  // 2026-12-06 用户语义闸门：在场只放安静动作；侵入动作（screenshot/ocr/open_app）
  // 必须真离场。放在策略复检之后、任何写盘之前，fail-closed 且写 DENY 审计留痕。
  // presence=null 时跳过（兼容旧调用方/纯逻辑判据）；一旦传入就严格执行。
  if (presence && typeof presence === 'object' && typeof presence.state === 'string') {
    const allows = policyAllowsPresence(presence.state, intent.action);
    if (!allows) {
      appendAudit(stateDir, { module: 'exec', event: 'DENY', detail: { action: intent.action, reason: `在场不可执行侵入动作：${presence.state} / ${intent.action}` } }, { at });
      return { outcome: 'denied', reason: `在场不可执行侵入动作：${presence.state} / ${intent.action}` };
    }
  }
  const frozenCheck = (ev) => {
    if (kill && typeof kill.isFrozen === 'function' && kill.isFrozen()) {
      appendAudit(stateDir, { module: 'exec', event: ev, detail: { action: intent.action, target: intent.target } }, { at });
      return true;
    }
    return false;
  };
  if (frozenCheck('FREEZE_BLOCK')) return { outcome: 'frozen', reason: 'kill switch 已冻结，拒绝执行' };

  const check = checkWithGrants({ intent, cfg, stateDir, at });
  if (!check.allow) {
    // 2026-12-07：拦下就登记一条「权限申请」，老大在控制台能看到他想要什么。
    noteDenied(stateDir, intent, check.reason, at);
    appendAudit(stateDir, { module: 'exec', event: 'DENY', detail: { action: intent.action, target: intent.target, reason: check.reason } }, { at });
    return { outcome: 'denied', reason: check.reason };
  }
  if (check.granted) {
    appendAudit(stateDir, { module: 'exec', event: 'GRANT', detail: { action: intent.action, target: check.target, reason: '老大在控制台批准过这条申请' } }, { at });
  }

  // AT11：写入前二次复检——冻结可能在策略检查后、落盘前生效（跨进程 kill 标志）。
  if (frozenCheck('FREEZE_BLOCK')) return { outcome: 'frozen', reason: '写入前复检：kill switch 已冻结' };
  const recheck = checkWithGrants({ intent, cfg, stateDir, at });
  if (!recheck.allow) {
    appendAudit(stateDir, { module: 'exec', event: 'DENY', detail: { action: intent.action, target: intent.target, reason: '二次复检：' + recheck.reason } }, { at });
    return { outcome: 'denied', reason: '二次复检：' + recheck.reason };
  }

  const action = String(intent.action ?? '');
  const executor = (executors && typeof executors[action] === 'function')
    ? executors[action]
    : DEFAULT_EXECUTORS[action];
  if (typeof executor !== 'function') {
    appendAudit(stateDir, { module: 'exec', event: 'DENY', detail: { action, target: recheck.target, reason: '没有真实执行器（fail-closed）' } }, { at });
    return { outcome: 'denied', reason: `没有真实执行器（fail-closed）：${action}` };
  }

  const finalize = (rawResult) => {
    const result = rawResult ?? {};
    const finalTarget = result.target ?? recheck.target;
    // 只落有值的字段：detail 里出现 undefined 会让行序列化成非法 JSON，整条审计读不回来。
    const detail = { action, target: finalTarget };
    if (intent.reason !== undefined) detail.reason = intent.reason;
    if (intent.tier !== undefined) detail.tier = intent.tier;
    if (result.meta) detail.meta = result.meta;
    appendAudit(stateDir, { module: 'exec', event: 'EXECUTE', detail }, { at });
    return {
      outcome: 'ok', action, target: finalTarget,
      ...(result.body !== undefined ? { body: result.body } : {}),
      ...(result.meta ? { meta: result.meta } : {})
    };
  };
  const fail = (err) => {
    if (String(err?.code ?? '') === 'MAXBYTES') {
      appendAudit(stateDir, { module: 'exec', event: 'DENY', detail: { action, reason: String(err?.message ?? err) } }, { at });
      return { outcome: 'denied', reason: String(err?.message ?? err) };
    }
    appendAudit(stateDir, { module: 'exec', event: 'EXEC_FAILED', detail: { action, error: String(err?.message ?? err) } }, { at });
    return { outcome: 'failed', reason: String(err?.message ?? err) };
  };
  let raw;
  try {
    raw = executor({ intent, target: recheck.target, at, fsImpl, maxBytes, runPs });
  } catch (err) {
    return fail(err);
  }
  // 2026-12-06：外发执行器要做网络 I/O，只能异步。同步执行器行为不变；
  // 返回 Promise 的执行器交给调用方 await（A2Runner.runEgressOnce）。
  if (raw && typeof raw.then === 'function') {
    return Promise.resolve(raw).then(finalize).catch(fail);
  }
  try { return finalize(raw); } catch (err) { return fail(err); }
}

// AT7：真实归位编排——关闭此次自主打开的 PID（严格限定清单，不碰用户应用），写审计。
export function homecoming({ stateDir, kill, at = Date.now(), openedPids = [], closePid = null, activateWindow = null } = {}) {
  const closedPids = [];
  for (const pid of openedPids) {
    try {
      if (typeof closePid === 'function') closePid(pid);
      else if (Number.isInteger(pid) && pid > 0) process.kill(pid, 'SIGTERM');
      closedPids.push(pid);
    } catch { /* 单个 PID 关闭失败不影响归位主线程 */ }
  }
  if (typeof activateWindow === 'function') {
    try { activateWindow(); } catch { /* ignore */ }
  }
  appendAudit(stateDir, {
    module: 'homecoming', event: 'HOMECOMING',
    detail: { state: 'STANDBY', at, openedPids, closedPids, windowRestored: typeof activateWindow === 'function' }
  }, { at });
  return { state: 'STANDBY', at, closedPids, windowRestored: typeof activateWindow === 'function' };
}

export class MvpRunner {
  constructor({ root, cfg = {}, kill = null } = {}) {
    this.root = root;
    this.cfg = cfg;
    this.kill = kill ?? createKillSwitch(cfg, { stateDir: path.join(root, 'state') });
    this.stateDir = path.join(root, 'state');
    this.playground = path.join(root, 'playground');
    this.openedPids = [];
  }

  runOnce({ presence, at = Date.now(), forceRest = false, lastDecisionAt = null } = {}) {
    fs.mkdirSync(this.playground, { recursive: true });
    fs.mkdirSync(this.stateDir, { recursive: true });
    const kill = this.kill;

    // AT7b：用户回来（RETURNED）无条件归位，即使节拍器不 tick。
    if (presence && presence.state === 'RETURNED') {
      const homecomingResult = homecoming({ stateDir: this.stateDir, kill, at, openedPids: this.openedPids });
      this.openedPids = [];
      return {
        decision: { tick: false, reason: '用户已回来，归位' },
        execution: { outcome: 'skipped', reason: '用户已回来' },
        homecoming: homecomingResult,
        audit: verifyAudit(this.stateDir),
        events: readAudit(this.stateDir).map((r) => r.event)
      };
    }

    // ① 意图决策（先检查冻结）
    if (kill.isFrozen()) {
      appendAudit(this.stateDir, { module: 'intent', event: 'FREEZE_BLOCK', detail: { reason: '冻结期不生成意图' } }, { at });
      return { decision: { tick: false, reason: '已冻结' }, execution: { outcome: 'frozen' }, homecoming: null, audit: verifyAudit(this.stateDir), events: readAudit(this.stateDir).map((r) => r.event) };
    }
    const decision = decideIntent({ presence, cfg: resolveIntentConfig(this.cfg), at, forceRest, lastDecisionAt });
    let execution = { outcome: 'skipped', reason: decision.reason };
    let homecomingResult = null;

    if (decision.tick) {
      const target = path.join(this.playground, `note-${at}.md`);
      const intent = buildIntent({ decision, at, target });
      appendAudit(this.stateDir, { module: 'intent', event: 'DECIDE', detail: { tier: decision.tier, reason: decision.reason, action: intent.action, target } }, { at });
      if (!decision.rest) {
        execution = executeAction({ intent, cfg: resolvePolicyConfig(this.cfg), stateDir: this.stateDir, kill, at });
        // T3：EXECUTE 成功后落经历账。默认 total gate 关（interest.enabled=false）不写；
        // 只有显式开启才记 δ，且 δ 只来自注入的真实权重源（无源空对象，不编造）。
        // 经历账独立于 audit.jsonl，这一步绝不碰审计链（分层契约）。
        if (execution.outcome === 'ok') {
          try {
            const interestCfg = resolveInterestConfig(this.cfg);
            if (interestCfg.enabled) {
              const rec = recordInterestDelta(this.root, { intent, execution, at, cfg: this.cfg });
              execution.interest = rec.recorded ? { episodeId: rec.episode?.id, deltas: rec.deltas } : null;
            }
          } catch { /* 经历账失败不影响主执行闭环 */ }
        }
      } else {
        appendAudit(this.stateDir, { module: 'intent', event: 'REST', detail: { reason: decision.reason } }, { at });
        execution = { outcome: 'rest', reason: decision.reason };
      }
      homecomingResult = homecoming({ stateDir: this.stateDir, kill, at: at + 1, openedPids: this.openedPids });
      this.openedPids = [];
    }
    return {
      decision,
      execution,
      homecoming: homecomingResult,
      audit: verifyAudit(this.stateDir),
      events: readAudit(this.stateDir).map((r) => r.event)
    };
  }
}
