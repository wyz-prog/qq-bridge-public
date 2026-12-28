// test-check-spawn-usage — 出站 push 脚本判据兜底。
//
// 2026-12-26 审查 d1047ff：outboundHits 原正则只认 push 后跟逗号，数组末项
// `['-C', repo, 'push']` 或行尾写法不命中，会漏掉缺 dry-run/--help 出口的强推脚本。
// 这里锁两类形态：push 收尾/开头/中间都命中；点调用 arr.push( 与无 git 字样不命中。
// outboundHits 支持注入目录，夹具写临时目录，跑完清掉，不碰主仓。

import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isPushCommand, outboundHits } from './check-spawn-usage.mjs';

test('isPushCommand：push 收尾/开头/中间命中，点调用与无 git 不命中', () => {
  assert.ok(isPushCommand('spawnSync("git", ["-C", r, "push"]);'));
  assert.ok(isPushCommand('spawnSync("git", ["push", "-f", x]);'));
  assert.ok(isPushCommand('spawnSync("git", ["-C", t, "push", "origin"]);'));
  // push 作数组末项且换行收尾，正则 $ 行尾分支也命中
  assert.ok(isPushCommand('spawnSync("git", [\n  "-C", r,\n  "push"\n]);'));
  assert.ok(!isPushCommand('hits.push({ x: 1 });'));
  assert.ok(!isPushCommand('arr.push("x");'));
  assert.ok(!isPushCommand('spawnSync(x, ["push"]);'));
});

test('outboundHits：缺 dry-run/help 的 push 脚本被抓，出口齐全的放行', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'spawn-usage-'));
  try {
    fs.writeFileSync(path.join(tmp, 'bad-push.mjs'), 'spawnSync("git", ["-C", t, "push"]);\n');
    fs.writeFileSync(path.join(tmp, 'good-push.mjs'), 'spawnSync("git", ["push", "--dry-run"]);\nconst HELP = "--help";\n');
    fs.writeFileSync(path.join(tmp, 'plain.mjs'), 'spawnSync("ls", ["-l"]);\n');
    const hits = outboundHits(tmp);
    const names = hits.map((h) => path.basename(h.file));
    assert.ok(names.includes('bad-push.mjs'), `收尾写法没被抓: ${JSON.stringify(hits)}`);
    assert.ok(!names.includes('good-push.mjs'), `出口齐全误报: ${JSON.stringify(hits)}`);
    assert.ok(!names.includes('plain.mjs'), `无 git push 误报: ${JSON.stringify(hits)}`);
    const badHit = hits.find((h) => h.file.endsWith('bad-push.mjs'));
    assert.equal(badHit.dry, false);
    assert.equal(badHit.help, false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
