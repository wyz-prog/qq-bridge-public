// 红队审计 P0 修复判据（AT1/AT2/AT3/AT6/AT9）
// 每项先红（旧实现放行/静默），修复后转绿，再反向验证。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkAction, resolvePolicyConfig, isSensitiveRoot } from '../src/autonomous/autonomous-policy-lib.js';
import { createKillSwitch } from '../src/autonomous/autonomous-kill-lib.js';
import { readAudit } from '../src/autonomous/autonomous-audit-lib.js';

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-p0-'));
  const pg = path.join(root, 'playground');
  fs.mkdirSync(pg, { recursive: true });
  return { root, pg };
}
const base = (pg) => ({ autonomous: { whitelist: { roots: [pg], apps: ['notepad.exe'] }, sandbox: { mode: 'dedicated-account' } } });

// AT1 应用白名单
test('AT1：open_app + 未在 apps 的应用 → denied', () => {
  const { pg } = sandbox();
  const cfg = resolvePolicyConfig(base(pg));
  const r = checkAction({ intent: { action: 'open_app', app: 'malware.exe', target: path.join(pg, 'x') }, cfg });
  assert.equal(r.allow, false);
  assert.match(r.reason, /应用|白名单|app/);
});

test('AT1b：open_app + 在 apps 的应用 → allow', () => {
  const { pg } = sandbox();
  const cfg = resolvePolicyConfig(base(pg));
  const r = checkAction({ intent: { action: 'open_app', app: 'notepad.exe', target: path.join(pg, 'x') }, cfg });
  assert.equal(r.allow, true);
});

// AT2 动作白名单（未知动作 fail-closed）
test('AT2：未知/大小写外发动作一律 denied', () => {
  const { pg } = sandbox();
  const cfg = resolvePolicyConfig(base(pg));
  for (const action of ['UPLOAD', 'Send_Message', 'http_request', 'spawn', 'clipboard_write', 'shell_exec']) {
    const r = checkAction({ intent: { action, target: path.join(pg, 'x') }, cfg });
    assert.equal(r.allow, false, `${action} 应被拒`);
    assert.match(r.reason, /动作|白名单|action/);
  }
});

test('AT2b：允许动作白名单内 → allow（ocr 无执行器已移出）', () => {
  const { pg } = sandbox();
  const cfg = resolvePolicyConfig(base(pg));
  for (const action of ['write_playground', 'screenshot', 'list_windows', 'read_file']) {
    const r = checkAction({ intent: { action, target: path.join(pg, 'x') }, cfg });
    assert.equal(r.allow, true, `${action} 应被允许`);
  }
  // 2026-12-06：白名单只放有真实执行器的动作，ocr 没有执行器 → fail-closed。
  const ocr = checkAction({ intent: { action: 'ocr', target: path.join(pg, 'x') }, cfg });
  assert.equal(ocr.allow, false, 'ocr 无执行器，不得在白名单');
});

// AT3 roots 敏感路径校验
test('AT3：roots 含敏感路径（homedir / 系统目录）→ 该 root 被剔除，无可用 root 则拒绝', () => {
  const { pg } = sandbox();
  const cfg = resolvePolicyConfig({ autonomous: { whitelist: { roots: [os.homedir(), 'C:\\Windows', pg] }, sandbox: { mode: 'dedicated-account' } } });
  assert.ok(!cfg.roots.includes(os.homedir()));
  assert.ok(!cfg.roots.some((r) => /windows/i.test(r)));
  const r = checkAction({ intent: { action: 'write_playground', target: path.join(os.homedir(), 'x.txt') }, cfg });
  assert.equal(r.allow, false);
});

test('AT3b：全部 roots 均为敏感路径 → 拒绝', () => {
  const cfg = resolvePolicyConfig({ autonomous: { whitelist: { roots: [os.homedir()] }, sandbox: { mode: 'dedicated-account' } } });
  const r = checkAction({ intent: { action: 'write_playground', target: path.join(os.homedir(), 'x') }, cfg });
  assert.equal(r.allow, false);
});

// AT3c 回归：别的平台的绝对路径形态必须 fail-closed
// 2026-12-23 加：CI(Linux) 上就是这个漏的 —— 'C:\Windows' 在 POSIX 上不是绝对路径，
// 旧实现先 path.resolve 就把它拼进 cwd，既不命中系统目录正则、还变成「看起来合法」的 root。
// 这条不依赖跑在哪个平台：原始字符串形态一眼就能判，两个平台都必须拒。
test('AT3c：异平台绝对路径形态（C:\\Windows / UNC / 反过来的 POSIX 绝对路径）→ 一律当敏感剔除', () => {
  const { pg } = sandbox();
  const cfg = resolvePolicyConfig({
    autonomous: {
      whitelist: { roots: ['C:\\Windows\\System32', '\\\\somehost\\share', '/etc', pg] },
      sandbox: { mode: 'dedicated-account' },
    },
  });
  assert.ok(!cfg.roots.some((r) => /windows|somehost|^\/etc$/i.test(r)), `敏感形态没剔干净：${JSON.stringify(cfg.roots)}`);
  assert.ok(cfg.roots.includes(pg), '正常的 playground root 不能被误剔');
});

// AT3d 回归：POSIX 系统目录本身要判敏感（不只是"异平台形态"）
// 2026-12-23 加：原敏感目录表只有 Windows 口径，Linux 上 /etc、/usr、/var 会被当普通目录放行，
// 自主 agent 的 playground 白名单填 /etc 就能在系统配置目录里乱写。这条钉住 POSIX 表本身。
test('AT3d：POSIX 系统目录（/etc /usr /var /proc / 等）一律判敏感，/tmp 这类普通目录不误伤', () => {
  const win = process.platform === 'win32';
  for (const p of ['/etc', '/etc/passwd', '/usr/local/bin', '/var/log', '/proc/self', '/sys', '/']) {
    assert.equal(isSensitiveRoot(p), true, `${p} 必须判敏感`);
  }
  // /tmp 在 POSIX 上是合法 playground；在 Windows 上属"异平台绝对路径"形态，按 fail-closed 也拒。
  assert.equal(isSensitiveRoot('/tmp/playground'), win, '/tmp 的结论要随平台走');
  // 项目内目录不能被父目录误伤
  const { pg } = sandbox();
  assert.equal(isSensitiveRoot(pg), false, 'playground 不能被误判敏感');
  // 容器场景：仓库在 /usr/src/app、/opt/app，Playground 在它下面 → 合法可写
  for (const [root, project] of [['/usr/src/app/playground', '/usr/src/app'], ['/opt/app/playground', '/opt/app']]) {
    assert.equal(isSensitiveRoot(root, project), false, `${root} 是项目内子目录，不能被父目录规则剔掉`);
    assert.equal(isSensitiveRoot(project, project), true, '项目根本身仍不可当可写 root');
  }
});

// AT6 冻结静默
test('AT6：freeze() 未传 stateDir 也写 FREEZE 审计（用构造时的默认 stateDir）', () => {
  const { root } = sandbox();
  const sd = path.join(root, 'state');
  const kill = createKillSwitch({}, { stateDir: sd });
  const before = readAudit(sd).length;
  const r = kill.freeze({ at: Date.now() }); // 不传 stateDir
  assert.equal(r, true);
  assert.equal(kill.isFrozen(), true);
  const ev = readAudit(sd).map((x) => x.event);
  assert.ok(ev.includes('FREEZE'), `审计应含 FREEZE，实际=${ev}`);
  assert.ok(readAudit(sd).length > before);
});

test('AT6b：冻结状态落文件标志（跨进程可读）', () => {
  const { root } = sandbox();
  const sd = path.join(root, 'state');
  const kill = createKillSwitch({}, { stateDir: sd });
  kill.freeze({ at: Date.now() });
  const flag = path.join(sd, 'kill-flag.json');
  assert.equal(fs.existsSync(flag), true);
  assert.equal(JSON.parse(fs.readFileSync(flag, 'utf8')).frozen, true);
  kill.unfreeze({ at: Date.now() });
  assert.equal(JSON.parse(fs.readFileSync(flag, 'utf8')).frozen, false);
});

// AT9 沙箱模式强制
test('AT9：sandbox.mode=current-user → 策略 fail-closed', () => {
  const { pg } = sandbox();
  const cfg = resolvePolicyConfig({ autonomous: { whitelist: { roots: [pg], apps: [] }, sandbox: { mode: 'current-user' } } });
  const r = checkAction({ intent: { action: 'write_playground', target: path.join(pg, 'x') }, cfg });
  assert.equal(r.allow, false);
});

test('AT9b：默认（未指定 mode）按 dedicated-account 处理，allow', () => {
  const { pg } = sandbox();
  const cfg = resolvePolicyConfig({ autonomous: { whitelist: { roots: [pg], apps: [] } } });
  const r = checkAction({ intent: { action: 'write_playground', target: path.join(pg, 'x') }, cfg });
  assert.equal(r.allow, true);
});
