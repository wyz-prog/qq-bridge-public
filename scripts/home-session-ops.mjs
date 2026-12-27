#!/usr/bin/env node
/**
 * home-session-ops.mjs —— 家会话运维三件套
 *
 * 背景（2026-11-21）：
 *   老大要家会话「和 QQ 会话一样自动判旧 + 自动改名 + 不丢记忆」。
 *   家会话有硬约束：不能换 id（qq-home.patch.yml:17-20 —— 换 id 会让已归档的
 *   320+ 轮对话立刻不可见 = 丢记忆），所以 QQ 那套「水位到就换本子」不能照搬。
 *
 * 三件事的落地口径（2026-11-21 修正）：
 *   ① 自动判旧 = 家会话**本就有** auto 压缩（1052 条历史记录，11-20 成功压了 5 次），
 *      本脚本只读监测水位并报告，**不改压缩配置、不造第二个压缩器**。
 *      ⚠️ 曾误判"涨到 728K 仍不压"并改了 cordis.patch.yml/config.json 三处，
 *      根因是把 contextBreakdown.messageTokens（历史累计）当当前占用；已全部回退。
 *      当前真实占用看 contextTimeline.current.total（实测 176K，离触发点很远）。
 *   ② 自动改名 = session/rename 把家会话标题设为「小吉的家」，幂等。
 *   ③ 不丢记忆 = 检查 5 个记忆文件存活；全程不换 id（换 id 会让 320+ 轮历史不可见）。
 *
 * 用法（在 D:/qq-bridge 下）：
 *   node scripts/home-session-ops.mjs              # 默认 = status（纯只读）
 *   node scripts/home-session-ops.mjs --status     # 判旧水位 + 标题 + 记忆健康
 *   node scripts/home-session-ops.mjs --rename     # 改名（幂等，已是目标名则跳过）
 *   node scripts/home-session-ops.mjs --memory     # 只查记忆文件
 *   node scripts/home-session-ops.mjs --apply      # rename + memory
 *
 * ⚠️ 本脚本**不**改 cordis.patch.yml、**不**重启 DSH、**不**删任何会话。纯观测 + 幂等改名。
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { NodeApiClient } from '../src/dsh/dsh-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const asJson = flag('--json');

const HOME_ID = 'session-0bec137e-7525-47a1-8e67-97bc8f6ea2a1';
const HOME_TITLE = '小吉的家';
// 家会话压缩触发点：world-compaction 块级 0.75 × 1M ≈ 786K（当前模型未列入 modelPolicies，落块级兜底）。
// 注：2026-11-21 曾误判为 300K 并改过配置，已回退——压缩机制本来就正常，见文件头说明。
const COMPACT_TRIGGER = 786432;   // 0.75 × 1048576
const MEMORY_FILES = [
  ['我们的记忆.md', path.join(os.homedir(), '.dsh/worlds/default/room/我们的记忆.md')],
  ['memory-digest.jsonl', path.join(os.homedir(), '.dsh/worlds/default/memory-digest.jsonl')],
  ['shared-journal.jsonl', path.join(os.homedir(), '.dsh/worlds/default/shared-journal.jsonl')],
  ['archive.sqlite', path.join(os.homedir(), '.dsh/worlds/default/archive.sqlite')],
  ['memory.db', path.join(ROOT, 'state/xiaoji-memory/memory.db')],
];

const out = (...a) => { if (!asJson) console.log(...a); };
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const dsh = cfg.dsh ?? {};
const api = new NodeApiClient(dsh.baseUrl, undefined, {
  token: dsh.authToken,
  tokenExplicit: dsh.authTokenExplicit === true,
  header: dsh.authHeader,
  prefix: dsh.authPrefix,
  allowRemote: dsh.allowRemote === true,
});

async function projections(sessionId) {
  const r = await api.callUnary('session/projections', { sessionId }, undefined);
  const value = (r?.result ?? r)?.value ?? (r?.value ?? {});
  return value.values ?? {};
}

function reportMemory() {
  const rows = MEMORY_FILES.map(([name, p]) => {
    let size = 0;
    let mtime = '';
    try {
      const st = fs.statSync(p);
      size = st.size;
      mtime = new Date(st.mtimeMs).toISOString().slice(0, 16).replace('T', ' ');
    } catch { /* missing */ }
    return { name, ok: size > 0, size, mtime, path: p };
  });
  if (asJson) return rows;
  out('【记忆保全】5 个记忆文件:');
  for (const r of rows) {
    out(`  ${r.ok ? '✅' : '❌'} ${r.name.padEnd(20)} ${String(r.size).padStart(9)}B  ${r.mtime || 'MISSING'}`);
  }
  const bad = rows.filter((r) => !r.ok);
  out(bad.length ? `  ⚠️ ${bad.length} 个缺失/为空 —— 先查路径再谈判旧` : '  → 全部存活，记忆零丢失前提成立');
  return rows;
}

async function reportStatus() {
  const v = await projections(HOME_ID);
  const ctx = v.contextTimeline?.current ?? {};
  const pressure = v.contextPressure ?? {};
  // ⚠️ 读数坑（2026-11-21 实踩）：
  //   - contextBreakdown.messageTokens 是【历史累计】，不是当前窗口占用，绝不能拿来当水位
  //     （实测 685,703，而当前窗口只有 176,507，误用会报出"69.5%该压缩"的假警报）
  //   - contextPressure.pressureTokens 有时读成 0（陈旧读数缺陷），也不可靠
  //   → 唯一可信的当前占用 = contextTimeline.current.total
  const pt = ctx.total || pressure.pressureTokens || 0;
  const readNote = ctx.total ? '' : '（current.total 缺失，退回 pressureTokens）';
  const cw = pressure.contextWindow ?? v.contextTimeline?.contextWindow ?? 1048576;
  const pct = cw ? (pt / cw) * 100 : 0;
  const triggerPct = cw ? (COMPACT_TRIGGER / cw) * 100 : 0;
  const title = v.title ?? '';
  const model = v.contextTimeline?.model ?? '';
  const rows = reportMemory();   // status 自带记忆快照，main 里不再重复调用
  const data = {
    homeId: HOME_ID, title, model,
    pressureTokens: pt, contextWindow: cw, pressurePct: +pct.toFixed(2),
    compactTriggerTokens: COMPACT_TRIGGER, compactTriggerPct: +triggerPct.toFixed(2),
    nearTrigger: pt >= COMPACT_TRIGGER * 0.7,
    readNote,
    turns: v.sessionStats?.turns ?? 0,
    memoryOk: rows.every((r) => r.ok),
  };
  if (asJson) return data;
  out('\n【判旧监测】家会话');
  out(`  id        : ${HOME_ID}`);
  out(`  标题      : ${title || '(空)'}`);
  out(`  模型      : ${model}`);
  out(`  上下文    : ${pt.toLocaleString()} / ${cw.toLocaleString()} (${pct.toFixed(1)}%)${readNote}`);
  out(`  压缩触发点: ${COMPACT_TRIGGER.toLocaleString()} (${triggerPct.toFixed(1)}%) —— 见 cordis.patch.yml world-compaction`);
  out(`  距触发    : ${Math.max(0, COMPACT_TRIGGER - pt).toLocaleString()} tokens`);
  out(`  判定      : ${data.nearTrigger ? '⚠️ 接近触发点，DSH 自带压缩应介入（若连续压缩失败查 compactions.jsonl）' : '✅ 水位正常，DSH 自带压缩机制在岗'}`);
  out(`  历史      : ${data.turns} 轮（id 不变，全部保留）`);
  return data;
}

async function doRename() {
  const v = await projections(HOME_ID);
  const cur = v.title ?? '';
  if (cur === HOME_TITLE) {
    out(`【改名】已是「${HOME_TITLE}」，幂等跳过`);
    return { ok: true, changed: false, title: cur };
  }
  const r = await api.callUnary('session/rename', { request: { sessionId: HOME_ID, title: HOME_TITLE } }, undefined);
  const res = r?.result ?? r;
  const ok = !(res?.error);
  out(`【改名】${ok ? '✅' : '❌'} ${cur || '(空)'} → ${HOME_TITLE}${ok ? '' : ' : ' + JSON.stringify(res?.error)}`);
  return { ok, changed: ok, from: cur, to: HOME_TITLE };
}

async function main() {
  const doStatus = flag('--status') || (!flag('--rename') && !flag('--memory') && !flag('--apply'));
  const doMemory = flag('--memory') || flag('--apply') || doStatus;
  const doRenameFlag = flag('--rename') || flag('--apply');
  const result = {};
  try {
    if (doMemory && !doStatus && !flag('--rename')) result.memory = reportMemory();
    if (doStatus) result.status = await reportStatus();   // 内含记忆快照
    if (doRenameFlag) result.rename = await doRename();
    if (asJson) console.log(JSON.stringify(result, null, 2));
  } catch (e) {
    const msg = `家会话运维失败: ${e?.message ?? e}`;
    if (asJson) console.log(JSON.stringify({ ok: false, error: msg }));
    else console.error(msg);
    process.exitCode = 1;
  }
}

await main();
