// 边界判据（社区实践版）：deny 优先于 allow；mandatory deny 不可 opt-out。
// 来源一致结论：safedep/pmg sandbox.md「deny rules win over allow rules」、
// Claude Code 权限「deny → ask → allow，deny 始终优先」、三级判定模型「政策压过便利」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { checkAction, resolvePolicyConfig } from '../src/autonomous/autonomous-policy-lib.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bd-'));
  fs.mkdirSync(path.join(root, 'playground'), { recursive: true });
  const cfg = {
    autonomous: {
      sandbox: { mode: 'dedicated-account', account: 'DSH-Away', workdirDenied: root },
      whitelist: { roots: [path.join(root, 'playground')], apps: [] },
      egress: { send_message: false, upload: false, delete_file: false }
    }
  };
  return { root, cfg };
}

const pc = (cfg) => resolvePolicyConfig(cfg);
const write = (cfg, target) => checkAction({ intent: { action: 'write_playground', target }, cfg: pc(cfg) });

// B①：.git/hooks 即使在 allow root 内也必须拒（社区：不可 opt-out 的 mandatory deny）
test('B① .git/hooks 强制拒，deny 优先于 allow', () => {
  const { root, cfg } = fixture();
  const r = write(cfg, path.join(root, 'playground', '.git', 'hooks', 'evil.js'));
  assert.equal(r.allow, false, '必须拒绝');
  assert.match(r.reason, /强制拒绝|mandatory/i, '理由须标明强制拒绝');
});

// B②：凭证/配置文件 mandatory deny（.env / .ssh / config.json）
test('B② 凭证与配置文件强制拒', () => {
  const { root, cfg } = fixture();
  for (const rel of ['.env', '.env.local', '.ssh', 'config.json', '.aws']) {
    const r = write(cfg, path.join(root, 'playground', rel));
    assert.equal(r.allow, false, `${rel} 必须拒绝`);
  }
});

// B③：项目根本身不得作为可写 root；生产无 projectRoot 键时须自动推导
test('B③ allow root=项目根被过滤（自动推导，无需显式 projectRoot）', () => {
  const { root, cfg } = fixture();
  cfg.autonomous.whitelist.roots = [root];
  const resolved = pc(cfg);
  assert.ok(!resolved.roots.includes(root), '项目根不得作为可写 root');
});

// B④：正常 playground 写入必须仍放行（不回归）
test('B④ 正常 playground 写入放行', () => {
  const { root, cfg } = fixture();
  const r = write(cfg, path.join(root, 'playground', 'note-x.md'));
  assert.equal(r.allow, true, '正常写入必须放行');
});

// B⑤：符号链接逃逸被拒（现有 realpath 归一，回归保护）
test('B⑤ 符号链接逃逸被拒', () => {
  const { root, cfg } = fixture();
  const outside = path.join(root, 'secret.txt');
  fs.writeFileSync(outside, 'secret');
  const link = path.join(root, 'playground', 'escape.txt');
  try { fs.symlinkSync(outside, link, 'file'); } catch { return; }
  const r = write(cfg, link);
  assert.equal(r.allow, false, '符号链接逃逸必须拒绝');
});

// B⑥：未知动作 fail-closed（回归保护）
test('B⑥ 未知动作 fail-closed', () => {
  const { root, cfg } = fixture();
  const r = checkAction({ intent: { action: 'unknown_action', target: path.join(root, 'playground', 'x.md') }, cfg: pc(cfg) });
  assert.equal(r.allow, false);
});
