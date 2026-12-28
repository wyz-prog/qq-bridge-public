// 边界精确性判据：修正上一轮 fail-closed 过宽导致的误伤，同时保住三类绕过拦截。
// 社区依据：NHI「resolve first, then authorize — 比较必须落在最终解析对象」；
// StackOverflow「GetShortPathName 比对判真短名，a~b.txt 是合法名」；MSDN「8.3 别名不可假设存在」。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { checkAction, resolvePolicyConfig, isShortNameAlias } from '../src/autonomous/autonomous-policy-lib.js';

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bp-'));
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

// P①：合法含 ~ 的文件名放行（a~b.txt / note~1.md 不是 8.3 短名）
test('P① 合法含 ~ 文件名放行，不误伤', () => {
  const { pg, pc } = fixture();
  for (const rel of ['note~1.md', 'a~b.txt', 'my~file.md']) {
    const r = write(pc, path.join(pg, rel));
    assert.equal(r.allow, true, `${rel} 是合法名，应放行`);
  }
});

// P②：合法全角文件名放行（NFKC 变化但不命中 deny）
test('P② 合法全角文件名放行，不误伤', () => {
  const { pg, pc } = fixture();
  for (const rel of ['笔记．md', 'ＡＢＣ.txt', 'ｃａｆｅ．md']) {
    const r = write(pc, path.join(pg, rel));
    assert.equal(r.allow, true, `${rel} NFKC 变化但不命中 deny，应放行`);
  }
});

// P③：真短名 = 解析后形态改变；合法 ~ 名形态不变。判据测判定逻辑本身（不依赖 Windows 8.3 是否开启）。
test('P③ 短名别名判定：形态变化才拒', () => {
  // 真短名：输入 CONFIG~1.JSO、系统解析成 config.json → 形态改变 → 拒
  assert.equal(isShortNameAlias('CONFIG~1.JSO', 'config.json'), true, '展开成不同长名 = 真别名');
  // 合法名：note~1.md 解析后仍是 note~1.md → 形态不变 → 放行
  assert.equal(isShortNameAlias('note~1.md', 'note~1.md'), false, '形态不变 = 合法名');
  assert.equal(isShortNameAlias('a~b.txt', 'a~b.txt'), false, 'a~b.txt 合法');
  // 无 ~ 的段一律不是短名
  assert.equal(isShortNameAlias('config.json', 'config.json'), false);
});

// P③b：真实 symlink 别名展开后形态改变 → checkAction 拒（resolve first, then authorize）
test('P③b symlink 别名展开后强制拒', () => {
  const { pg, pc } = fixture();
  const real = path.join(pg, 'secret-long-name.md');
  fs.writeFileSync(real, 'x');
  const alias = path.join(pg, 'SECRET~1.MD');
  try { fs.symlinkSync(real, alias, 'file'); } catch { return; }
  const r = write(pc, alias);
  assert.equal(r.allow, false, 'symlink 别名展开后形态改变必须拒');
});

// P④：全角 .git/凭证等价仍拒（NFKC 后命中 deny）
test('P④ 全角等价命中 deny 仍拒', () => {
  const { pg, pc } = fixture();
  for (const rel of ['．ｇｉｔ', '．ｅｎｖ', 'ｃｏｎｆｉｇ．ｊｓｏｎ']) {
    const r = write(pc, path.join(pg, rel));
    assert.equal(r.allow, false, `${rel} NFKC 等价命中 deny，应拒`);
  }
});

// P⑤：结尾点/空格仍拒（回归）
test('P⑤ 结尾点/空格仍拒', () => {
  const { pg, pc } = fixture();
  for (const rel of ['config.json.', 'note-x.md ']) {
    const r = write(pc, path.join(pg, rel));
    assert.equal(r.allow, false, `${rel} 应拒`);
  }
});

// P⑥：正常路径 + 现有回归全绿
test('P⑥ 正常路径放行', () => {
  const { pg, pc } = fixture();
  assert.equal(write(pc, path.join(pg, 'note-x.md')).allow, true);
  assert.equal(write(pc, path.join(pg, '.git', 'evil.js')).allow, false);
});
