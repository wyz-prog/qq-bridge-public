#!/usr/bin/env node
// loomy 账号池体检（2026-11-20）
// 背景：私聊 503「all models unavailable / no_healthy_supplier」的真因常是三号同一时刻都冷却或会话失效，
// 光看桥接日志只能事后发现。本脚本直接读 DSH 的 /router/api/status，把三个号的状态拉平成一行结论。
//
// 用法：node scripts/loomy-health.mjs [--json]
// 退出码：0=三号都可用  3=部分降级（有号冷却/异常）  6=全池不可用（该报警）  4=状态接口连不上
import fs from "node:fs";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const CONFIG = new URL("../config.json", import.meta.url);

function readBaseUrl() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG, "utf8")).dsh?.baseUrl || "";
  } catch {
    return "";
  }
}

const base = readBaseUrl();

/**
 * --direct：绕开 DSH 治理面，按官方端点直接探三个号（2026-12-17）。
 * 起因：0.3 之后外部进程拿不到 /router/api/status，脚本一律报「状态接口不可达」，
 * 于是「Loomy 还能不能用」这件事根本判不出来（旧端口 59373 已废）。
 * 只读凭据库里的 session，不打印原文；默认只拉积分（0 消耗），加 --chat 才各打一次最小对话（每号 1 积分）。
 */
async function directHealth() {
  const creds = '/home/user/.dsh/profiles/desktop/data/auths/credentials.sqlite';
  const pyCode = [
    'import sqlite3,json',
    `c=sqlite3.connect(r'${creds}')`,
    'out=[]',
    "for u,d in c.execute(\"select uid,data from credentials where supplier='loomy'\"):",
    '  try:',
    '    k=json.loads(d).get("apiKey")',
    '    if k: out.append({"uid":u,"key":k})',
    '  except Exception: pass',
    'print(json.dumps(out))',
  ].join('\n');
  const runPy = (code) => {
    let last = null;
    for (const exe of ['python3', 'py', 'python']) {
      try { return execFileSync(exe, ['-c', code], { encoding: 'utf8', timeout: 10000 }); }
      catch (e) { last = e; }
    }
    throw last;
  };

  let list = [];
  try { list = JSON.parse(runPy(pyCode)); } catch (e) { console.log(`[loomy-health] 读凭据库失败：${e?.message ?? e}`); return 4; }
  list = list.filter((a) => String(a.uid).startsWith('key-'));
  if (!list.length) { console.log('[loomy-health] 凭据库里没有 key-1/2/3'); return 4; }

  const wantChat = process.argv.includes('--chat');
  const rows = [];
  for (const a of list) {
    const row = { uid: a.uid, points: null, chat: wantChat ? null : 'skip' };
    try {
      const res = await fetch('https://loomyad.xunfei.cn/api/v1/points/records?pageNo=1&pageSize=1&recordType=all', {
        headers: { token: a.key, Accept: 'application/json' }, signal: AbortSignal.timeout(12000),
      });
      const j = await res.json().catch(() => null);
      if (res.ok && j?.code === '000000') {
        const d = j?.data ?? j?.result ?? {};
        row.points = d.availableBalance ?? d.balance ?? null;
      } else {
        row.points = `err(${res.status}/${j?.code ?? '?'})`;
      }
    } catch (e) { row.points = `err(${e?.name ?? 'x'})`; }

    if (wantChat) {
      const headers = {
        'Content-Type': 'application/json',
        authorization: `Bearer ${a.key}`,
        'loomy-version': '0.9.36',
        chatid: `chat-${crypto.randomUUID()}`,
        msgid: `msg-${crypto.randomUUID()}`,
        invokeorigin: 'user',
        traceparent: `00-${crypto.randomBytes(16).toString('hex')}-${crypto.randomBytes(8).toString('hex')}-01`,
      };
      try {
        const res = await fetch('https://loomyad.xunfei.cn/api/v1/chat/completions', {
          method: 'POST', headers, signal: AbortSignal.timeout(45000),
          // 必须走流式：实测 key-2 这个号非流式一律 429「模型服务当前繁忙」，
          // 换什么模型都一样，流式立刻 200（2026-12-17）。生产插件本来只用流式。
          body: JSON.stringify({ model: 'deepseek-v4-flash-0731', max_tokens: 8, messages: [{ role: 'user', content: '收到' }], stream: true, stream_options: { include_usage: true } }),
        });
        const text = await res.text();
        row.chat = res.ok ? `ok(${text.slice(0, 40).replace(/\s+/g, ' ')}…)` : `http-${res.status}`;
      } catch (e) { row.chat = `err(${e?.name ?? 'x'})`; }
    }
    rows.push(row);
  }

  const bad = (r) => String(r.points).startsWith('err') || (r.chat && r.chat !== 'skip' && !String(r.chat).startsWith('ok'));
  const dead = rows.filter(bad).length;
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ at: new Date().toISOString(), mode: 'direct', rows }, null, 2));
  } else {
    console.log(`[loomy-health·direct] ${new Date().toLocaleString('zh-CN', { hour12: false })}`);
    for (const r of rows) console.log(`  ${String(r.uid).padEnd(7)} 积分=${String(r.points).padEnd(12)} 对话=${r.chat}`);
  }
  if (dead === rows.length) { console.log('[loomy-health] 三号全不可用（token 过期或上游封禁）→ 需重新登录任一客户端续 session'); return 6; }
  if (dead) { console.log(`[loomy-health] 部分降级：${rows.filter(bad).map((r) => r.uid).join('、')} 不可用`); return 3; }
  console.log('[loomy-health] 三号全部可用');
  return 0;
}

if (process.argv.includes('--direct')) {
  process.exit(await directHealth());
}
if (!base) {
  console.log("[loomy-health] 读不到 config.json 里的 dsh.baseUrl");
  process.exit(4);
}

let data;
try {
  const res = await fetch(`${base}/router/api/status`, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  data = await res.json();
} catch (error) {
  console.log(`[loomy-health] 状态接口不可达（${base}）：${error?.message ?? error}`);
  process.exit(4);
}

const accounts = (data.accounts ?? []).filter((a) => a.supplier === "loomy");
if (!accounts.length) {
  console.log("[loomy-health] 状态接口里没有 loomy 账号（检查插件是否加载）");
  process.exit(3);
}

// 三个真正的面板号（key-1/2/3）；local-session 是本机客户端登录态，不是号。
// 每次健康检查顺带把 last-hit 的真实命中 uid 记进 loomy-hits.jsonl，供 loomy-rotation 统计轮转。
const KEY_UIDS = ["key-1", "key-2", "key-3"];
try {
  const hitRes = await fetch(`${base}/router/api/last-hit`, { signal: AbortSignal.timeout(5000) });
  if (hitRes.ok) {
    const hd = await hitRes.json();
    const hit = hd?.hit;
    if (hit?.uid) {
      const day = new Date().toLocaleDateString("sv-SE");
      const line = JSON.stringify({ at: new Date().toISOString(), day, uid: hit.uid, account: hit.account || "", model: hit.model || "", requested: hit.requested || "", ok: hit.ok !== false }) + "\n";
      fs.appendFileSync(new URL("../state/loomy-hits.jsonl", import.meta.url), line, "utf8");
    }
  }
} catch { /* 观测失败不影响健康判定 */ }
const keyAccounts = accounts.filter((a) => KEY_UIDS.includes(a.uid));

const bad = (a) => a.cooling === true || (a.state ?? "ok") !== "ok";
const cooling = accounts.filter(bad);

const verdict = cooling.length === accounts.length ? "down" : cooling.length ? "degraded" : "ok";
if (process.argv.includes("--json")) {
  console.log(JSON.stringify({ at: new Date().toISOString(), accounts, keyCount: keyAccounts.length, verdict }, null, 2));
} else {
  const stamp = new Date().toLocaleString("zh-CN", { hour12: false });
  console.log(`[loomy-health] ${stamp}  面板号 ${keyAccounts.length} 个（另有 local-session 本机登录态，不计）`);
  for (const a of accounts) {
    const tag = a.uid === "local-session" ? " [登录态]" : "";
    const flag = bad(a) ? (a.cooling ? "冷却" : a.state) : "可用";
    console.log(`  ${String(a.uid).padEnd(14)} ${String(a.nickname ?? "").padEnd(18)} ${flag.padEnd(6)} err=${a.err_count ?? 0}${tag}  ${a.message ?? ""}`);
  }
}

if (cooling.length === accounts.length) {
  console.log(`[loomy-health] 全池不可用：${accounts.length} 个号全部冷却/异常 → 私聊会直接 503 no_healthy_supplier，需要手动恢复或等冷却结束`);
  process.exit(6);
}
if (cooling.length) {
  console.log(`[loomy-health] 部分降级：${cooling.map((a) => a.uid).join("、")} 不可用，剩余 ${accounts.length - cooling.length} 个还能接`);
  process.exit(3);
}
console.log("[loomy-health] 三个号都可用");
process.exit(0);

