#!/usr/bin/env node
// test-gh-doctor.mjs —— 守 decide() 的五种结论分支，不联网。
// 背景：gh-doctor 实跑时只会落进其中一种形态（本机长期是 api-only），
// 剩下四种分支如果没有用例，改口径时坏了也看不出来。
// 其中「api 通但 tcp/tls 全超时仍判 api-only」是 2026-12-25 修过的真实回归点，单列一条。
import assert from 'node:assert/strict';
import { decide, classifySshLog } from './gh-doctor.mjs';

let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✅ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`  ❌ ${name}\n     ${e && e.message ? e.message.split('\n')[0] : e}`);
  }
}

const up = { ok: true, why: 'connected' };
const down = { ok: false, why: 'timeout' };
const sshOk = { ok: true, verdict: 'ok', banner: 'babeld-1a2b3c' };
const sshDead = { ok: false, verdict: 'unreachable', banner: '' };
const keyGood = [{ path: 'k', ok: true, fingerprint: 'SHA256:x' }];

const base = (over = {}) => ({
  keys: keyGood,
  net: { tcpGithub: up, tlsGithub: up, tcpSsh443: up, api: { ok: true, status: 200 }, ...(over.net || {}) },
  gitHttps: { ok: false, timedOut: true },
  ssh: sshDead,
  ...over,
});

console.log('gh-doctor decide() 分支覆盖');

// 1. 两条通道都通
check('both-ok：SSH 与 HTTPS 都通', () => {
  const r = decide(base({ ssh: sshOk, gitHttps: { ok: true } }));
  assert.equal(r.verdict, 'both-ok');
  assert.equal(r.ok, true, 'both-ok 必须让退出码为 0');
});

// 2. 只有 SSH 通
check('ssh-only：HTTPS 不通但有 SSH', () => {
  const r = decide(base({ ssh: sshOk, gitHttps: { ok: false, timedOut: true } }));
  assert.equal(r.verdict, 'ssh-only');
  assert.equal(r.ok, true);
  assert.match(r.advice, /git@github\.com/, 'ssh-only 要给出改用 SSH 的具体写法');
});

// 3. 只有 HTTPS 通
check('https-only：SSH 不通但 HTTPS 通', () => {
  const r = decide(base({ ssh: sshDead, gitHttps: { ok: true } }));
  assert.equal(r.verdict, 'https-only');
  assert.equal(r.ok, true);
  assert.match(r.advice, /别为了 SSH 去改密钥/);
});

// 4. 回归点：api 通、tcp/tls 双双超时 —— 仍须判 api-only，不能掉进 blocked
check('api-only：api 通但 github.com:443 的 TCP/TLS 全超时（回归点）', () => {
  const r = decide(
    base({
      net: { tcpGithub: down, tlsGithub: down, tcpSsh443: up, api: { ok: true, status: 200 } },
      gitHttps: { ok: false, timedOut: true },
      ssh: sshDead,
    }),
  );
  assert.equal(r.verdict, 'api-only', '只要 api 通就必须是 api-only，不能要求 tcp+tls 也通');
  assert.equal(r.ok, false, 'api-only 不能传，退出码应为 1');
});

// 5. 全不通
check('blocked：api 也不通', () => {
  const r = decide(
    base({
      net: { tcpGithub: down, tlsGithub: down, tcpSsh443: down, api: { ok: false, why: 'timeout' } },
      gitHttps: { ok: false, timedOut: true },
      ssh: sshDead,
    }),
  );
  assert.equal(r.verdict, 'blocked');
  assert.equal(r.ok, false);
});

// 6. intercepted 时要打出 babeld-* 判据
check('intercepted：SSH 报「Server accepts key 后仍拒」要附带 banner 判据', () => {
  const r = decide(
    base({ ssh: { ok: false, verdict: 'intercepted', banner: 'f2a366d0' } }),
  );
  assert.equal(r.verdict, 'api-only', 'intercepted 本身不改变通道结论');
  assert.match(r.advice, /babeld-\*/, '必须告诉人正常 banner 长什么样');
  assert.match(r.advice, /f2a366d0/, '必须把实测到的异常 banner 打出来');
});

// 7. 私钥全读不出来时要点明「不是网络问题」
check('钥匙全坏：要提示可能是有口令而不是网络问题', () => {
  const r = decide(
    base({ keys: [{ path: 'k', ok: false, reason: 'passphrase' }] }),
  );
  assert.match(r.advice, /私钥都读不出来/);
});

// 8. 缺项输入不许崩（decide 被单测/别处调用时可能只喂一半）
check('空输入不崩：全缺项按 blocked 处理', () => {
  const r = decide({});
  assert.equal(r.verdict, 'blocked');
  assert.equal(r.ok, false);
});

// 9. tcpSsh443 必须参与判定（审查指出它曾只被打印、探了不用）
check('443 端口通但 SSH 被拒：要点明「端口没封、堵在握手层」', () => {
  const r = decide(base({ ssh: { ok: false, verdict: 'key-not-registered' } }));
  assert.match(r.advice, /端口没被封/, 'tcpSsh443 通时必须给出这条判据');
});

check('443 端口也不通：不许说「端口没被封」', () => {
  const r = decide(base({ net: { tcpSsh443: down }, ssh: sshDead }));
  assert.doesNotMatch(r.advice, /端口没被封/, '连不上就不能下「端口没封」的结论');
});

// 10~11. classifySshLog：banner 正常时不能把普通认证失败说成链路干扰（审查 2026-12-25 收中建议）
const logNormalBannerRejected = [
  'debug1: remote software version babeld-1a2b3c',
  'debug1: Server accepts key: /c/Users/x/.ssh/id_ed25519 ED25519 SHA256:abc',
  'git@github.com: Permission denied (publickey).',
].join('\n');
const logAnomalousBanner = [
  'debug1: remote software version f2a366d0',
  'debug1: Server accepts key: /c/Users/x/.ssh/id_ed25519 ED25519 SHA256:abc',
  'git@github.com: Permission denied (publickey).',
].join('\n');

check('banner 正常（babeld-）+ accepts key 被拒：判 key-not-registered，不是 intercepted', () => {
  const r = classifySshLog(logNormalBannerRejected);
  assert.equal(r.bannerAnomalous, false);
  assert.equal(r.verdict, 'key-not-registered', 'banner 正常时不许把普通认证失败说成链路干扰');
});

check('banner 异常（f2a366d0）+ accepts key 被拒：才判 intercepted', () => {
  const r = classifySshLog(logAnomalousBanner);
  assert.equal(r.bannerAnomalous, true);
  assert.equal(r.verdict, 'intercepted');
});

// 12. --no-ssh 跳过探测时，不许把「没测」写成「不通」（审查 2026-12-25 收低建议）
check('ssh 没测（null）时：文案要说「跳过」，不许说「SSH 现在不通」', () => {
  const r = decide(base({ ssh: null, gitHttps: { ok: true } }));
  assert.equal(r.verdict, 'https-only');
  assert.match(r.advice, /跳过 SSH 探测/);
  assert.doesNotMatch(r.advice, /SSH 现在不通/);
});

console.log(`\n通过 ${pass}｜失败 ${fail}`);
process.exit(fail === 0 ? 0 : 1);
