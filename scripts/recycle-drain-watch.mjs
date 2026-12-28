#!/usr/bin/env node
// recycle-drain-watch.mjs — 回收站排水的「盯梢」：确认排水任务还在动，不动就踢它一脚。
//
// 为什么需要它（2026-12-22）：这套东西刚刚踩过两次"看着在跑其实停了"——
// 计划任务 Disabled 十天没人知道、清理脚本每轮 exit 2 也没人知道。排水任务本身每 30 分钟
// 触发一次，但它一旦静默失败，堆积就会重新涨回去而没人发现。所以每 30 分钟读一次
// 进度文件与两盘 $I 条数：还在降就只写台账；remaining>0 且进度文件 90 分钟没更新，
// 就重新拉起任务并记一条 error。
//
// 用法：node scripts/recycle-drain-watch.mjs        # 看一眼并可能踢一脚
//       node scripts/recycle-drain-watch.mjs --json # 只输出判据，不动手
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w):/, '$1:')));
const PROGRESS = path.join(ROOT, 'state', 'rb-drain-progress.json');
const OUT = path.join(ROOT, 'state', 'rb-drain-watch.json');
const LOG = path.join(ROOT, 'state', 'rb-drain-watch.log');
const TASK = 'QQBridge-Janitor-RecycleDrain';
const STALE_MS = 90 * 60_000;
// schtasks 走绝对路径（2026-12-22，check-all「裸系统命令」点名这里）：
// 裸名靠 PATH，宿主进程环境里 PATH 被裁过就 ENOENT，结果是"已重新拉起"变成"拉起失败"，
// 而且没人看这个 watch 的 stderr——失败会静默成"回收站没进度"。
const SYS32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');

// 2026-12-22 修（守护台账抓到 recycle-drain-watch status=timeout 128s）：
// 原来这里把两盘 $I 全数一遍——D 盘回收站光一个目录就 600 多万条目，数一轮几分钟，
// 守护 120s 一到就把进程掐了，于是判据永远算不出来、台账也不写 → 盯梢自己静默失效。
// 现在改成「探测到第一条 $I 就停」（opendir 增量读，不做全量 readdir），
// 只数到 cap 就记「≥cap」，够判「有没有东西」和「大概还剩多少」。
const COUNT_CAP = 5000;
function probeDrive(sidDir) {
  let dh;
  try { dh = fs.opendirSync(sidDir); } catch { return { n: 0, capped: false }; }
  let n = 0;
  try {
    let e;
    while ((e = dh.readSync()) !== null) {
      if (!e.name.startsWith('$I')) continue;
      n += 1;
      if (n >= COUNT_CAP) return { n, capped: true };
    }
  } catch { /* 读到一半没权限：按已数到的算 */ } finally {
    try { dh.closeSync(); } catch { /* ignore */ }
  }
  return { n, capped: false };
}
function probeIndexes() {
  const out = {};
  for (const d of 'CDEFGH') {
    const rb = `${d}:\\$Recycle.Bin`;
    try {
      if (!fs.existsSync(rb)) continue;
      let n = 0;
      let capped = false;
      for (const e of fs.readdirSync(rb, { withFileTypes: true })) {
        if (!e.isDirectory() || !/^S-1-5-/.test(e.name)) continue;
        const r = probeDrive(path.join(rb, e.name));
        n += r.n;
        capped = capped || r.capped;
      }
      if (n) out[d] = capped ? { n, capped } : { n, capped: false };
    } catch { /* skip */ }
  }
  return out;
}

let progress = null;
try { progress = JSON.parse(fs.readFileSync(PROGRESS, 'utf8')); } catch { /* 还没跑过 */ }
const ageMin = progress && progress.at ? Math.round((Date.now() - new Date(progress.at).getTime()) / 60_000) : null;
const left = probeIndexes();
const totalLeft = Object.values(left).reduce((a, b) => a + b.n, 0);
const anyCapped = Object.values(left).some((b) => b.capped);
const leftText = totalLeft === 0 ? '0' : (anyCapped ? `≥${totalLeft}` : String(totalLeft));
const stale = totalLeft > 0 && (ageMin === null || ageMin > STALE_MS / 60_000);

const snap = {
  at: new Date().toISOString(), totalLeft, atLeast: anyCapped, byDrive: left,
  progressAgeMin: ageMin, lastRatePerMin: progress ? progress.ratePerMin : null,
  stale, kicked: false, note: '',
};
if (stale && !process.argv.includes('--json')) {
  const r = spawnSync(path.join(SYS32, 'schtasks.exe'), ['/run', '/tn', TASK], { encoding: 'utf8', windowsHide: true });
  snap.kicked = r.status === 0;
  snap.note = snap.kicked ? `进度 ${ageMin} 分钟没更新，已重新拉起 ${TASK}` : `拉起失败：${(r.stderr || r.stdout || '').trim().slice(0, 200)}`;
} else if (totalLeft === 0) {
  snap.note = '回收站已清空，无需动作';
} else {
  snap.note = `还剩 ${leftText} 条，进度 ${ageMin} 分钟前更新（${stale ? '太久了' : '正常'}）`;
}
try { fs.writeFileSync(OUT, JSON.stringify(snap, null, 2)); } catch { /* best effort */ }
try { fs.appendFileSync(LOG, `${snap.at} left=${leftText} age=${ageMin}min stale=${stale} kicked=${snap.kicked} ${snap.note}\n`); } catch { /* best effort */ }
console.log(JSON.stringify(snap));
