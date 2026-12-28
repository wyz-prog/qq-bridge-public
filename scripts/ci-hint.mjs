#!/usr/bin/env node
// 提交前把「上一轮远端 CI 是什么结局」贴到人眼前（不阻断）。
//
// 为什么要有：CI 出口自动化之后，推送与监视都不需要人记了，但结局只落在 state/ 里，
// 没人主动看就等于没有。2026-12-19 之前 CI 连红 12 轮没人发现，根子是「本机 verify 绿」
// 被当成「已经验证过了」；这条提示就贴在那句话旁边：绿了给一行，红了一直念到修好。
//
// 退出码永远 0：这是提示，不是闸。红着也可能是在修，不能挡提交。

import fs from 'node:fs';
import { gitBin } from './lib/git-bin.mjs';
const GIT_BIN = gitBin();
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LAST = path.join(ROOT, 'state', 'ci-last.json');
const FAIL = path.join(ROOT, 'state', 'ci-fail.md');
const SYNC = path.join(ROOT, 'state', 'ci-sync.json');
const SYNC_FAIL = path.join(ROOT, 'state', 'ci-sync-fail.json');
const STALE_MS = 24 * 3600_000;

const read = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const rec = read(LAST);

// 兜底：上一次提交的推送可能整轮失败（网络断了、锁没等到），那笔就静静躺在本地。
// 每次提交前的这一下顺手对一次账：本地 HEAD 还没被镜像记过 → 后拉起一次推送，不挡提交。
// 为什么不做计划任务：定时器要么常驻、要么要动系统级设置；而「有人提交」本身就是最可靠的心跳。
(() => {
  const git = (args) => spawnSync(GIT_BIN, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  const head = (git(['rev-parse', 'HEAD']).stdout || '').trim();
  if (!head) return;
  const synced = String((read(SYNC) || {}).sha || '');
  const failed = read(SYNC_FAIL);
  if (synced === head && !failed) return;
  if (failed) console.log(`[ci] 上一笔 ${String(failed.sha || '').slice(0, 7)} 没推上去：${String(failed.reason || '').slice(0, 120)}`);
  if (synced === head) return;
  const gitEnv = { ...process.env };
  for (const c of ['D:/Tools/Git2/cmd', 'C:/Program Files/Git/cmd']) {
    if (fs.existsSync(c) && !String(gitEnv.PATH || '').includes(c)) gitEnv.PATH = `${gitEnv.PATH};${c}`;
  }
  console.log(`[ci] 本地 ${head.slice(0, 7)} 还没进镜像（账上 ${synced.slice(0, 7) || '空'}），后台补推一次`);
  try {
    spawn(process.execPath, [path.join(ROOT, 'scripts', 'ci-sync.mjs'), '--auto'], {
      cwd: ROOT, detached: true, stdio: 'ignore', env: gitEnv,
      // 2026-12-21：post-commit 钩子没有 console，这里不带 windowsHide 会新建一个黑窗口。
      // 现场链：ci-hint → ci-sync --auto → mirror-push，末端那个窗口抢到前台。
      windowsHide: true,
    }).unref();
  } catch { /* 补推起不来不该挡提交 */ }
})();

if (!rec) {
  console.log('[ci] 还没有远端 CI 记录（提交后 post-commit 会自动推并盯结局）');
} else {
  const age = Date.now() - Date.parse(rec.at || 0);
  const when = Number.isFinite(age) ? `${Math.round(age / 60000)} 分钟前` : '时间未知';
  if (rec.conclusion === 'success') {
    console.log(`[ci] ✓ 上轮远端 CI 绿（${String(rec.sha || '').slice(0, 7)}，${when}）`);
  } else {
    console.log('');
    console.log('  ┌────────────────────────────────────────────────────────────┐');
    console.log(`  │ 上轮远端 CI 是 ${String(rec.conclusion || 'unknown').padEnd(10)}（${String(rec.sha || '').slice(0, 7)}，${when}）`.slice(0, 62) + '│');
    console.log('  │ 本机 verify 绿 ≠ 干净检出也会绿：跨平台、运行态缺失那类判据');
    console.log('  │ 只有 GitHub Actions 上才暴露。先看失败摘要再决定要不要继续堆提交。');
    console.log('  └────────────────────────────────────────────────────────────┘');
    if (fs.existsSync(FAIL)) {
      const lines = fs.readFileSync(FAIL, 'utf8').split(/\r?\n/).filter(Boolean).slice(1, 4);
      for (const l of lines) console.log(`    ${l.slice(0, 110)}`);
    }
    if (rec.url) console.log(`    详情：${rec.url}`);
  }
  if (age > STALE_MS) console.log('[ci] 这条记录超过 24 小时了，参考意义有限');
}

process.exit(0);