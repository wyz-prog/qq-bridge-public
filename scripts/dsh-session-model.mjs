#!/usr/bin/env node
/**
 * dsh-session-model.mjs —— 查看/修改 **任意 DSH 会话**当前生效的模型。
 *
 * 为什么需要它：
 *   「小吉的家」这类**不走桥接模型链**的会话（DSH 桌面里直接聊的），模型是会话级
 *   持久化的 `modelSelection.lastUsed`。一旦它锁在某个已不可用的 provider 上
 *   （2026-11-10：hfapi 停站，家会话锁在 hfapi/qwen3.8-flash），每一轮都 401，
 *   而且**不会自动降级** —— 桥接的模型链只管 QQ 会话。以前只能让用户在 UI 里手点。
 *
 * 用法：
 *   node scripts/dsh-session-model.mjs --list
 *   node scripts/dsh-session-model.mjs --session session-0bec137e-... --provider modelscope --model ZhipuAI/GLM-5.2
 *   node scripts/dsh-session-model.mjs --session <id> --provider hfapi --model qwen3.8-flash --effort low
 *   node scripts/dsh-session-model.mjs --list --json
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeApiClient, unwrap } from '../src/dsh/dsh-client.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const optOf = (n, d = '') => {
  const i = argv.indexOf(n);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d;
};

const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8'));
const dsh = cfg.dsh ?? {};
const api = new NodeApiClient(dsh.baseUrl, undefined, {
  token: dsh.authToken,
  tokenExplicit: dsh.authTokenExplicit === true,
  header: dsh.authHeader,
  prefix: dsh.authPrefix,
  allowRemote: dsh.allowRemote === true,
});

const asJson = flag('--json');
const say = (...a) => { if (!asJson) console.log(...a); };

/** session/list 的返回在不同 DSH 小版本间包了两层；桥接实测是 `{ items: [...] }`。 */
function pickSessions(res) {
  const r = res?.result ?? res;
  const list = r?.items ?? r?.sessions ?? r?.data ?? [];
  return Array.isArray(list) ? list : [];
}

/**
 * 会话对象里当前模型可能挂在多个位置，全部兜住。
 *
 * ⚠️ 顺序很关键（2026-11-15 实测纠正）：DSH 新版把会话模型放在
 *   `session.projections.values.modelSelection.lastUsed`
 * 而 `session.config` / `session.modelSelection` 这两个旧位置**根本不存在**。
 * 旧版这里先取 `s.config` 再取 `s.modelSelection`，两者都是 undefined，
 * 于是 1109 个会话全部打印成 `model=(未读到模型)` —— 看起来像「DSH 没暴露」，
 * 实际是自己读错了字段，把「她到底跑在哪个模型上」这个最关键的事实一直遮着。
 * 顶层实际只有：sessionId / updatedAt / agentAvailable / formatStatus / running / blank / cwd / projections。
 * 同理 `modelWindows` 之外的推断都别信，只信这个投影。
 */
function modelOf(s) {
  const v = s?.projections?.values ?? {};
  const c = v?.modelSelection?.lastUsed
    ?? v?.modelSelection
    ?? s?.config
    ?? s?.modelSelection?.lastUsed
    ?? s?.lastUsed
    ?? s?.model
    ?? null;
  if (!c) return null;
  if (typeof c === 'string') return { provider: '', model: c, effort: '' };
  return {
    provider: String(c.provider ?? c.providerId ?? ''),
    model: String(c.model ?? c.modelId ?? ''),
    effort: String(c.reasoningEffort ?? ''),
  };
}

async function listSessions() {
  const value = unwrap(await api.sessions.list({}), 'session.list');
  const sessions = pickSessions(value);
  const rows = sessions.map((s) => ({
    id: String(s.sessionId ?? s.id ?? ''),
    title: String(s.title ?? s.name ?? ''),
    preset: String(s.agentPreset ?? s.preset ?? ''),
    cwd: String(s.cwd ?? ''),
    updatedAt: s.updatedAt ?? s.mtime ?? null,
    ...(modelOf(s) ? { model: modelOf(s) } : {}),
  }));
  if (asJson) {
    console.log(JSON.stringify({ ok: true, count: rows.length, sessions: rows }, null, 2));
    return rows;
  }
  say(`共 ${rows.length} 个会话：`);
  for (const r of rows) {
    const m = r.model ? `${r.model.provider}/${r.model.model}${r.model.effort ? ` (${r.model.effort})` : ''}` : '(未读到模型)';
    say(`  ${r.id}\n    title=${r.title || '-'}  preset=${r.preset || '-'}  model=${m}  cwd=${r.cwd}`);
  }
  return rows;
}

async function setModel() {
  const sessionId = optOf('--session');
  const provider = optOf('--provider');
  const model = optOf('--model');
  const effort = optOf('--effort');
  if (!sessionId || !provider || !model) {
    console.error('用法：--session <id> --provider <p> --model <m> [--effort <e>]');
    process.exit(2);
  }
  const args = { sessionId, provider, model };
  if (effort) args.reasoningEffort = effort;
  // 有些中转模型不认 reasoning effort（hfapi/glm-5.3-flash 直接 model-unavailable）：
  // 带 effort 失败一次就去掉再试，和桥接 ensureChatModel 同一套口径。
  let lastError = null;
  for (const attempt of [args, { sessionId, provider, model }]) {
    try {
      // 走客户端的 sessions 门面（它已经按 DSH 的 wire 形状包好 request），
      // 不要自己 callUnary('session/selectModel', { request }) —— 实测会
      // gateway/input-invalid: wire field "request" failed boundary validation。
      unwrap(await api.sessions.selectModel(attempt), 'session.selectModel');
      const out = { ok: true, sessionId, provider, model, effort: attempt.reasoningEffort ?? null };
      console.log(asJson ? JSON.stringify(out, null, 2) : `✓ 会话 ${sessionId} 模型已切到 ${provider}/${model}${attempt.reasoningEffort ? `（effort=${attempt.reasoningEffort}）` : ''}`);
      return;
    } catch (error) {
      lastError = error;
    }
  }
  const msg = String(lastError?.message ?? lastError);
  console.error(asJson ? JSON.stringify({ ok: false, error: msg }, null, 2) : `✗ 切换失败：${msg}`);
  process.exit(1);
}

if (flag('--list')) await listSessions();
else await setModel();
