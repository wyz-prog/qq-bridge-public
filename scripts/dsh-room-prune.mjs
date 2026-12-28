#!/usr/bin/env node
/**
 * dsh-room-prune.mjs — 从指定工作区里摘掉指定会话（2026-12-16）
 *
 * 为什么需要：
 *   「小吉的房间」里挂着两条会话：家会话 session-0bec137e…（26.25MB，唯一真家）和
 *   12-10 手建的 session-10038360…（0.29MB，12-12 后没再写）。老大要求只留一个 ——「它只有一个家」。
 *   摘的是**登记**，不是数据：session-10038360 的目录原样留着，随时能再从全量列表打开。
 *
 * 为什么要在 DSH 死透时跑：
 *   同 dsh-registry-clean.mjs —— workspace.json 是内存态周期回写，活着改必被写回。
 *
 * 安全边界：
 *   · 默认只报告（dry-run）；--apply 才写。
 *   · 目标等于 life.json 的 homeSessionId → 拒绝（exit 5），家永远摘不掉。
 *   · 目标不在该工作区 → 视为已完成（exit 3），不写盘。
 *   · 整份备份 workspace.json.bak-roomprune-<时间戳> + .tmp 原子替换 + 写前 JSON 自校验。
 *   · 只动 tables.workspaces.<ws>.sessionIds 一个数组。
 *
 * 用法：
 *   node scripts/dsh-room-prune.mjs                                  # 报告默认目标
 *   node scripts/dsh-room-prune.mjs --apply                          # 真写默认目标
 *   node scripts/dsh-room-prune.mjs --ws=<wsId> --session=<sessionId> [--apply]
 */
import fs from 'node:fs';
import path from 'node:path';

const DSH_HOME = process.env.DSH_HOME || '/srv/\agent-data\\.dsh';
const WS_FILE = path.join(DSH_HOME, 'storages', 'workspace.json');
const LIFE = path.join(DSH_HOME, 'worlds', 'default', 'life.json');

const APPLY = process.argv.includes('--apply');
const argOf = (name, dflt) => {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : dflt;
};

// 默认目标：「小吉的房间」里那条手建的多余会话
const WS_ID = argOf('ws', '5d09e6ec-9299-41da-b78c-48ea83643899');
const SID = argOf('session', 'session-10038360-09e6-4df4-891b-53a8d8ac86cc');

const log = (...a) => console.log(...a);

let ws;
try { ws = JSON.parse(fs.readFileSync(WS_FILE, 'utf8')); }
catch (e) { console.error(`读不到 workspace.json：${e.message}`); process.exit(2); }

let home = '';
try { home = String(JSON.parse(fs.readFileSync(LIFE, 'utf8')).homeSessionId || ''); } catch { /* 读不到就不做家保护判断 */ }
if (home && SID === home) {
  console.error(`  拒绝：${SID} 是当前家会话（life.json homeSessionId），不摘。`);
  process.exit(5);
}

const room = ws?.tables?.workspaces?.[WS_ID];
if (!room || !Array.isArray(room.sessionIds)) {
  console.error(`  拒绝：工作区 ${WS_ID} 不存在或没有 sessionIds。`);
  process.exit(2);
}

const idx = room.sessionIds.indexOf(SID);
const before = room.sessionIds.length;
log(`房间摘会话  ${new Date().toISOString()}  ${APPLY ? '（--apply 真写）' : '（dry-run，不动文件）'}`);
log(`  工作区 ${WS_ID}「${room.title || ''}」现有 ${before} 条：${room.sessionIds.join(' , ')}`);

if (idx < 0) {
  log(`  目标 ${SID} 不在其中 → 已是目标状态，不写盘。`);
  process.exit(3);
}

room.sessionIds.splice(idx, 1);
log(`  将摘掉  ${SID}（数据目录保留，不删）`);
log(`  剩下 ${room.sessionIds.length} 条：${room.sessionIds.join(' , ')}`);

if (!APPLY) process.exit(0);

// 写前最后一道：剩下必须还有家（或至少还能剩下东西），否则宁可不动
if (home && !room.sessionIds.includes(home)) {
  console.error('  拒绝写盘：摘完房间里没有家会话了。');
  process.exit(4);
}

const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
const bak = `${WS_FILE}.bak-roomprune-${stamp}`;
try { fs.copyFileSync(WS_FILE, bak); } catch (e) { console.error(`备份失败，放弃写盘：${e.message}`); process.exit(3); }
const tmp = `${WS_FILE}.tmp`;
fs.writeFileSync(tmp, JSON.stringify(ws), 'utf8');
JSON.parse(fs.readFileSync(tmp, 'utf8'));
fs.renameSync(tmp, WS_FILE);
log(`  已写盘（备份 ${path.basename(bak)}）`);
process.exit(0);
