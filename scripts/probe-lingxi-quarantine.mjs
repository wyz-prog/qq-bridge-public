// 隔离期低频探活：只探被隔离的 192 / 153，每天一次（计划任务 10:00 触发）
// 说明：账号级隔离靠 lingxi-vault 文件命名（*.json.disabled-*）实现，桥接的取号逻辑只读 *.json，
//      因此隔离期内桥接和插件都不会碰这两个号；本脚本是唯一的低频探测入口。
// 结果只追加日志，不解封、不改账号池；恢复后需手动改回文件名并加回 enabledAccounts。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = 'https://lingxi.wps.cn';
const KSO = 'x-kso-app-name=win-lingxi-desktop; x-kso-app-version=1.3.41; x-kso-device-id=dsh-connect-lingxi-device';
const VAULT = '/home/user/.dsh/lingxi-vault/accounts';
const LOG = 'D:/qq-bridge/logs/lingxi-quarantine-probe.log';
const TARGETS = [
  ['192', 'uid-1932638239'],
  ['153', 'uid-1533178833'],
];
const MODEL = 'deepseek-v4.1-flash';

function findCookieFile(accountId) {
  const files = fs.readdirSync(VAULT);
  const hit = files.find((f) => f === `${accountId}.json`) || files.find((f) => f.startsWith(`${accountId}.json.`));
  if (!hit) return null;
  const doc = JSON.parse(fs.readFileSync(path.join(VAULT, hit), 'utf8'));
  return typeof doc?.cookie === 'string' && doc.cookie.trim() ? doc.cookie.trim() : null;
}

function headers(cookie) {
  return {
    Cookie: `${cookie.replace(/;\s*$/, '')}; ${KSO}`,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    Referer: `${BASE}/`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

async function probe(name, accountId) {
  const cookie = findCookieFile(accountId);
  if (!cookie) return { name, verdict: 'no-cookie', detail: 'vault 无该号登录态' };
  const h = headers(cookie);
  try {
    const sess = await fetch(`${BASE}/api/aioffice/v1/cowork/sessions`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({ session_type: 'cowork_client', agent_version: 2, env: { device_id: 'dsh-connect-lingxi-device', device_name: 'qq-bridge', work_space_dir: os.tmpdir() } }),
      signal: AbortSignal.timeout(20000),
    });
    const sessTxt = await sess.text();
    const sid = (() => { try { return JSON.parse(sessTxt)?.data?.session_id || ''; } catch { return ''; } })();
    if (!sess.ok || !sid) return { name, verdict: 'session-fail', detail: `http=${sess.status} ${sessTxt.slice(0, 120)}` };

    const run = await fetch(`${BASE}/api/public/v1/credits/runs`, {
      method: 'POST',
      headers: h,
      body: JSON.stringify({
        client_request_id: `${Date.now()}`,
        session_id: sid,
        model_provider: 'lingxi',
        model_id: MODEL,
        agent_input: { text: '1', files: [], file_ids: [], expect_model: MODEL, refs: [], permission_mode: 'default', current_mode: 'agent', browser_plugin_enabled: false },
      }),
      signal: AbortSignal.timeout(20000),
    });
    const runTxt = await run.text();
    const rid = (() => { try { return JSON.parse(runTxt)?.data?.run_id || ''; } catch { return ''; } })();
    if (!run.ok || !rid) return { name, verdict: 'run-fail', detail: `http=${run.status} ${runTxt.slice(0, 120)}` };

    const chat = await fetch(`${BASE}/api/public/v1/agent-runtime/chat/completions`, {
      method: 'POST',
      headers: { ...h, 'X-Client-Type': 'lingxi_claw', 'X-Client-Lang': 'zh-CN', 'X-Cc-Agent-Type': 'lingxi_claw', 'X-Request-Id': crypto.randomUUID(), 'X-Cc-Session-ID': sid, 'X-Cc-Run-ID': rid },
      body: JSON.stringify({ stream: false, model: MODEL, messages: [{ role: 'user', content: '1' }], base_llm_arguments: { max_tokens: 1 } }),
      signal: AbortSignal.timeout(30000),
    });
    const chatTxt = await chat.text();
    if (chat.ok) return { name, verdict: 'recovered', detail: 'chat 200，可人工回池' };
    return { name, verdict: chat.status === 403 ? 'still-blocked' : 'chat-fail', detail: `http=${chat.status} ${chatTxt.slice(0, 120)}` };
  } catch (err) {
    return { name, verdict: 'error', detail: String(err?.message ?? err).slice(0, 120) };
  }
}

const results = [];
for (const [name, id] of TARGETS) results.push(await probe(name, id));

fs.mkdirSync(path.dirname(LOG), { recursive: true });
const line = JSON.stringify({ at: new Date().toISOString(), results });
fs.appendFileSync(LOG, line + '\n', 'utf8');
for (const r of results) console.log(`${r.name} ${r.verdict} ${r.detail}`);
