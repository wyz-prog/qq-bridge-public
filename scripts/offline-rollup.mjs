#!/usr/bin/env node
// 离线时间 rollup + 感知种子的命令行入口（纯本地、零 token）。
//
//   node scripts/offline-rollup.mjs --once                  # 立即整理一次（验证用）
//   node scripts/offline-rollup.mjs --once --dry-run        # 只看素材，不落盘账
//
// 素材来自真实状态文件：日记 ~/.dsh/worlds/default/diary/*.md、
// state/life-line/store.json（人生线）、state/sleep/learned-context.json（睡眠洞察）。
// 产物 state/offline-rollup/rollup.json + seeds.json。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  resolveRollupConfig, buildTimeSources, compressToRollup,
  extractPerceptionSeeds, runOfflineRollup, buildPerceptionSeedBlock,
  buildPerceptionFacts, rollupFilePath, seedFilePath, seedValidityStatus
} from '../src/offline-rollup-lib.js';
import { interestSeedsStatus } from '../src/autonomous/autonomous-interest-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(ROOT, 'state');
const CONFIG = path.join(ROOT, 'config.json');
const DIARY_DIR = path.join(os.homedir(), '.dsh', 'worlds', 'default', 'diary');

function arg(name, def = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}
const has = (name) => process.argv.includes(`--${name}`);
const log = (...xs) => console.log('[offline-rollup]', ...xs);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function readDiaries(dir) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).sort().reverse();
  } catch { return []; }
  const out = [];
  for (const f of files) {
    try { out.push({ date: f.slice(0, 10), text: fs.readFileSync(path.join(dir, f), 'utf8') }); } catch { /* skip */ }
  }
  return out;
}

function main() {
  if (has('help') || has('h')) {
    console.log('用法：node scripts/offline-rollup.mjs --once [--dry-run]');
    return;
  }
  const cfg = readJson(CONFIG, {});
  const rc = resolveRollupConfig(cfg);
  if (!rc.enabled) { log('配置关闭（experience.offlineRollup.enabled=false），退出'); return; }

  const diaryDir = arg('diary-dir', DIARY_DIR);
  if (has('dry-run')) {
    const diaries = readDiaries(diaryDir);
    const life = readJson(path.join(STATE_DIR, 'life-line', 'store.json'), {});
    const src = buildTimeSources({ diaries, episodes: life?.episodes || [], at: Date.now() });
    const rollup = compressToRollup(src, rc, Date.now());
    const sleep = readJson(path.join(STATE_DIR, 'sleep', 'learned-context.json'), {});
    const ex = extractPerceptionSeeds({ rollup, insights: sleep?.insights || [],
      overview: life?.overview || '', cfg: rc, at: Date.now() });
    log(`素材：日记 ${diaries.length} 份 / 时间桶 ${src.days.length} 天 → raw ${rollup.raw.length} / daily ${rollup.daily.length} / monthly ${rollup.monthly.length}`);
    console.log('--- 月度底色 ---\n' + rollup.monthly.map((m) => `${m.month}: ${m.text.slice(0, 100)}`).join('\n'));
    console.log('--- 感知种子预览 ---\n' + ex.seeds
      .map((s) => {
        const st = seedValidityStatus([s], { at: Date.now(), cfg })[0];
        return `· [${s.source}]${st.mark ? ` ${st.mark}` : ''} ${s.text}`;
      }).join('\n'));
    console.log('--- 此刻（现算，不落盘） ---\n' +
      buildPerceptionFacts({ stateDir: STATE_DIR, at: Date.now(), cfg }).map((f) => `· [${f.key}] ${f.text}`).join('\n'));
    return;
  }

  const r = runOfflineRollup({ stateDir: STATE_DIR, diaryDir, cfg, log: (...xs) => log(...xs) });
  log(`结果：ok=${r.ok} raw=${r.raw} daily=${r.daily} monthly=${r.monthly} seeds=${r.seeds}${r.expired ? `（过期 ${r.expired}）` : ''} reason=${r.reason || 'ok'}`);
  if (r.ok) {
    const store = readJson(seedFilePath(STATE_DIR), {});
    const sts = seedValidityStatus(store?.seeds, { at: Date.now(), cfg });
    if (sts.length) {
      log('种子账（⚠️ = 已过期，不再注入，原文保留）：\n' + sts
        .map((s) => `· [${s.source}]${s.mark ? ` ${s.mark}` : ''} ${s.text}（有效至 ${s.validUntil || '未标'}）`)
        .join('\n'));
    }
    // 兴趣种子池：派生太久没重算就不再当"当前兴趣"（pickTheme 会返回无源）。
    const ip = interestSeedsStatus(path.join(STATE_DIR, 'interest-seeds.json'), cfg);
    if (ip.reason !== 'no-file') {
      log(`兴趣种子池：${ip.ageDays === null ? '无派生时间（不判过期）' : `派生 ${ip.ageDays} 天前`}${ip.stale ? ` ⚠️已过期（>${ip.maxAgeDays} 天）—— pickTheme 返回无源；重算：node scripts/derive-interest-seeds.mjs` : '（新鲜）'}`);
    }
    log('注入块：\n' + buildPerceptionSeedBlock(STATE_DIR, { cfg }));
    log('账本：' + rollupFilePath(STATE_DIR) + ' / ' + seedFilePath(STATE_DIR));
  }
}

main();
