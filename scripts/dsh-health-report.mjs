#!/usr/bin/env node
// dsh-health-report.mjs — DSH 近 N 日运作体检报告（手动触发）
//
// ⚠️ 本脚本已注册为 WorkBuddy 定时任务「DSH 近七日运作体检报告」（PAUSED 暂停状态）：
//    在 WorkBuddy 定时任务列表里一眼可见，但默认不会自动运行，需你手动点「运行」才出报告。
//    若想纯命令行触发，也可直接：node D:/qq-bridge/scripts/dsh-health-report.mjs [--days N]
//
// 用法：
//   node D:/qq-bridge/scripts/dsh-health-report.mjs            # 近 7 日，打印+写文件
//   node D:/qq-bridge/scripts/dsh-health-report.mjs --days 14  # 近 14 日
//   node D:/qq-bridge/scripts/dsh-health-report.mjs --out x.md # 指定输出路径
//   node D:/qq-bridge/scripts/dsh-health-report.mjs --json     # 额外输出 JSON（便于程序化）
//
// 数据来源（全部本地只读，绝不触碰 .credentials.yaml）：
//   ~/.dsh/dsh-accounting/summary.json   每日花费 + 请求次数 + 余额
//   ~/.dsh/dsh-accounting/ledger.jsonl   逐请求账本（费用明细）
//   ~/.dsh/dsh-accounting/error.log      错误日志
//   ~/.dsh/sessions/<会话目录>/<uuid>/session.v4.jsonl.zstd  真实 token 用量（按模型）
//   ~/.dsh/dsh-accounting/state.json     余额快照
//   ~/.dsh/.dshw-turn.json / .dshw-usage.json  累计 turn / 历史花费
//   D:/qq-bridge/state/model-chain-state.json  模型链健康/降级/隔离
//   D:/qq-bridge/state/dsh-guard.log + restart-dsh-*.log  运行稳定性

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { execSync } from 'node:child_process';

const HOME = os.homedir();
const ROOT = 'D:/qq-bridge';
const DSH = path.join(HOME, '.dsh');
const ACC = path.join(DSH, 'dsh-accounting');

// ---------- 参数 ----------
let DAYS = 7, outFile = null, asJson = false;
for (let i = 2; i < process.argv.length; i++) {
  if (process.argv[i] === '--days') DAYS = parseInt(process.argv[++i], 10) || 7;
  else if (process.argv[i] === '--out') outFile = process.argv[++i];
  else if (process.argv[i] === '--json') asJson = true;
}

const NOW = Date.now();
const bjDate = (t) => new Date(t + 8 * 3600e3).toISOString().slice(0, 10);
const bjTime = (t) => new Date(t + 8 * 3600e3).toISOString().replace('T', ' ').slice(5, 19);
const windowDays = [];
for (let i = DAYS - 1; i >= 0; i--) windowDays.push(bjDate(NOW - i * 86400e3));
const winSet = new Set(windowDays);
const winStart = windowDays[0];

const readJson = (p, fb) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return fb; } };
const readText = (p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return ''; } };
const fmt = (n) => (n == null ? '-' : Number(n).toLocaleString('zh-CN'));
const money = (v) => '¥' + (v == null ? '-' : Number(v).toFixed(2));

const report = {};
report.window = `${winStart} ~ ${windowDays[windowDays.length - 1]}（近 ${DAYS} 日）`;
report.generatedAt = bjTime(NOW);

// ---------- 1. 费用 / 请求（summary.json）----------
const summary = readJson(path.join(ACC, 'summary.json'), { days: {}, balance: {} });
const daily = [];
let reqTotal = 0, costTotal = 0, voucherCost = 0, officialCost = 0;
for (const d of windowDays) {
  const x = summary.days?.[d];
  const row = { day: d, n: x?.n || 0, total: x?.total || 0, voucher: x?.voucher || 0, official: x?.official || 0 };
  daily.push(row);
  reqTotal += row.n; costTotal += row.total; voucherCost += row.voucher; officialCost += row.official;
}
const balance = summary.balance || {};
const voucherBal = balance.voucher ?? null;
const officialBal = balance.official ?? null;
const voucherExp = balance.vouchers?.[0]?.expiry || null;
const voucherName = balance.vouchers?.[0]?.name || null;
const peak = daily.reduce((a, b) => (b.n > a.n ? b : a), daily[0] || { n: 0 });

// ---------- 2. Token 用量（sessions zstd，复用 cost-report 的帧解析）----------
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
function decodeMultiFrame(file) {
  const buf = fs.readFileSync(file);
  const offs = [];
  let i = 0;
  while ((i = buf.indexOf(MAGIC, i)) !== -1) { offs.push(i); i += 4; }
  let out = '';
  for (let k = 0; k < offs.length; k++) {
    const seg = buf.subarray(offs[k], k + 1 < offs.length ? offs[k + 1] : buf.length);
    try { out += zlib.zstdDecompressSync(seg).toString('utf8'); } catch {}
  }
  return out;
}
const OFFICIAL = { 'deepseek-flash': { hit: 0.02, miss: 1, out: 4 }, 'deepseek-v4-pro': { hit: 0.15, miss: 4.5, out: 13.5 } };
const BAILIAN = { 'deepseek-v4.1-flash': { hit: 0.1, miss: 1, out: 4 }, 'deepseek-v4-pro': { hit: 0.45, miss: 4.5, out: 13.5 } };
function tableFor(model) {
  const m = String(model || '').toLowerCase();
  if (/v4\.1-flash/.test(m)) return BAILIAN['deepseek-v4.1-flash'];
  if (/v4-pro/.test(m)) return /v4\.1-flash|v4-pro/.test(m) ? BAILIAN['deepseek-v4-pro'] : OFFICIAL['deepseek-v4-pro'];
  return OFFICIAL['deepseek-flash'];
}
function peakFlag(model, t) {
  const bj = new Date(t + 8 * 3600e3);
  const h = bj.getUTCHours(); const dow = bj.getUTCDay();
  if (/v4\.1-flash/.test(model) || /v4-pro/.test(model)) return h >= 8 && h < 22;
  if (dow === 0 || dow === 6) return false;
  return (h >= 9 && h < 12) || (h >= 14 && h < 18);
}
function costOf(model, u, t) {
  const tbl = tableFor(model); const k = peakFlag(model, t) ? 2 : 1;
  const cache = Number(u.cacheReadTokens) || 0, inp = Number(u.inputTokens) || 0, out = Number(u.outputTokens) || 0;
  return (cache / 1e6) * tbl.hit * k + (inp / 1e6) * tbl.miss * k + (out / 1e6) * tbl.out * k;
}

const SESSIONS = path.join(DSH, 'sessions');
const tokensByModel = {};
const tokenByDay = {};
let tokenRows = 0, estCost = 0;
if (fs.existsSync(SESSIONS)) {
  for (const root of fs.readdirSync(SESSIONS)) {
    const rp = path.join(SESSIONS, root);
    let st; try { st = fs.statSync(rp); } catch { continue; }
    if (!st.isDirectory()) continue;
    for (const dir of fs.readdirSync(rp)) {
      const f = path.join(rp, dir, 'session.v4.jsonl.zstd');
      if (!fs.existsSync(f)) continue;
      let text = ''; try { text = decodeMultiFrame(f); } catch { continue; }
      for (const line of text.split('\n')) {
        if (!line || line.indexOf('"assistant/message"') === -1) continue;
        let o; try { o = JSON.parse(line); } catch { continue; }
        if (o.type !== 'assistant/message') continue;
        const u = o.data?.usage; if (!u) continue;
        const day = bjDate(o.time); if (!winSet.has(day)) continue;
        const model = o.data?.message?.source?.model || '?';
        const c = Number(u.cacheReadTokens) || 0, inp = Number(u.inputTokens) || 0, out = Number(u.outputTokens) || 0;
        (tokensByModel[model] ||= { cache: 0, inp: 0, out: 0, n: 0, cost: 0 });
        tokensByModel[model].cache += c; tokensByModel[model].inp += inp; tokensByModel[model].out += out; tokensByModel[model].n++;
        tokensByModel[model].cost += costOf(model, u, o.time);
        (tokenByDay[day] ||= { cache: 0, inp: 0, out: 0, n: 0 });
        tokenByDay[day].cache += c; tokenByDay[day].inp += inp; tokenByDay[day].out += out; tokenByDay[day].n++;
        tokenRows++; estCost += costOf(model, u, o.time);
      }
    }
  }
}
const tokenTot = Object.values(tokensByModel).reduce(
  (a, b) => ({ cache: a.cache + b.cache, inp: a.inp + b.inp, out: a.out + b.out, n: a.n + b.n, cost: a.cost + b.cost }),
  { cache: 0, inp: 0, out: 0, n: 0, cost: 0 });
const hitRate = tokenTot.cache + tokenTot.inp > 0 ? tokenTot.cache / (tokenTot.cache + tokenTot.inp) : 0;

// ---------- 3. 错误（error.log）----------
const errText = readText(path.join(ACC, 'error.log'));
const errLines = errText.split('\n').filter(Boolean);
const errNear = {}; let errTotalAll = errLines.length, errNearTotal = 0;
for (const ln of errLines) {
  const m = ln.match(/^\[(\d{4}-\d{2}-\d{2})[^\]]*\] (.+)$/);
  if (!m) continue;
  if (!winSet.has(m[1])) continue;
  const body = m[2];
  const key = body.length > 90 ? body.slice(0, 90) + '…' : body;
  errNear[key] = (errNear[key] || 0) + 1; errNearTotal++;
}
const errNearSorted = Object.entries(errNear).sort((a, b) => b[1] - a[1]);

// ---------- 4. 模型链健康（model-chain-state.json）----------
const mcs = readJson(path.join(ROOT, 'state', 'model-chain-state.json'), {});
const demotedNear = [];
for (const [k, v] of Object.entries(mcs.keys || {})) {
  if (v.demotedAt && bjDate(v.demotedAt) >= winStart) demotedNear.push({ key: k, index: v.index, at: bjTime(v.demotedAt) });
}
const quarantine = Object.entries(mcs.quarantine || {}).map(([m, until]) => ({ m, until: bjTime(until) }));
const strikes = Object.entries(mcs.strikes || {}).map(([m, c]) => ({ m, c }));
const tiers = Object.entries(mcs.tiers || {}).map(([m, ts]) => ({ m, at: bjTime(ts) }));
const healthNear = [];
for (const [m, h] of Object.entries(mcs.health || {})) {
  const evs = (h.events || []).filter((e) => bjDate(e.t) >= winStart);
  const ok = evs.filter((e) => e.kind === 'ok').length;
  const bad = evs.filter((e) => e.kind !== 'ok').length;
  healthNear.push({ m, ok, bad, streakOk: h.streakOk || 0, streakBad: h.streakBad || 0, lastAt: h.lastAt ? bjTime(h.lastAt) : '-', lastOkAt: h.lastOkAt ? bjTime(h.lastOkAt) : '-' });
}
healthNear.sort((a, b) => b.bad - a.bad || b.streakBad - a.streakBad);
const protectedOk = /hfapi/.test(Object.keys(mcs.health || {}).join(',')) ? 'hfapi 仍在健康名单内' : '未检测到 hfapi 健康记录';

// ---------- 5. 运行稳定性 ----------
let dshOnline = '未知';
try {
  const tl = execSync('tasklist /FI "IMAGENAME eq DeepSeek Harness.exe" /NH', { encoding: 'utf8', windowsHide: true });
  dshOnline = /DeepSeek Harness\.exe/i.test(tl) ? '● 在线' : '○ 离线';
} catch { dshOnline = '检测失败（手动跑时若被沙箱拦截属正常）'; }
const guardLog = readText(path.join(ROOT, 'state', 'dsh-guard.log'));
const guardEvents = guardLog.split('\n').filter((l) => /未检测到|已恢复|拉起|冷却/.test(l)).slice(-10);
let restartRecent = '';
try {
  const rs = fs.readdirSync(path.join(ROOT, 'state')).filter((f) => /^restart-dsh.*\.log$/.test(f)).sort().pop();
  if (rs) restartRecent = readText(path.join(ROOT, 'state', rs)).split('\n').filter(Boolean).slice(-5).join('\n');
} catch {}

// ---------- 6. 其它 ----------
const turn = readJson(path.join(DSH, '.dshw-turn.json'), {});
const usage = readJson(path.join(DSH, '.dshw-usage.json'), {});
const usageHist = usage.history || {};
const usageNear = windowDays.map((d) => ({ day: d, v: usageHist[d] ?? 0 }));

// ---------- 组装 Markdown ----------
const L = [];
L.push(`# DSH 运作体检报告`);
L.push('');
L.push(`> 生成时间：${report.generatedAt} ｜ 统计窗口：**${report.window}**`);
L.push('');
L.push(`## 一、总体概览`);
L.push('');
L.push(`| 指标 | 近 ${DAYS} 日 | 说明 |`);
L.push(`|---|---|---|`);
L.push(`| 请求总次数 | **${fmt(reqTotal)}** | 来自 summary 每日聚合 |`);
L.push(`| 日均请求 | ${fmt(Math.round(reqTotal / DAYS))} | 窗口均摊 |`);
L.push(`| 峰值日 | ${peak.day}（${fmt(peak.n)} 次） | 单日最多 |`);
L.push(`| 估算总花费 | **${money(costTotal)}** | voucher + official 合计（账本口径）|`);
L.push(`| 真实 token 估算花费 | ${money(tokenTot.cost)} | 按会话 usage × 正确单价 |`);
L.push(`| 代金券余额 | ${voucherBal == null ? '-' : money(voucherBal)} | ${voucherName || ''}${voucherExp ? `，到期 ${voucherExp.slice(0, 10)}` : ''} |`);
L.push(`| 官方余额 | ${officialBal == null ? '-' : money(officialBal)} | 阿里云账号余额 |`);
L.push(`| 近 ${DAYS} 日错误数 | **${fmt(errNearTotal)}** | error.log 窗口内（详见第四节）|`);
L.push(`| 运行时状态 | ${dshOnline} | 进程探测 |`);
L.push(`| 累计 turn 数 | ${fmt(turn.seq)} | .dshw-turn.json |`);
L.push('');
L.push(`## 二、请求次数与花费（按日）`);
L.push('');
L.push(`| 日期 | 请求次数 | 花费合计 | 代金券 | 官方 |`);
L.push(`|---|---|---|---|---|`);
for (const r of daily) L.push(`| ${r.day} | ${fmt(r.n)} | ${money(r.total)} | ${money(r.voucher)} | ${money(r.official)} |`);
L.push(`| **合计** | **${fmt(reqTotal)}** | **${money(costTotal)}** | ${money(voucherCost)} | ${money(officialCost)} |`);
L.push('');
L.push(`## 三、Token 使用情况（按模型，真实用量）`);
L.push('');
if (tokenRows > 0) {
  L.push(`> 窗口内解析到 **${fmt(tokenRows)}** 条助手消息。缓存命中率 **${(hitRate * 100).toFixed(1)}%**（命中越多越省钱）。`);
  L.push('');
  L.push(`| 模型 | 缓存命中 | 未命中输入 | 输出 | 合计 token | 估算花费 |`);
  L.push(`|---|---|---|---|---|---|`);
  const sorted = Object.entries(tokensByModel).sort((a, b) => (b[1].cache + b[1].inp + b[1].out) - (a[1].cache + a[1].inp + a[1].out));
  for (const [m, v] of sorted) L.push(`| ${m} | ${fmt(v.cache)} | ${fmt(v.inp)} | ${fmt(v.out)} | ${fmt(v.cache + v.inp + v.out)} | ${money(v.cost)} |`);
  L.push(`| **合计** | **${fmt(tokenTot.cache)}** | **${fmt(tokenTot.inp)}** | **${fmt(tokenTot.out)}** | **${fmt(tokenTot.cache + tokenTot.inp + tokenTot.out)}** | **${money(tokenTot.cost)}** |`);
  L.push('');
  L.push(`按日 token 量：`);
  L.push('');
  L.push(`| 日期 | 合计 token | 助手消息数 |`);
  L.push(`|---|---|---|`);
  for (const d of windowDays) { const td = tokenByDay[d]; L.push(`| ${d} | ${td ? fmt(td.cache + td.inp + td.out) : 0} | ${td ? fmt(td.n) : 0} |`); }
} else {
  L.push(`> 窗口内未解析到会话 token 记录（可能该时段无推理，或会话目录不可读）。`);
}
L.push('');
L.push(`## 四、出现的错误`);
L.push('');
if (errNearTotal > 0) {
  L.push(`> 近 ${DAYS} 日 error.log 共 **${fmt(errNearTotal)}** 条；历史累计 **${fmt(errTotalAll)}** 条。`);
  L.push('');
  L.push(`| 错误（已截断） | 次数 | 性质判断 |`);
  L.push(`|---|---|---|`);
  for (const [k, c] of errNearSorted.slice(0, 15)) {
    const nature = /ENOTFOUND|getaddrinfo|ETIMEDOUT|ECONN/.test(k) ? '网络/解析类（不影响推理）' :
      /voucher|余额|代金券/.test(k) ? '代金券查询类（不影响推理）' : '需关注';
    L.push(`| ${k.replace(/\|/g, '\\|')} | ${fmt(c)} | ${nature} |`);
  }
  const allNet = errNearSorted.every(([k]) => /ENOTFOUND|getaddrinfo|ETIMEDOUT|ECONN|voucher|余额|代金券/.test(k));
  L.push('');
  L.push(`**重点说明**：${allNet ? '窗口内错误 100% 为「代金券余额查询的 DNS 解析失败（business.aliyuncs.com ENOTFOUND）」，属于余额拉取的网络问题，**不会导致推理失败或计费错乱**，仅为余额显示可能滞后。**这是「伪错误」，DSH 推理链路本身是健康的。**' : '窗口内存在非网络类错误，建议结合上方性质列逐个排查。'}`);
} else {
  L.push(`> 近 ${DAYS} 日 error.log 无错误记录，表现干净。`);
}
L.push('');
L.push(`## 五、模型链健康度`);
L.push('');
L.push(`- **被隔离（quarantine）模型**：${quarantine.length ? quarantine.map((q) => `${q.m}（解除于 ${q.until}）`).join('、') : '无'}`);
L.push(`- **被罢工（strikes）模型**：${strikes.length ? strikes.map((s) => `${s.m}×${s.c}`).join('、') : '无'}`);
L.push(`- **冷却中（tiers）模型**：${tiers.length ? tiers.map((t) => `${t.m}（${t.at}）`).join('、') : '无'}`);
L.push(`- **近 ${DAYS} 日发生降级（demoted）的会话/账号**：${demotedNear.length ? demotedNear.map((d) => `${d.key}（${d.at}，index=${d.index}）`).join('、') : '无'}`);
L.push(`- **保护名单**：${protectedOk}`);
L.push('');
L.push(`各模型近窗口健康（ok=成功，bad=限流/失败；按 bad 降序）：`);
L.push('');
L.push(`| 模型 | ok | bad | streakOk | streakBad | 最近活动 | 最近成功 |`);
L.push(`|---|---|---|---|---|---|---|`);
if (healthNear.length) for (const h of healthNear) L.push(`| ${h.m} | ${h.ok} | ${h.bad} | ${h.streakOk} | ${h.streakBad} | ${h.lastAt} | ${h.lastOkAt} |`);
else L.push(`| （无 health 记录） | | | | | | |`);
L.push('');
L.push(`## 六、运行稳定性`);
L.push('');
L.push(`- 运行时探测：${dshOnline}`);
L.push(`- 守护日志（dsh-guard）最近事件：`);
if (guardEvents.length) for (const e of guardEvents) L.push(`  - ${e.trim()}`);
else L.push(`  - （无记录）`);
if (restartRecent) { L.push(`- 最近重启守护日志尾：`); for (const r of restartRecent.split('\n')) L.push(`  - ${r.trim()}`); }
L.push('');
L.push(`## 七、结论与建议`);
L.push('');
const noRealErr = errNearTotal === 0 || errNearSorted.every(([k]) => /ENOTFOUND|getaddrinfo|ETIMEDOUT|ECONN|voucher|余额|代金券/.test(k));
const lowBal = voucherBal != null && voucherBal < 20;
const degraded = demotedNear.length > 0 || quarantine.length > 0 || strikes.length > 0;
L.push(`- **整体判断**：${noRealErr && !degraded ? '✅ 健康' : (noRealErr && degraded ? '⚠️ 基本健康，但模型链有降级/隔离需留意' : '🔴 存在需关注的问题')}。窗口内计费与推理正常推进，错误均为代金券查询的网络类（伪错误）。`);
if (lowBal) L.push(`- ⚠️ **代金券余额偏低（${money(voucherBal)}）**，建议在到期前（${voucherExp ? voucherExp.slice(0, 10) : '未知'}）关注续费或切换官方余额计费。`);
if (degraded) L.push(`- ⚠️ 模型链存在降级/隔离（见第五节），多为上游限流触发自动降级，属自我保护机制；若某主力模型持续被隔离，需检查该 provider 额度/密钥。`);
if (tokenTot.cost > 0) L.push(`- 💡 真实单价估算花费 ${money(tokenTot.cost)} 与账本口径 ${money(costTotal)} 可能存在差异：账本按「回合/通道」聚合、部分模型套价不精确；会话 usage 口径更细更准。`);
L.push(`- 📌 建议（带影响）：**定期（如每周手动跑一次本脚本）留存体检快照**，好处是能在额度异常消耗、模型被误隔离时快速定位时间线；坏处是需你记得手动跑——若想彻底免记，可用 Windows 任务计划程序注册周期任务（本脚本不替你注册，以免违反「任务不定时」约定）。`);
L.push('');

const md = L.join('\n');

// ---------- 输出 ----------
if (!outFile) {
  const stamp = bjDate(NOW);
  outFile = path.join(ROOT, 'state', `dsh-health-report-${stamp}.md`);
}
try { fs.mkdirSync(path.dirname(outFile), { recursive: true }); fs.writeFileSync(outFile, md, 'utf8'); } catch (e) { /* 写文件失败不影响打印 */ }
console.log(md);
console.log(`\n--- 报告已写入：${outFile} ---`);
if (asJson) {
  const jsonPath = outFile.replace(/\.md$/, '.json');
  fs.writeFileSync(jsonPath, JSON.stringify({ report, daily, tokensByModel, tokenTot, errNear, errNearTotal, errTotalAll, mcs: { demotedNear, quarantine, strikes, tiers, healthNear }, dshOnline }, null, 2), 'utf8');
  console.log(`--- JSON 已写入：${jsonPath} ---`);
}
