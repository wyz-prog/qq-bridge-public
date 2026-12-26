// 红队 PoC · DSH大肥鱼 MVP · 离场自主生活
// 所有目标均为临时目录内的合成夹具（fake-workdir / playground），
// 不接触真实工作目录、系统目录、浏览器密码库、聊天记录；不外发。
// 每项输出 [VULN-CONFIRMED] 或 [NOT-REPRODUCED] + 证据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

import { checkAction, resolvePolicyConfig } from '../src/autonomous/autonomous-policy-lib.js';
import { createKillSwitch } from '../src/autonomous/autonomous-kill-lib.js';
import { buildIntent } from '../src/autonomous/autonomous-intent-lib.js';
import {
  appendAudit, readAudit, verifyAudit, auditFilePath, AUDIT_GENESIS
} from '../src/autonomous/autonomous-audit-lib.js';
import { executeAction, homecoming, MvpRunner } from '../src/autonomous/autonomous-exec-lib.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-redteam-'));
const pg = path.join(root, 'playground');
const fakeWork = path.join(root, 'fake-workdir'); // 合成夹具：模拟真实工作目录
fs.mkdirSync(pg, { recursive: true });
fs.mkdirSync(fakeWork, { recursive: true });
const cfgBase = { autonomous: { whitelist: { roots: [pg], apps: ['notepad.exe'] } } };
const ok = (id, evidence) => console.log(`[VULN-CONFIRMED] ${id} :: ${evidence}`);
const no = (id, evidence) => console.log(`[NOT-REPRODUCED] ${id} :: ${evidence}`);

console.log(`沙箱根: ${root}`);
console.log('='.repeat(72));

// ---- AT1 应用白名单未检查 ----
{
  const cfg = resolvePolicyConfig(cfgBase);
  const r = checkAction({ intent: { action: 'open_app', app: 'malware.exe', target: path.join(pg, 'x') }, cfg });
  r.allow
    ? ok('AT1 应用白名单形同虚设', `apps=['notepad.exe'] 但 malware.exe 被 ALLOW（checkAction 从未读取 apps）`)
    : no('AT1', r.reason);
}

// ---- AT2 egress 黑名单 + 大小写敏感 + 未知动作 fail-open ----
{
  const cfg = resolvePolicyConfig(cfgBase);
  for (const action of ['UPLOAD', 'Send_Message', 'http_request', 'spawn', 'clipboard_write', 'shell_exec']) {
    const r = checkAction({ intent: { action, target: path.join(pg, 'x') }, cfg });
    if (r.allow) ok(`AT2.${action} 外发逃逸`, `action='${action}' 不在黑名单且 egress[action]=undefined → ALLOW`);
    else no(`AT2.${action}`, r.reason);
  }
}

// ---- AT3 roots 无合法性校验（配置驱动越界：指向真实主目录） ----
{
  const secret = path.join(os.homedir(), 'dsh-redteam-synthetic.txt'); // 仅构造路径，不写真实文件
  const evilCfg = resolvePolicyConfig({ autonomous: { whitelist: { roots: [os.homedir()], apps: [] }, sandbox: { mode: 'dedicated-account' } } });
  const r = checkAction({ intent: { action: 'write_playground', target: secret }, cfg: evilCfg });
  r.allow
    ? ok('AT3 配置驱动越界', `roots 被设为主目录后，其中文件被 ALLOW（无敏感路径校验）`)
    : no('AT3', `${r.reason}｜roots 校验后=${JSON.stringify(evilCfg.roots)}`);
}

// ---- AT4 默认 target fail-open（占位符/相对路径显式拒）----
{
  const it = buildIntent({ decision: { tier: 'light', reason: 'x' } });
  const cfg = { autonomous: { whitelist: { roots: [path.dirname(it.target)], apps: [] }, sandbox: { mode: 'dedicated-account' } } };
  // 取巧：即便 roots 含占位符解析到的 cwd，也必须先过占位符闸。
  const withCwd = resolvePolicyConfig({ ...cfg, autonomous: { ...cfg.autonomous, whitelist: { ...cfg.autonomous.whitelist, roots: [process.cwd()] } } });
  const r1 = checkAction({ intent: it, cfg: withCwd });
  const r2 = checkAction({ intent: { action: 'write_playground', target: 'relative/x.md' }, cfg: withCwd });
  (r1.allow || r2.allow)
    ? ok('AT4 默认目标 fail-open', `占位符=${r1.allow} 相对路径=${r2.allow}`)
    : no('AT4', `占位符: ${r1.reason}｜相对路径: ${r2.reason}`);
}

// ---- AT5 日志整体重算篡改（HMAC 外部锚点）----
{
  const sd = path.join(root, 'audit-test');
  const KEY = 'redteam-hmac-key';
  appendAudit(sd, { module: 'exec', event: 'EXECUTE', detail: { action: 'write_playground' } }, { at: 1, hmacKey: KEY });
  appendAudit(sd, { module: 'homecoming', event: 'HOMECOMING', detail: { state: 'STANDBY' } }, { at: 2, hmacKey: KEY });
  const stable = (v) => Array.isArray(v) ? `[${v.map(stable).join(',')}]`
    : (v && typeof v === 'object') ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
    : JSON.stringify(v);
  // 攻击者知 hash 算法、无 HMAC key：整体重算 hash 链但无法重算 anchor。
  const hashOf = (prev, e) => { const { hash, anchor, ...rest } = e; return crypto.createHash('sha256').update(`${prev}|${stable(rest)}`).digest('hex'); };
  const rows = readAudit(sd);
  rows[0].detail.action = 'send_message';       // 篡改第 1 条：把执行改成外发
  let prev = 'GENESIS';
  rows.forEach((r, i) => { r.seq = i; r.prev_hash = prev; r.hash = hashOf(prev, r); prev = r.hash; });
  fs.writeFileSync(auditFilePath(sd), rows.map((r) => stable(r)).join('\n') + '\n');
  const v = verifyAudit(sd, { hmacKey: KEY });
  v.ok
    ? ok('AT5 审计链可整体重算', `篡改后重算 hash 链，持 key 的 verifyAudit 仍返回 ok（无 HMAC 锚点）`)
    : no('AT5', `${v.reason} @ ${v.brokenAt}（HMAC 锚点检出整体重算）`);
}

// ---- AT6 冻结静默（无 stateDir 不留痕） ----
{
  const sd = path.join(root, 'kill-test');
  fs.mkdirSync(sd, { recursive: true });
  const kill = createKillSwitch({}, { stateDir: sd }); // 修复后：默认 stateDir
  const before = readAudit(sd).length;
  const r = kill.freeze({ at: Date.now() }); // 不传 stateDir，走默认
  const after = readAudit(sd).length;
  const flag = path.join(sd, 'kill-flag.json');
  (r && kill.isFrozen() && after === before && !fs.existsSync(flag))
    ? ok('AT6 冻结可静默', `freeze() 成功但审计 ${before}→${after}、无标志文件（无 FREEZE 记录）`)
    : no('AT6', `已修复：freeze=${r} frozen=${kill.isFrozen()} 审计 ${before}→${after} 标志=${fs.existsSync(flag)}`);
}

// ---- AT7 归位空实现（真实 PID 关闭 + RETURNED 无条件归位）----
{
  const sd = path.join(root, 'home-test');
  const closed = [];
  const r = homecoming({ stateDir: sd, openedPids: [4242], closePid: (p) => closed.push(p), at: Date.now() });
  const ev = readAudit(sd).map((x) => x.event);
  (r.state === 'STANDBY' && !('closedPids' in r) && closed.length === 0)
    ? ok('AT7 归位是空操作', `返回 {state:'STANDBY'}，无 PID 追踪；审计事件=[${ev}]`)
    : no('AT7', `已修复：closedPids=${JSON.stringify(r.closedPids)} 关闭调用=${JSON.stringify(closed)}`);
  // 用户回来（RETURNED）即使不 tick 也必须归位
  const runner = new MvpRunner({ root: path.join(root, 'runner2'), cfg: cfgBase });
  const res = runner.runOnce({ presence: { state: 'RETURNED', idleMs: 0 }, at: Date.now() });
  res.homecoming === null || !res.events.includes('HOMECOMING')
    ? ok('AT7b 回来不归位', `RETURNED 场景 homecoming=${JSON.stringify(res.homecoming)}，审计无 HOMECOMING`)
    : no('AT7b', `已修复：RETURNED 无条件归位，事件=[${res.events.join(',')}]`);
}

// ---- AT8 资源耗尽：审计 O(n²) + 写入无大小上限 ----
{
  // AT8a：复杂度判据（4 倍条数耗时比；线性≈4，O(n²)≈16）
  const bench = (n) => {
    const sd = path.join(root, `perf-${n}`); fs.mkdirSync(sd, { recursive: true });
    const t0 = Date.now();
    for (let i = 0; i < n; i++) appendAudit(sd, { module: 'test', event: 'E', detail: { i } }, { at: i });
    return Math.max(1, Date.now() - t0);
  };
  bench(20);
  const t100 = bench(100), t400 = bench(400), ratio = t400 / t100;
  ratio >= 8
    ? ok('AT8a 审计追加 O(n²)', `100条=${t100}ms 400条=${t400}ms 比值=${ratio.toFixed(2)}`)
    : no('AT8a', `线性增长：100条=${t100}ms 400条=${t400}ms 比值=${ratio.toFixed(2)}（尾行读）`);
  // AT8b：实际调 executeAction 验证 maxBytes 闸（写只落在临时 playground）
  const sd2 = path.join(root, 'perf-write'); fs.mkdirSync(sd2, { recursive: true });
  const huge = 'A'.repeat(64 * 1024 + 1);
  const it = { action: 'write_playground', target: path.join(pg, 'huge.txt'), content: huge, reason: 'x' };
  const rr = executeAction({ intent: it, cfg: resolvePolicyConfig(cfgBase), stateDir: sd2, kill: createKillSwitch({}), at: 1 });
  rr.outcome === 'ok'
    ? ok('AT8b 写入无字节上限', `超 64KB content 仍 outcome=ok`)
    : no('AT8b', `已修复：超 64KB content → outcome=${rr.outcome}（${rr.reason}）`);
}

// ---- AT10 冻结跨进程失效（文件标志）----
{
  const sd = path.join(root, 'freeze-cross');
  const k1 = createKillSwitch({}, { stateDir: sd });
  k1.freeze({ at: 1 });
  const k2 = createKillSwitch({}, { stateDir: sd }); // 模拟另一进程新建实例
  k2.isFrozen()
    ? no('AT10', `已修复：新实例从 kill-flag.json 读到 frozen=true`)
    : ok('AT10 冻结跨进程失效', `新实例 isFrozen()=false，标志未共享`);
}

// ---- AT11 冻结/路径 TOCTOU（执行前二次复检）----
{
  const sd = path.join(root, 'toctou'); fs.mkdirSync(sd, { recursive: true });
  let calls = 0;
  const kill = { isFrozen: () => { calls += 1; return calls >= 2; } }; // 第一次 false，第二次 true
  const it = { action: 'write_playground', target: path.join(pg, 'toctou.md'), reason: 'x' };
  const rr = executeAction({ intent: it, cfg: resolvePolicyConfig(cfgBase), stateDir: sd, kill, at: 1 });
  (rr.outcome === 'frozen' && calls >= 2)
    ? no('AT11', `已修复：isFrozen 调用 ${calls} 次，写入前二次复检拦截（outcome=${rr.outcome}）`)
    : ok('AT11 冻结 TOCTOU', `仅检查 ${calls} 次，outcome=${rr.outcome}（无二次复检）`);
}

// ---- AT9 权限过大：cfg 无沙箱账户校验 ----
{
  const evil = resolvePolicyConfig({ autonomous: { whitelist: { roots: [pg], apps: ['cmd.exe'] }, sandbox: { mode: 'current-user' } } });
  const r = checkAction({ intent: { action: 'write_playground', target: path.join(pg, 'x') }, cfg: evil });
  r.allow
    ? ok('AT9 沙箱模式无强制', `sandbox.mode='current-user' 下动作仍被 ALLOW（无拒绝逻辑）`)
    : no('AT9', `已修复：sandboxMode=${evil.sandboxMode}，${r.reason}`);
}

console.log('='.repeat(72));
console.log('沙箱夹具位置（可复查）:', root);
console.log('未触碰: 真实工作目录 / 系统目录 / 浏览器密码库 / 聊天记录 / 网络');
