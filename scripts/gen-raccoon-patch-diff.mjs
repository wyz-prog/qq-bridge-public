#!/usr/bin/env node
// gen-raccoon-patch-diff.mjs — 生成 raccoon 防风补丁相对原始 pack.js 的 git diff，
// 追加到 patches/@ebony-vinyl__dsh-our-free-model@2.8.3.patch，使 pnpm 重装能重建防风（根治"升级覆盖"）。
// 原理：把打过补丁的 pack.js 三处改动反向还原成临时文件，再 git diff --no-index 生成标准 diff。
import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const PACK = 'D:/agent-data/.dsh/profiles/desktop/node_modules/.pnpm_patches/@ebony-vinyl/dsh-our-free-model@2.8.3/vendor/channel-pack/pack.js';
const PATCH = 'D:/agent-data/.dsh/profiles/desktop/patches/@ebony-vinyl__dsh-our-free-model@2.8.3.patch';

// 从 reapply 脚本 import 四个精确锚点不可行（脚本直接执行），这里内联还原规则：
// 还原 = 把 NEW 换回 OLD。逻辑与 reapply-raccoon-guard.mjs 严格对称。
const REVERT = [
  // ④ 错误分支还原：RACCOON_LOCKED 特判段 → 原 quota/httpErrorCode 抛错
  {
    from: /          const errorText = await response\.text\(\)\.catch\(\(\) => ""\);\n          let quota = response\.status === 402;\n          let locked = false;\n          try \{\n            const parsedErr = JSON\.parse\(errorText\);\n            quota \|\|= isQuotaError\(parsedErr\);[\s\S]*?          throw new LlmError11\(\n            `raccoon: \$\{errorDetail2\(errorText\)\}`,\n            quota \? "QUOTA_EXCEEDED" : httpErrorCode2\(response\.status\),\n            \{ status: response\.status \}\n          \);/,
    to: `          const errorText = await response.text().catch(() => "");
          let quota = response.status === 402;
          try {
            quota ||= isQuotaError(JSON.parse(errorText));
          } catch {
          }
          throw new LlmError11(
            \`raccoon: \${errorDetail2(errorText)}\`,
            quota ? "QUOTA_EXCEEDED" : httpErrorCode2(response.status),
            { status: response.status }
          );`
  },
  // ② headers 还原
  {
    from: /      "X-Client-Platform": this\.product\.clientPlatform,\n      \/\/ RACCOON_GUARD_V1[\s\S]*?\n    \}\);\n    const send = async \(\) => \{/,
    to: `      "X-Client-Platform": this.product.clientPlatform
    });
    const send = async () => {`
  },
  // ① helpers 还原（含 isQuotaError 本体）
  {
    from: /\/\/ RACCOON_GUARD_V1 — 小浣熊 200109 防风[\s\S]*?function isQuotaError\(data\) \{\n  const error = typeof data\.error === "object" && data\.error !== null \? data\.error : data;\n  return String\(error\.code \?\? data\.code\) === "402" \|\| \/积分不足\|余额不足\|insufficient\[_\\\\s\]\+\(?:points\|balance\|credits\)\/i\.test\(\n    String\(error\.message \?\? error\.msg \?\? ""\)\n  \);\n\}/,
    to: `function isQuotaError(data) {
  const error = typeof data.error === "object" && data.error !== null ? data.error : data;
  return String(error.code ?? data.code) === "402" || /积分不足|余额不足|insufficient[_\\s]+(?:points|balance|credits)/i.test(
    String(error.message ?? error.msg ?? "")
  );
}`
  }
];

const patched = fs.readFileSync(PACK, 'utf8');
let original = patched;
for (const r of REVERT) {
  if (!r.from.test(original)) {
    console.error('还原锚点未命中，无法生成 diff——请人工核对 pack.js 与 reapply 脚本是否一致');
    process.exit(2);
  }
  original = original.replace(r.from, r.to);
}
if (original.includes('RACCOON_GUARD_V1') || original.includes('RACCOON_LOCKED') || original.includes('X-Raccoon-Session-Id')) {
  console.error('还原后仍有补丁标记，diff 会不准——退出');
  process.exit(3);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'raccoon-diff-'));
const origFile = path.join(tmp, 'pack.orig.js');
const newFile = path.join(tmp, 'pack.new.js');
fs.writeFileSync(origFile, original, 'utf8');
fs.writeFileSync(newFile, patched, 'utf8');

// git diff --no-index，产出 a/pack.js b/pack.js 形式（patch 文件内路径约定）
// 第一次尝试的参数顺序不对（--no-index 只吃两个文件），已废弃、直接写对的那次
const r2 = spawnSync(GIT_BIN, ['diff', '--no-index', '--src-prefix=a/', '--dst-prefix=b/', origFile, newFile], { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, windowsHide: true });
let diff = r2.stdout || '';
// git 输出的文件名是临时路径，改成 patch 内相对路径
const origRel = origFile.replace(/\\/g, '/');
const newRel = newFile.replace(/\\/g, '/');
diff = diff.split(origRel).join('vendor/channel-pack/pack.js').split(newRel).join('vendor/channel-pack/pack.js');
if (!diff.includes('diff --git')) {
  console.error('git diff 未产出内容：' + (r2.stderr || '').slice(0, 300));
  process.exit(4);
}

// 追加到 patch 文件（幂等：若已含 RACCOON_GUARD_V1 则跳过）
const patchSrc = fs.readFileSync(PATCH, 'utf8');
if (patchSrc.includes('RACCOON_GUARD_V1')) {
  console.log('patch 文件已含防风 diff，无需追加（幂等）');
  process.exit(0);
}
fs.appendFileSync(PATCH, '\n' + diff);
console.log('已追加 pack.js 防风 diff 到 patch 文件（' + Buffer.byteLength(diff) + ' bytes）');
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
