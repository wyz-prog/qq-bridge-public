// state-acl.mjs 纯函数直测（白盒拆分后覆盖回落的补账，不碰生产 state/，只读探活）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { hasInheritedPermissionAce, hasPermissiveTrustee, isHardened, manualDirCommand, hardenDir, hardenFile, icacls, hardenDirInBackground } from '../src/state-acl.mjs';

let n = 0;
const ok = (m) => { n += 1; console.log(`  ✓ ${m}`); };

ok('继承 ACE：普通行带 (I) 判有');
assert.equal(hasInheritedPermissionAce('BUILTIN\\Users:(I)(RX)'), true);
ok('继承 ACE：Mandatory Label 行带 (I) 不算（DSH 沙箱误判根因）');
assert.equal(hasInheritedPermissionAce('Mandatory Label\\Low Mandatory Level:(I)(OI)(CI)(NW)'), false);
assert.equal(hasInheritedPermissionAce('NT AUTHORITY\\SYSTEM:(OI)(CI)(F)\nMandatory Label\\Low Mandatory Level:(I)(OI)(CI)(NW)'), false);
assert.equal(hasInheritedPermissionAce(null), false);
ok('宽松主体：Authenticated Users / BUILTIN\\Users / Everyone 都能认出');
assert.equal(hasPermissiveTrustee('NT AUTHORITY\\Authenticated Users:(RX)'), true);
assert.equal(hasPermissiveTrustee('BUILTIN\\Users:(RX)'), true);
assert.equal(hasPermissiveTrustee('Everyone:(F)'), true);
assert.equal(hasPermissiveTrustee('DESKTOP\\me:(F)\nNT AUTHORITY\\SYSTEM:(F)'), false);
assert.equal(hasPermissiveTrustee(undefined), false);
ok('手动命令是安全四步版（不带 "/T" 混 (OI)(CI)）');
const cmd = manualDirCommand('tmp/state');
if (process.platform === 'win32') {
  assert.ok(cmd.includes('icacls "tmp/state" /inheritance:r /C /Q'));
  assert.ok(cmd.includes('(OI)(CI)F'));
  assert.ok(cmd.split('\n').length >= 4);
} else {
  // 非 Windows 没有 icacls，实现走 chmod 分支（state-acl.mjs 的 manualDirCommand 平台分支）：
  // 这里断言 POSIX 那条——既确认平台分支走对了，也确认没把 icacls 参数混进来。
  assert.equal(cmd, 'chmod -R go-rwx "tmp/state"');
}
ok('isHardened：临时目录返回布尔，不存在的路径为 false');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-state-acl-'));
const verdict = isHardened(tmp);
assert.equal(typeof verdict, 'boolean');
assert.equal(isHardened(path.join(tmp, 'no-such-dir-xyz')), false);
ok('icacls 封装：对临时目录只读列举，返回 spawnSync 结果对象（不改 ACL）');
const probe = icacls([tmp]);
assert.ok(typeof probe === 'object' && probe !== null);
assert.ok('stdout' in probe || 'error' in probe);
ok('hardenDir / hardenFile：只对自己建的临时目录/文件执行（走真实 icacls，不碰 state/）');
const hd = hardenDir(tmp);
assert.equal(typeof hd.ok, 'boolean');
const tf = path.join(tmp, 'probe.txt');
fs.writeFileSync(tf, 'x', 'utf8');
const hf = hardenFile(tf);
assert.equal(typeof hf.ok, 'boolean');
assert.equal(typeof hardenDir(path.join(tmp, 'missing-subdir')).ok, 'boolean');
fs.rmSync(tmp, { recursive: true, force: true });

// #164 后台版收紧：异步回调、只调一次、不阻塞启动（对自建临时目录真跑 icacls，不碰 state/）。
await (async () => {
  // 注入桩：假子进程（EventEmitter），close(0) 由 microtask 自动回；全桩不真起 icacls。
  const fakeChild = () => {
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    c.stderr = new EventEmitter();
    c.kill = () => c.emit('close', null, 'SIGTERM');
    return c;
  };
  const fakeOkSpawn = () => {
    const c = fakeChild();
    queueMicrotask(() => c.emit('close', 0));
    return c;
  };

  const bg = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-state-acl-bg-'));
  let calls = 0;
  const res = await new Promise((resolve) => hardenDirInBackground(bg, (r) => { calls += 1; resolve(r); }));
  assert.equal(calls, 1, '后台收紧回调只调一次（finished 守卫）');
  assert.equal(typeof res.ok, 'boolean');
  assert.equal(typeof res.detail, 'string');
  assert.ok(res.detail.length > 0, '结果 detail 非空');

  // 目录不存在场景：桩化 spawn 子进程非零退出，不真起 icacls——本机对不存在路径跑
  // `icacls <dir> /remove:g ... /T` 会挂起不退出（实测 10s+ 无输出、exitCode=null），真实 spawn 会把测试钉死在这一步。
  const missing = path.join(os.tmpdir(), 'qq-acl-missing-dummy');
  const noDirChild = fakeChild();
  const noDir = await new Promise((resolve) => {
    hardenDirInBackground(missing, resolve, { spawn: () => noDirChild });
    queueMicrotask(() => noDirChild.emit('close', 1, null));
  });
  assert.equal(noDir.ok, false, '子进程非零退出判失败而不是成功');
  assert.ok(noDir.detail.length > 0, '失败 detail 非空');
  ok('hardenDirInBackground：目标不存在时按退出码/异常判失败');

  fs.rmSync(bg, { recursive: true, force: true });
  ok('hardenDirInBackground：后台收紧临时目录，回调一次返回结果');

  // 省略 onDone：走签名默认空回调，不得抛错或挂起（覆盖默认参数函数）。全桩不真硬化，避免目录被收紧后测试进程清理 EPERM。
  const bg2 = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-state-acl-bg2-'));
  let bg2Resolve;
  const bg2Done = new Promise((r) => { bg2Resolve = r; });
  hardenDirInBackground(bg2, undefined, {
    spawn: fakeOkSpawn,
    readdir: () => { bg2Resolve(); return Promise.resolve(); },
  });
  await bg2Done; // readdir 桩被调即四步链走到结束自检，精确同步完成点，不固定等待
  fs.rmSync(bg2, { recursive: true, force: true });
  ok('hardenDirInBackground：省略 onDone 默认空回调不抛错');

  if (process.platform === 'win32') {
    const savedUser = process.env.USERNAME;
    const bg3 = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-state-acl-bg3-'));
    try {
      delete process.env.USERNAME;
      const noUser = await new Promise((resolve) => hardenDirInBackground(bg3, resolve));
      assert.equal(noUser.ok, false, '取不到用户名时回调失败而不是挂起');
      assert.ok(/用户名/.test(noUser.detail));
    } finally {
      if (savedUser === undefined) delete process.env.USERNAME;
      else process.env.USERNAME = savedUser;
      fs.rmSync(bg3, { recursive: true, force: true });
    }
    ok('hardenDirInBackground：USERNAME 为空回调失败并说明原因');
  }

  // #166 注入桩覆盖后台失败分支：全桩不真起 icacls（deps 第三参，生产不传行为不变）。
  if (process.platform === 'win32') {
    // spawn 子进程 error 事件（ENOENT 等）：回调失败并带上错误消息。
    const errChild = fakeChild();
    const rErr = await new Promise((res) => {
      hardenDirInBackground('dummy-acl-dir', res, { spawn: () => errChild });
      queueMicrotask(() => errChild.emit('error', new Error('fake spawn ENOENT')));
    });
    assert.equal(rErr.ok, false, '子进程 error 事件判失败');
    assert.ok(/fake spawn ENOENT/.test(rErr.detail));
    ok('后台收紧：spawn 子进程 error 事件回调失败');

    // 结束自检 readdir 被拒绝：回调失败并说明目录不可读。
    const rRej = await new Promise((res) => hardenDirInBackground('dummy-acl-dir', res, {
      spawn: fakeOkSpawn,
      readdir: () => Promise.reject(new Error('no-read-perm')),
    }));
    assert.equal(rRej.ok, false, 'readdir 拒绝判失败');
    assert.ok(/不可读|no-read-perm/.test(rRej.detail));
    ok('后台收紧：结束自检 readdir 拒绝时回调失败');

    // 10 分钟超时：定时器立即触发、kill 子进程，close 回调按超时标记报失败。
    const tChild = fakeChild();
    const rTo = await new Promise((res) => hardenDirInBackground('dummy-acl-dir', res, {
      spawn: () => tChild,
      setTimeout: (cb) => { queueMicrotask(cb); return 0; },
      clearTimeout: () => {},
    }));
    assert.equal(rTo.ok, false, '超时判失败');
    assert.ok(/超时/.test(rTo.detail));
    ok('后台收紧：超时回调中止并报失败');
  }
})();

console.log(`\n${n} 条全绿`);