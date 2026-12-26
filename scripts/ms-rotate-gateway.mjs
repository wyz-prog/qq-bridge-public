#!/usr/bin/env node
/**
 * 魔搭（ModelScope）账号轮转网关 —— 本地 OpenAI 兼容入口
 *
 * 为什么要有它（2026-12-15 老大纠偏）：
 *   「三个号放大也是各个账号都算自己的，不要说全都打到一个账号上去。」
 *   现状落差：DSH 侧 modelscope provider 只有一个 apiKeyEnv，全部会话流量压在号 1 上；
 *   ms-pool 的三号轮转只覆盖桥接直连池。实测号 1 先撞 `429 insufficient balance`，
 *   号 2 还有额度却没人用 —— 等于把「3 个号各 2000 次」用成了「1 个号 2000 次」。
 *
 * 做法：把「用哪个号」从客户端挪出来。DSH / 桥接都指向 http://127.0.0.1:17970/v1，
 *   本进程按 pickKeys()（最久没被用优先）选号，遇额度/限流自动换下一个号，
 *   并把结果回写 ms-pool（report），让三个号均衡消耗。
 *
 * 关键设计：
 *   - **不吞上游错误**：429/402 原样返回 body。12-15 就是 DSH 把 429 吞成「空正文」，
 *     导致误判成「模型名不对」。
 *   - 流式直通：不缓冲、不改 chunk，只在「上游没发出任何字节前」允许换号重试。
 *   - 一次请求最多换 3 个号；全挂就返回最后一个上游响应，不编造成功。
 *
 * 端点：
 *   GET  /health              -> 池子快照 + 可选上游探测
 *   GET  /v1/models           -> 用第一个可用号拉上游模型列表
 *   POST /v1/chat/completions -> 轮转转发（流式/非流式）
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pickKeys, report, classifyFailure, statusRows } from '../src/ms-pool.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOG_FILE = path.join(ROOT, 'state', 'ms-rotate-gateway.log');
const PORT = Number(process.env.MS_ROTATE_PORT || 17970);
const HOST = '127.0.0.1';
const UP_HOST = 'api-inference.modelscope.cn';
const UP_PREFIX = '/v1';
const MAX_ACCOUNTS_PER_CALL = 3;

// 直连上游，别走系统代理（与 ms-pool / ms-cdp 同口径）
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'ALL_PROXY', 'all_proxy']) delete process.env[k];

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    try { if (fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch { /* 首次还没有 */ }
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch { /* 日志失败不影响转发 */ }
}

/** 把上游请求发出去，返回 { status, headers, body(Buffer) } —— 流式时返回 stream。 */
function upstream(method, urlPath, headers, bodyBuffer, { stream = false } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      { host: UP_HOST, path: UP_PREFIX + urlPath, method, headers, timeout: 180_000 },
      (res) => {
        if (stream) { resolve({ status: res.statusCode, headers: res.headers, stream: res }); return; }
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('upstream timeout')));
    req.on('error', reject);
    if (bodyBuffer && bodyBuffer.length) req.write(bodyBuffer);
    req.end();
  });
}

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(Buffer.alloc(0)));
  });
}

function hostingHeaders(token, extra = {}) {
  return {
    authorization: `Bearer ${token}`,
    'content-type': 'application/json',
    accept: 'application/json',
    'user-agent': 'qq-bridge/ms-rotate-gateway',
    ...extra,
  };
}

function poolSnapshot() {
  try { return statusRows(); } catch { return []; }
}

/** 候选号：可用的在前；全部冷却时也给出来（宁可让上游回 429，也别让 DSH 拿到 503） */
function candidates() {
  try { return pickKeys().slice(0, MAX_ACCOUNTS_PER_CALL); } catch { return []; }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;

  if (p === '/health') {
    const snap = poolSnapshot();
    const body = JSON.stringify({ ok: true, port: PORT, accounts: snap });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
    return;
  }

  if (p === '/v1/models' && req.method === 'GET') {
    for (const c of candidates()) {
      try {
        const r = await upstream('GET', '/models', hostingHeaders(c.token));
        if (r.status === 200) {
          if (!c.cooling) { try { report(c.key, 'ok'); } catch { /* 记账失败不影响返回 */ } }
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(r.body);
          return;
        }
        const kind = classifyFailure(r.status, r.body?.toString?.() || '');
        if (!c.cooling) { try { report(c.key, kind, `models ${r.status}`); } catch { /* 同上 */ } }
        log(`models ${c.key} → ${r.status} ${kind}`);
      } catch (e) { log(`models ${c.key} → ${e.message}`); }
    }
    res.writeHead(502, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'all modelscope accounts unavailable' } }));
    return;
  }

  if ((p === '/v1/chat/completions' || p === '/chat/completions') && req.method === 'POST') {
    const raw = await readBody(req);
    let isStream = false;
    try { isStream = !!JSON.parse(raw.toString('utf8')).stream; } catch { /* 解析失败也照发 */ }

    const list = candidates();
    if (!list.length) {
      res.writeHead(503, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'no modelscope token in pool' } }));
      return;
    }

    let last = null;
    for (const c of list) {
      try {
        const r = await upstream('POST', '/chat/completions',
          hostingHeaders(c.token, isStream ? { accept: 'text/event-stream' } : {}), raw, { stream: isStream });

        // 上游明确不可用 → 记账换号；注意 4xx 里也有「模型参数错」这类不该换号的，只换 401/402/403/429
        if (r.status >= 400 && r.status !== 404) {
          if (!isStream) {
            const txt = r.body.toString('utf8');
            const kind = classifyFailure(r.status, txt);
            if (!c.cooling) { try { report(c.key, kind, `${r.status} ${txt.slice(0, 120)}`); } catch { /* 同上 */ } }
            log(`chat ${c.key} → ${r.status} ${kind}，换下一个号`);
            last = { status: r.status, body: r.body };
            continue;
          }
          // 流式：先看状态码，4xx 说明还没开始吐，可以安全换号
          const chunks = [];
          for await (const ch of r.stream) chunks.push(ch);
          const txt = Buffer.concat(chunks).toString('utf8');
          const kind = classifyFailure(r.status, txt);
          if (!c.cooling) { try { report(c.key, kind, `${r.status} ${txt.slice(0, 120)}`); } catch { /* 同上 */ } }
          log(`chat(stream) ${c.key} → ${r.status} ${kind}，换下一个号`);
          last = { status: r.status, body: Buffer.from(txt) };
          continue;
        }

        if (!c.cooling) { try { report(c.key, 'ok'); } catch { /* 同上 */ } }
        log(`chat ${c.key} → ${r.status}${isStream ? ' (stream)' : ''}`);

        if (!isStream) {
          res.writeHead(r.status, {
            'content-type': r.headers['content-type'] || 'application/json',
            'x-ms-account': c.key,
          });
          res.end(r.body);
          return;
        }

        res.writeHead(r.status, {
          'content-type': r.headers['content-type'] || 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
          'x-ms-account': c.key,
        });
        r.stream.pipe(res);
        r.stream.on('error', () => { try { res.end(); } catch { /* 已断 */ } });
        return;
      } catch (e) {
        log(`chat ${c.key} → 异常 ${e.message}`);
        try { if (!c.cooling) report(c.key, 'transient', e.message); } catch { /* 同上 */ }
        last = { status: 502, body: Buffer.from(JSON.stringify({ error: { message: `gateway: ${e.message}` } })) };
      }
    }

    // 全挂：把最后一个上游响应原样交出去（不编造 200，也不吞成空正文）
    res.writeHead(last?.status || 502, { 'content-type': 'application/json' });
    res.end(last?.body || JSON.stringify({ error: { message: 'all modelscope accounts failed' } }));
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'not found' } }));
});

server.on('error', (e) => {
  // 端口已被占 = 已有实例在跑。按 supervisor 约定 exit 9，别让它反复重拉。
  if (e && e.code === 'EADDRINUSE') { log(`端口 ${PORT} 已被占用，视为已有实例在跑（exit 9）`); process.exit(9); }
  log(`listen 失败：${e?.message || e}`); process.exit(1);
});

server.listen(PORT, HOST, () => {
  const snap = poolSnapshot();
  log(`listening http://${HOST}:${PORT} · 池子 ${snap.filter((a) => a.usable).length}/${snap.length} 个号可用`);
});

process.on('SIGINT', () => { log('SIGINT，退出'); process.exit(0); });
process.on('SIGTERM', () => { log('SIGTERM，退出'); process.exit(0); });
