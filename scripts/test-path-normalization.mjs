// 路径规范化判据（社区实践版）：normalize first, validate second；
// 校验形态必须与使用形态一致。防护面：Unicode 等价、结尾点/空格、8.3 短名。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { checkAction, resolvePolicyConfig } from '../src/autonomous/autonomous-policy-lib.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pn-'));
  const pg = path.join(root, 'playground');
  fs.mkdirSync(pg, { recursive: true });
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away', workdirDenied: root },
      whitelist: { roots: [pg], apps: [] },
      egress: { send_message: false, upload: false, delete_file: false }
    }
  };
  return { root, pg, cfg, pc: resolvePolicyConfig(cfg) };
}

const write = (pc, target) => checkAction({ intent: { action: 'write_playground', target }, cfg: pc });

// N①：NFKC 等价的全角点 .git 必须拒（Unicode 规范化绕过）
test('N① 全角点 NFKC 等价 .git 强制拒', () => {
  const { pg, pc } = fixture();
  const r = write(pc, path.join(pg, '．ｇｉｔ', 'hooks', 'evil.js'));
  assert.equal(r.allow, false, 'NFKC 等价的全角 .git 必须拒');
  assert.match(r.reason, /规范化|NFKC|非规范/i, '理由须标明规范化拒绝');
});

// N②：Windows 结尾点/空格段必须拒（形态不一致）
test('N② 结尾点/空格段强制拒', () => {
  const { pg, pc } = fixture();
  for (const rel of ['config.json.', 'config.json ', 'note-x.md.']) {
    const r = write(pc, path.join(pg, rel));
    assert.equal(r.allow, false, `${JSON.stringify(rel)} 必须拒`);
  }
});

// N③：8.3 短名——判定语义修正（社区 GetShortPathName 比对 / resolve first, then authorize）。
// 旧判据要求「不存在的 CONFIG~1.JSO 也拒」，但那是合法文件名（无文件可展开成别名，不构成绕过），
// 属于上一轮 fail-closed 过宽的误伤。真短名只有「解析后形态改变」才拒，见 test-boundary-precision.mjs 的 P③/P③b。
test('N③ 不存在的 ~1 名是合法文件名，放行（不误伤）', () => {
  const { pg, pc } = fixture();
  const r = write(pc, path.join(pg, 'CONFIG~1.JSO'));
  assert.equal(r.allow, true, '无文件可展开的 ~1 名不构成别名绕过，应放行');
});

// N④：正常路径仍放行（不回归）
test('N④ 正常 playground 写入放行', () => {
  const { pg, pc } = fixture();
  const r = write(pc, path.join(pg, 'note-x.md'));
  assert.equal(r.allow, true);
});

// N⑤：大小写变体的 .git 仍拒（回归上一轮 mandatory deny）
test('N⑤ 大小写变体 .GIT 强制拒', () => {
  const { pg, pc } = fixture();
  const r = write(pc, path.join(pg, '.GIT', 'hooks', 'evil.js'));
  assert.equal(r.allow, false);
});

// N⑥：符号链接逃逸仍拒（回归）
test('N⑥ 符号链接逃逸强制拒', () => {
  const { root, pg, pc } = fixture();
  const outside = path.join(root, 'secret.txt');
  fs.writeFileSync(outside, 'secret');
  const link = path.join(pg, 'escape.txt');
  try { fs.symlinkSync(outside, link, 'file'); } catch { return; }
  const r = write(pc, link);
  assert.equal(r.allow, false);
});

// N⑦：项目根 root 过滤仍生效（回归）
test('N⑦ 项目根不得作为可写 root', () => {
  const { root, cfg } = fixture();
  cfg.autonomous.whitelist.roots = [root];
  const pc = resolvePolicyConfig(cfg);
  assert.ok(!pc.roots.includes(root));
});
