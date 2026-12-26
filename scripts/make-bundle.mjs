#!/usr/bin/env node
/**
 * make-bundle.mjs — 提交后自动打包交付 bundle。
 *
 * 设计目标：每次 git commit 后，把 qq-bridge 仓库打包成两个 bundle 落到
 * D:/qq-bridge-deliver/（与仓库同级），方便离线迁移/回滚：
 *   - qq-bridge-full.bundle : `git bundle create --all`，全量快照（当前 HEAD 的所有引用）
 *   - qq-bridge-incr.bundle : 自「上次全量 HEAD」以来的增量（<last>..HEAD）
 *
 * 增量基准记录在 <deliver>/.last-full-head。若某次提交不是 fast-forward
 * （rebase/改写了历史），增量 range 会失败，此时增量退化为全量，保证 bundle 永远可用。
 *
 * 装为 git hook：把本脚本接进 .git/hooks/post-commit 即可（见仓库内该文件）。
 * 失败时只记日志、不改写已有 bundle、不阻断提交。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DELIVER = path.resolve(ROOT, '..', 'qq-bridge-deliver');
const FULL = path.join(DELIVER, 'qq-bridge-full.bundle');
const INCR = path.join(DELIVER, 'qq-bridge-incr.bundle');
const LAST = path.join(DELIVER, '.last-full-head');

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
}
function log(...a) { console.log('[make-bundle]', ...a); }

try {
  fs.mkdirSync(DELIVER, { recursive: true });
  const HEAD = git(['rev-parse', 'HEAD']).trim();
  log('HEAD =', HEAD);

  // ① 全量 bundle（始终重建，保证可独立恢复）
  git(['bundle', 'create', FULL, '--all']);
  log('full bundle →', path.relative(ROOT, FULL));

  // ② 增量 bundle（自上次全量 HEAD 以来）
  const last = fs.existsSync(LAST) ? fs.readFileSync(LAST, 'utf8').trim() : '';
  if (last && last !== HEAD) {
    try {
      git(['bundle', 'create', INCR, `${last}..${HEAD}`]);
      log('incr bundle →', path.relative(ROOT, INCR), `(base ${last.slice(0, 8)})`);
    } catch {
      // 非 fast-forward / base 不可达：增量退化为全量，绝不产出坏 bundle
      try {
        git(['bundle', 'create', INCR, '--all']);
        log('incr 退化为全量（base 不可达，可能为 rebase）');
      } catch (e2) {
        log('incr bundle 生成失败，保留上一版：', String(e2?.message ?? e2).split('\n')[0]);
      }
    }
  } else if (!last) {
    try {
      git(['bundle', 'create', INCR, '--all']);
      log('incr 首跑退化为全量（无基准）');
    } catch (e) {
      log('incr bundle 首跑失败：', String(e?.message ?? e).split('\n')[0]);
    }
  } else {
    log('HEAD 与基准一致，跳过增量');
  }

  fs.writeFileSync(LAST, HEAD);
  log('done');
} catch (e) {
  log('打包异常（不影响提交）：', String(e?.message ?? e).split('\n')[0]);
  process.exit(0); // 绝不阻断 git commit
}
