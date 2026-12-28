#!/usr/bin/env node
/**
 * 模型降级链：档位隔离查看 / 一键解除
 *
 * 背景：额度耗尽的档位（如 LongCat 资源包用尽）会被隔离一段时间，期间自动跳过，
 * 不再往聊天里、日志里刷 402。隔离期是「天级」的（24h → 3天 → 7天 → 30天），
 * 所以**充了值/换了钥之后不要干等**，用这个脚本立刻放它回链头。
 *
 * 用法：
 *   node scripts/model-chain-tiers.mjs                       # 查看当前状态（默认）
 *   node scripts/model-chain-tiers.mjs list                  # 同上
 *   node scripts/model-chain-tiers.mjs clear longcat         # 解除整个 longcat provider
 *   node scripts/model-chain-tiers.mjs clear longcat/LongCat-2.5-Preview   # 只解一个档位
 *   node scripts/model-chain-tiers.mjs clear-all             # 解除全部隔离
 *   加 --no-restart 只改状态文件、不重启桥接（下次重启才生效）
 *
 * 解除后会把对应会话的降级光标拉回「该 provider 在链上的位置」，
 * 否则光标还停在备用档上，等于白解除。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const STATE_PATH = path.join(ROOT, 'state', 'model-chain-state.json');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const CONSOLE_URL = 'http://127.0.0.1:3100/api/restart';

const args = process.argv.slice(2);
const noRestart = args.includes('--no-restart');
const cmd = (args.find((a) => !a.startsWith('--')) || 'list').toLowerCase();
const target = args.filter((a) => !a.startsWith('--'))[1] || '';

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, data) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

const state = readJson(STATE_PATH, null);
if (!state) {
  console.error(`✗ 读不到状态文件：${STATE_PATH}`);
  process.exit(1);
}

const cfg = readJson(CONFIG_PATH, {});
const chain = (cfg.dsh?.modelChain || []).map((e) => `${e.provider}/${e.model}`);
// 私聊走 privateChain（2026-11-13 修）：只按 modelChain 解读私聊光标，
// 会把它显示成完全不同的档 —— 清隔离时还会把光标拉到错误的档上。
const privateChain = (cfg.dsh?.privateChain || []).map((e) => `${e.provider}/${e.model}`);
const privateFull = privateChain.length
  ? [...privateChain, ...chain.filter((t) => !privateChain.includes(t))]
  : chain;
const chainForKey = (key) => (String(key).startsWith('private:') && privateChain.length ? privateFull : chain);
const providerOf = (tier) => String(tier).split('/')[0];
const fmt = (ts) => {
  const left = Number(ts) - Date.now();
  if (left <= 0) return '已到期（下次唤醒会重新评估）';
  const h = Math.floor(left / 3600_000);
  if (h < 24) return `还剩 ${h} 小时 ${Math.round((left % 3600_000) / 60000)} 分`;
  return `还剩 ${(left / 86400_000).toFixed(1)} 天（${new Date(Number(ts)).toLocaleString('zh-CN')}）`;
};

function showStatus() {
  const now = Date.now();
  // 2026-11-13 22:05 修：旧版只看 quarantine 桶，**完全不显示 providerQuarantine**，
  // 于是 router 被锁到次日 19:48 时脚本却打印「生效中的隔离：0 个」，
  // 看起来「没隔离」，实际整档被跳过 —— 这正是「loomy 明明可用却一直不上班」的现场。
  const tagOf = (t) => {
    const q = state.quarantine?.[t];
    const pq = state.providerQuarantine?.[providerOf(t)];
    const c = state.tiers?.[t];
    const s = state.strikes?.[t];
    let tag = '';
    if (q && Number(q) > now) tag = `  ⛔ 隔离中，${fmt(q)}`;
    else if (pq && Number(pq) > now) tag = `  ⛔ provider 级隔离（整厂跳过），${fmt(pq)}`;
    else if (c && now - Number(c) < 5 * 60_000) tag = '  ⏸ 刚失败（分钟级冷却）';
    if (s) tag += `  [累计撞墙 ${s} 次]`;
    return tag;
  };

  console.log('=== 群聊链（modelChain）===');
  chain.forEach((t, i) => console.log(`  ${i}. ${t}${tagOf(t)}`));
  if (privateChain.length) {
    console.log('\n=== 私聊链（privateChain）===');
    privateChain.forEach((t, i) => console.log(`  ${i}. ${t}${tagOf(t)}`));
  }

  const active = Object.entries(state.quarantine || {}).filter(([, ts]) => Number(ts) > now);
  const activeProv = Object.entries(state.providerQuarantine || {}).filter(([, ts]) => Number(ts) > now);
  console.log('\n=== 会话光标 ===');
  const keys = Object.entries(state.keys || {});
  if (!keys.length) console.log('  （无记录，全部从链头开始）');
  for (const [k, v] of keys) {
    const eff = chainForKey(k);
    console.log(`  ${k} → [${v.index}] ${eff[v.index] || '(越界)'}`);
  }
  console.log(`\n=== 生效中的隔离：${active.length + activeProv.length} 个 ===`);
  for (const [t, ts] of active) console.log(`  ${t}：${fmt(ts)}`);
  for (const [p, ts] of activeProv) console.log(`  ${p}（整个 provider）：${fmt(ts)}`);
  if (active.length || activeProv.length) {
    const first = active.length ? providerOf(active[0][0]) : activeProv[0][0];
    console.log('\n充值/换钥后立刻恢复：node scripts/model-chain-tiers.mjs clear ' + first);
  }
}

function resetCursorTo(providerSet) {
  // 光标若停在「比目标 provider 更靠后」的档位，说明是被这段失败降下来的，
  // 解除隔离后必须拉回去，否则新模型永远轮不到。
  // 每条会话按它自己的链算目标位（私聊 privateChain / 群聊 modelChain），
  // 否则群聊链里 router 在第 4 位、私聊链里在第 1 位，会互相拉错。
  let moved = 0;
  for (const [k, v] of Object.entries(state.keys || {})) {
    const eff = chainForKey(k);
    const targetIdx = Math.min(...eff.map((t, i) => (providerSet.has(providerOf(t)) ? i : Infinity)));
    if (!Number.isFinite(targetIdx)) continue;
    if (Number(v?.index) > targetIdx) {
      console.log(`  光标 ${k}: [${v.index}] ${eff[v.index]} → [${targetIdx}] ${eff[targetIdx]}`);
      v.index = targetIdx;
      v.demotedAt = 0;
      moved += 1;
    }
  }
  return moved;
}

function clear(match) {
  const hit = match === '*'
    ? (t) => true
    : (t) => t === match || providerOf(t) === match;

  const removed = [];
  for (const bucket of ['quarantine', 'strikes', 'tiers']) {
    for (const t of Object.keys(state[bucket] || {})) {
      if (!hit(t)) continue;
      delete state[bucket][t];
      if (bucket === 'quarantine') removed.push(t);
    }
  }
  // providerQuarantine 单独处理（2026-11-11 22:35 修）：
  // 这一桶的键是 **provider 名**，不是 tier。旧版三个桶都不含它，于是
  // `clear modelscope` 对「provider 级长隔离」完全无效——实测魔搭被 provider 级
  // 隔离锁到 11/14，脚本却回「没有找到隔离记录」，只能干等 50 小时。
  // 注意不能并进上面那两轮循环：下面「清历史残留」是按 chain 里的 tier 比对，
  // provider 名永远不在 chain 里，会被一律删掉（等于 clear-all）。
  for (const p of Object.keys(state.providerQuarantine || {})) {
    const providerHit = match === '*' || p === match || p === providerOf(match);
    if (!providerHit) continue;
    delete state.providerQuarantine[p];
    removed.push(`provider:${p}`);
  }
  // 顺带清掉不存在于当前链上的历史残留
  for (const bucket of ['quarantine', 'strikes', 'tiers']) {
    for (const t of Object.keys(state[bucket] || {})) {
      if (!chain.includes(t)) delete state[bucket][t];
    }
  }

  if (!removed.length && match !== '*') {
    console.log(`没有找到 ${match} 的隔离记录（可能已经到期或本来就没隔离）。`);
    return 0;
  }

  // 2026-11-13 22:06 修：provider 级条目的 removed 值是 `provider:router` 这种带前缀的串，
  // 直接喂给 providerOf() 会 split('/')[0] 得到 `"provider"` —— 于是 providerSet={'provider'}，
  // 光标一个都拉不回来（现场：clear router 报「已将 0 个会话光标拉回」，loomy 解了封还不上班）。
  const providerSet = new Set(
    removed.map((t) => (String(t).startsWith('provider:') ? String(t).slice(9) : providerOf(t))),
  );
  if (!providerSet.size && match !== '*') providerSet.add(match);
  if (match === '*') for (const t of chain) providerSet.add(providerOf(t));
  const moved = resetCursorTo(providerSet);

  writeJsonAtomic(STATE_PATH, state);
  console.log(`✓ 已解除 ${removed.length} 个隔离档位：${removed.join(', ') || '(无)'}`);
  console.log(`✓ 已将 ${moved} 个会话光标拉回该 provider 在链上的位置`);
  return removed.length;
}

async function restart() {
  if (noRestart) {
    console.log('\n（--no-restart：未重启，桥接下次启动才会读到新状态）');
    return;
  }
  const token = cfg.consoleToken || cfg.console?.token || '';
  if (!token) {
    console.log('\n⚠ 没找到 consoleToken，请手动重启桥接使改动生效。');
    return;
  }
  try {
    const res = await fetch(CONSOLE_URL, {
      method: 'POST',
      headers: {
        'x-console-token': token,
        'Content-Type': 'application/json',
        // 2026-11-24：此前不带来源头，restart-audit 里只能看到 source=unknown，
        // 模型链切档引发的重启被误当成「不知道谁在重启」。
        'x-restart-source': 'model-chain-tiers',
        'x-restart-reason': encodeURIComponent(`模型链切档后重载（${cmd || 'unknown'}）`),
      },
      body: '{}',
      signal: AbortSignal.timeout(15000),
    });
    console.log(res.ok ? '\n✓ 已触发桥接重启，约 15 秒后生效' : `\n⚠ 重启接口返回 ${res.status}，请手动重启`);
  } catch (e) {
    console.log(`\n⚠ 重启失败（${e.message}），请手动重启桥接`);
  }
}

if (cmd === 'list' || cmd === 'status') {
  showStatus();
} else if (cmd === 'clear') {
  if (!target) {
    console.error('用法：node scripts/model-chain-tiers.mjs clear <provider|provider/model>');
    process.exit(1);
  }
  const n = clear(target);
  if (n) await restart();
} else if (cmd === 'clear-all') {
  const n = clear('*');
  if (n) await restart();
} else {
  console.error(`未知命令：${cmd}（可用：list / clear / clear-all）`);
  process.exit(1);
}
