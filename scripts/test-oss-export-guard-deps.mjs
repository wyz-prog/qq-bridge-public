// test-oss-export-guard-deps — 锁住发布闸随导出物一起走，⑤ 隐私扫描层不断链。
//
// 为什么要有这条：2026-12-26 审查 8617730 指出，导出物只带了 publish-guard.mjs，
// 没带它在同目录找的 privacy-scan.mjs；publish-guard 第⑤步因此恒为 skipped，
// 私料在唯一真正执行 npm publish 的目录里没人再查一层。privacy-scan 本地依赖
// ./lib/git-bin.mjs、./lib/machine-rules.mjs，也必须按相对结构带出去。
//
// 用 --out=临时目录跑一次完整导出，断言这四份都在；不写主仓、跑完清临时目录。

import { test } from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.dirname(import.meta.dirname);
const SCRIPT = path.join(ROOT, 'scripts', 'oss-export.mjs');

test('导出物带上 publish-guard 与 privacy-scan（含 lib 依赖），⑤ 层不断链', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oss-export-deps-'));
  try {
    const r = spawnSync(process.execPath, [SCRIPT, `--out=${tmp}`], {
      cwd: ROOT,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, OSS_OUT: tmp },
    });
    assert.equal(r.status, 0, (r.stderr || r.stdout || '').slice(-300));
    for (const rel of [
      'scripts/publish-guard.mjs',
      'scripts/privacy-scan.mjs',
      'scripts/lib/git-bin.mjs',
      'scripts/lib/machine-rules.mjs',
    ]) {
      assert.ok(fs.existsSync(path.join(tmp, rel)), `导出物缺 ${rel}`);
    }
    // 不只拷文件：以导出物为 cwd 真跑一次 publish-guard，确认 ⑤ 层能调到 privacy-scan、
    // lib 依赖路径解析正常，不会报 Cannot find module。
    const pg = spawnSync(process.execPath, [path.join(tmp, 'scripts', 'publish-guard.mjs')], {
      cwd: tmp,
      encoding: 'utf8',
      windowsHide: true,
      // 2026-12-26 按审查建议：导出的脚本万一卡住，没有 timeout 会把这个测试一起吊死。
      timeout: 60000,
    });
    const pgText = `${pg.stdout || ''}${pg.stderr || ''}`;
    // 超时/被信号打断时 pg.status 是 null，只报「未全绿」看不出被打断还是自己退非 0，
    // 所以把 error / signal 一并写进断言消息。
    const pgWhy = pg.error ? `error=${pg.error.code || pg.error.message}` : pg.signal ? `signal=${pg.signal}` : `exit=${pg.status}`;
    assert.ok(!/Cannot find module|找不到模块/.test(pgText), `lib 依赖解析失败（${pgWhy}）：${pgText.slice(-200)}`);
    assert.equal(pg.status, 0, `publish-guard 未全绿（${pgWhy}）：${pgText.slice(-300)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
