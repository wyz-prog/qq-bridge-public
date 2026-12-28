#!/usr/bin/env node
// 睡眠期后台反刍 agent 的命令行入口。
//
//   node scripts/sleep-reflect.mjs --once                 # 立即整合一次（验证用）
//   node scripts/sleep-reflect.mjs --once --dry-run       # 只看素材，不调模型
//   node scripts/sleep-reflect.mjs --idle-minutes=8       # 空闲够久才跑（守护用）
//   node scripts/sleep-reflect.mjs --once --key=private:<qq-id>
//
// 素材来自真实状态文件：state/life-line/store.json（人生线）、
// state/social-v2.json（最近对话）、关系摘要 md。产物 state/sleep/learned-context.json。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadLife } from '../src/life/life-line-lib.js';
import { buildOurMemoryBlock } from '../src/dsh/dsh-our-memory.js';
import { runSleepReflect, buildSleepInput, buildLearnedContextBlock, resolveSleepConfig, sleepFilePath } from '../src/sleep-reflect-lib.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_DIR = path.join(ROOT, 'state');
const CONFIG = path.join(ROOT, 'config.json');
const LOG = path.join(STATE_DIR, 'bridge.log');

function arg(name, def = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : def;
}
const has = (name) => process.argv.includes(`--${name}`);
const log = (...xs) => console.log('[sleep-reflect]', ...xs);

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** 最近活跃的会话 key：按 social-v2 里 recentMessages 的最后一条时间取。 */
function pickKey(social) {
  const explicit = arg('key');
  if (explicit) return explicit;
  const convs = social?.conversations || {};
  let best = null, bestAt = 0;
  for (const [key, v] of Object.entries(convs)) {
    const msgs = v?.recentMessages;
    if (!Array.isArray(msgs) || !msgs.length) continue;
    const at = Number(msgs[msgs.length - 1]?.at || msgs[msgs.length - 1]?.time || 0);
    if (at >= bestAt) { bestAt = at; best = key; }
  }
  return best || null;
}

function idleMinutes() {
  try { return (Date.now() - fs.statSync(LOG).mtimeMs) / 60000; } catch { return Infinity; }
}

async function main() {
  if (has('help') || has('h')) {
    console.log('用法：node scripts/sleep-reflect.mjs --once [--dry-run] [--key=...] | --idle-minutes=8');
    return;
  }
  const cfg = readJson(CONFIG, {});
  const sc = resolveSleepConfig(cfg);
  if (!sc.enabled) { log('配置关闭（experience.sleepReflect.enabled=false），退出'); return; }

  const idle = idleMinutes();
  const needIdle = Number(arg('idle-minutes', '0')) || 0;
  if (!has('once') && idle < needIdle) {
    log(`空闲 ${idle.toFixed(1)} 分钟 < ${needIdle} 分钟，跳过`);
    return;
  }

  const social = readJson(path.join(STATE_DIR, 'social-v2.json'), {});
  const key = pickKey(social);
  if (!key) { log('没有可用会话 key，跳过'); return; }

  const life = loadLife(STATE_DIR);
  const episodes = Array.isArray(life.episodes) ? life.episodes : [];
  const recent = Array.isArray(social?.conversations?.[key]?.recentMessages)
    ? social.conversations[key].recentMessages : [];
  // 关系摘要是 owner 私聊专属（跟 bridge 注入口径一致）
  const isOwnerPrivate = /^private:/.test(key);
  const ourText = isOwnerPrivate ? buildOurMemoryBlock({ file: cfg?.socialV2?.ourMemoryFile }) : '';

  const input = buildSleepInput({ episodes, recent, ourText, maxInputChars: sc.maxInputChars });
  log(`key=${key} 素材 ${input.length} 字（人生线 ${episodes.length} 条 / 对话 ${recent.length} 条 / 摘要 ${ourText.length} 字）`);

  if (has('dry-run')) {
    console.log('--- 素材预览（前 1200 字）---\n' + input.slice(0, 1200));
    return;
  }

  const r = await runSleepReflect({
    stateDir: STATE_DIR, cfg, key, episodes, recent, ourText,
    log: (...xs) => log(...xs)
  });
  log(`结果：scheduled=${r.scheduled} stored=${r.stored} count=${r.count ?? 0} reason=${r.reason || 'ok'}`);
  if (r.stored) {
    log('结论块：\n' + buildLearnedContextBlock(STATE_DIR, { cfg: sc }));
    log('账本：' + sleepFilePath(STATE_DIR));
  }
  if (!r.scheduled && r.reason === 'gap') log('冷却中：距上次整合未满 ' + Math.round(sc.minGapMs / 60000) + ' 分钟');
}

main().catch((e) => { log('失败：' + (e?.stack || e)); process.exitCode = 1; });
