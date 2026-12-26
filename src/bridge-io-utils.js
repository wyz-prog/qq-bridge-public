// IO 小工具（2026-12-15 第二刀从 bridge.js 的 main() 整段搬出）：路径拼装、文件时间戳、凭据定位。
// 判据同上：自成一片、闭包=自身、外部依赖只有内置模块。

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

// 搬动时发现：officeAceLocalGet 内部写的是 require('node:https')，而本仓 type=module 根本没有 require，
// 它一直抛 ReferenceError 被上层 try/catch 吞成「读不到积分」—— 果办积分实时直读从未成功过。
const require = createRequire(import.meta.url);

  // DSH 家目录：DSH_HOME 优先，否则 ~/.dsh。
  // 2026-12-19：这几个函数原来各自硬编码 os.homedir()，测试只能读本机真实数据 ——
  // 本地有 ~/.dsh 覆盖率高、CI 干净检出一律走到 catch（覆盖率为 0），覆盖率棘轮在 CI 上必跌。
  // 统一走这里，测试把 DSH_HOME 指到临时目录就能造样本、两个环境同口径。
  function dshHome() {
    const fromEnv = String(process.env.DSH_HOME || '').trim();
    return fromEnv || path.join(os.homedir(), '.dsh');
  }

  /** 文件名清洗：QQ 侧对控制字符和路径分隔符很敏感，且显示名会进对方聊天窗口。 */
  export function sanitizeSendFileName(name, fallback) {
    let s = String(name ?? '').trim();
    if (!s) s = String(fallback ?? 'file');
    s = s.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').trim();
    const ext = path.extname(s);
    const base = (path.basename(s, ext) || 'file').slice(0, 80);
    return base + ext.slice(0, 12);
  }

  /** 回读最后一行，确认指定 sessionId 的摘要真的写进去了 —— 这是删除前的最后一道闸。 */
  export function lastJsonLineMatches(file, sessionId) {
    try {
      const txt = fs.readFileSync(file, 'utf8').trimEnd();
      const idx = txt.lastIndexOf('\n');
      const last = idx < 0 ? txt : txt.slice(idx + 1);
      return JSON.parse(last)?.sessionId === sessionId;
    } catch { return false; }
  }

  export function officeAceLocalGet(port, sid) {
    return new Promise((resolve, reject) => {
      const https = require('node:https');
      const req = https.get({
        host: '127.0.0.1', port, path: '/api/subscription/current', rejectUnauthorized: false,
        headers: { Cookie: `oc_sid=${sid}`, Accept: 'application/json' },
        timeout: 8000,
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { text += c; });
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`http=${res.statusCode}`));
          try { resolve(JSON.parse(text)); } catch { reject(new Error('bad json')); }
        });
      });
      req.on('timeout', () => { req.destroy(new Error('timeout')); });
      req.on('error', reject);
    });
  }

  export function newestBackupMtime(dir, prefix) {
    let newest = 0;
    let names = [];
    try { names = fs.readdirSync(dir); } catch { return 0; }
    for (const n of names) {
      if (!n.startsWith(prefix) || !n.endsWith('.zip')) continue;
      try { newest = Math.max(newest, fs.statSync(path.join(dir, n)).mtimeMs); } catch { /* 读不到就跳过 */ }
    }
    return newest;
  }

  /**
   * 追加一行 JSON 到 jsonl（先 mkdir，单次 writeFileSync 追加：文件小，操作系统
   * 对单条 append 足够原子；真正要防的是「摘要没落盘就删原始会话」，所以下一步
   * 还有一个**回读校验**兜底）。
   */
  export function appendJsonLine(file, obj) {
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); } catch {}
    fs.appendFileSync(file, JSON.stringify(obj) + '\n', { encoding: 'utf8' });
  }

  // ══ qoder 积分（2026-11-15）════════════════════════════════════════════
  // 上游用法：PAT 不能直接打 `/sash/api/v2/me/usage`（裸 pt- 一律 401 TOKEN_EXPIRE），
  // 但可以走 `POST {openapi}/api/v1/jobToken/exchange` 用 PAT 换一枚 jt- 令牌，
  // 再 `Authorization: Bearer jt-…` 读 usage —— 这正是 dsh-connect-qoder 的
  // `refreshSashToken` + `jobTokenGet` 两步（国内区域不用设备风控头）。
  // 本机实测 2026-11-15：exchange 200 → usage 200，
  // userQuota.remaining 279 + addOnQuota.remaining 200 = 479，与插件面板一致。
  // 上游取不到时退回插件落盘的签到批次（~/.dsh/.qoder-pool.*.json），
  // 至少还能报「签到积分 N」而不是一句「无积分接口」。
  export function qoderStateDirs() {
    const home = dshHome();
    return { home };
  }

  // 2026-11-28：候选顺序 = selected.json 显式选中的号优先，其余按 savedAtMs 新→旧。
  // 旧版只取「最新保存」的单号：最新的 153/193 两号 chat 403 PermissionDenied
  // （建会话仍 200，不是掉线），老号 992 反而正常——探针永远撞在坏号上，
  // 一次 403 就把整厂隔离 24h。改成按序试，chat 通的那个才算数。
  export function lingxiCookieCandidates() {
    const home = dshHome();
    const dir = path.join(home, 'lingxi-vault', 'accounts');
    let selected = '';
    try {
      const sel = JSON.parse(fs.readFileSync(path.join(home, 'lingxi-vault', 'selected.json'), 'utf8'));
      selected = typeof sel?.accountId === 'string' ? sel.accountId.trim() : '';
    } catch { /* 没选过就按 savedAtMs 排 */ }
    let files = [];
    try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')); } catch { return []; }
    const list = [];
    for (const f of files) {
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        const cookie = typeof doc?.cookie === 'string' ? doc.cookie.trim() : '';
        if (!cookie) continue;
        const id = typeof doc?.accountId === 'string' && doc.accountId.trim() ? doc.accountId.trim() : f.replace(/\.json$/, '');
        list.push({ id, cookie, at: Number(doc?.savedAtMs) || 0 });
      } catch { /* 单份坏文件不影响其它账号 */ }
    }
    list.sort((a, b) => {
      const sa = a.id === selected ? 1 : 0;
      const sb = b.id === selected ? 1 : 0;
      if (sa !== sb) return sb - sa;
      return b.at - a.at;
    });
    return list;
  }

  // ══ officeace 果办直连（2026-11-15）════════════════════════════════════════
  // 果办的凭证不在 .credentials.yaml 里：dsh-huawei-connect 从 Windows 凭据管理器读出
  // providerState 后，把模型网关地址与 Basic 凭据落到 accounts.json（pluginHome）。
  // 杂活链网关/探针要直接打它，只能读这份副本：Basic(appKey:appSecret) + {base}/chat/completions。
  // 为什么不走 DSH 自己的 /v1：那里只解析 router 组合（实测 /v1/models 只回 loomy-*，裸模型名 503）；
  // 为什么不走 huawei-connect 的 shim：它监听随机端口、Bearer 是进程内随机 secret，外进程拿不到。
  export function officeAceEndpoint() {
    const home = dshHome();
    const file = path.join(home, '.huawei-connect', 'accounts.json');
    let doc = null;
    try { doc = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
    const accounts = doc && typeof doc.accounts === 'object' && doc.accounts ? doc.accounts : {};
    for (const key of Object.keys(accounts)) {
      const acc = accounts[key];
      if (!acc || acc.platform !== 'officeace') continue;
      const gw = acc.officeAce && acc.officeAce.gateway ? acc.officeAce.gateway : null;
      const base = String(gw?.base || '').replace(/\/+$/, '');
      const appKey = String(gw?.appKey || '');
      const appSecret = String(gw?.appSecret || '');
      if (!base || !appKey || !appSecret) continue;
      return {
        url: `${base}/chat/completions`,
        basicAuth: Buffer.from(`${appKey}:${appSecret}`).toString('base64'),
      };
    }
    return null;
  }

  /** 找会话数据文件的最后写入时间（找不到返回 0）。DSH 新版一个会话一个目录。 */
  export function sessionFileMtime(sessionId) {
    if (!sessionId) return 0;
    const root = path.join(dshHome(), 'sessions');
    let dirs = [];
    try { dirs = fs.readdirSync(root); } catch { return 0; }
    for (const dir of dirs) {
      const candidates = [
        path.join(root, dir, sessionId, 'session.v4.jsonl.zstd'),
        path.join(root, dir, `${sessionId}.jsonl`)
      ];
      for (const file of candidates) {
        try { return fs.statSync(file).mtimeMs; } catch { /* 换下一个 */ }
      }
    }
    return 0;
  }

  /**
   * 回收「桥接自己建、但已经没人用」的会话（2026-11-05）。
   *
   * 与 sweepOrphanMachineSessions 的分工：
   *   · 那个按 **cwd** 判（state/agents 下所有会话），6 小时起步，专治历史存量；
   *   · 这个按 **登记册** 判（state.bridgeSessions，只含桥接亲手建的），30 分钟起步，
   *     专治「刚刚被换掉、还挂在列表里」的新鲜垃圾 —— 老大说的「没有及时清理」就是这种。
   * 之所以敢把门槛压到 30 分钟：判据不是猜的，是「建的时候我亲手记的 + 现在没有映射 +
   * 文件 10 分钟没动」。GUI 里手开的会话根本不在册，永远扫不到。
   */
  /**
   * 当前 workspace.json 里登记过的会话 id 集合（读不到返回 null）。
   *
   * 为什么需要：archiveSession 只对「在工作区列表里」的会话生效。不在册的会话调用归档
   * 会返回成功但什么都不做 —— 既报假成功，又白占 sweepLimit 名额，把真正能收的旧会话
   * 挤到下一轮（2026-11-29 实测：日志写「已归档」，台账一条没多）。
   */
  export function workspaceRegisteredSessionIds() {
    try {
      const wsFile = path.join(dshHome(), 'storages', 'workspace.json');
      const raw = JSON.parse(fs.readFileSync(wsFile, 'utf8'));
      const workspaces = raw?.tables?.workspaces && typeof raw.tables.workspaces === 'object' ? raw.tables.workspaces : {};
      const ids = new Set();
      for (const ws of Object.values(workspaces)) {
        if (!ws || !Array.isArray(ws.sessionIds)) continue;
        for (const sid of ws.sessionIds) if (sid) ids.add(String(sid));
      }
      return ids;
    } catch {
      return null; // 读不到就不做这层过滤，宁可照旧尝试，也不能让清扫整段停摆
    }
  }

  // 凭据优先读环境变量，其次读 DSH 的凭据库（桥接自己不写这个文件，只读）。
  export function readCredential(keyEnv) {
    const fromEnv = String(process.env[keyEnv] || '').trim();
    if (fromEnv) return fromEnv;
    try {
      const file = path.join(dshHome(), '.credentials.yaml');
      const txt = fs.readFileSync(file, 'utf8');
      const m = txt.match(new RegExp(`^\\s*${keyEnv}:\\s*(.+)$`, 'm'));
      if (!m) return '';
      return m[1].trim().replace(/^['"]|['"]$/g, '');
    } catch {
      return '';
    }
  }

  export function ofmGatewayKey() {
    const fromEnv = String(process.env.DSH_OPENAI_GATEWAY_API_KEY ?? '').trim();
    if (fromEnv !== '') return fromEnv;
    try {
      const file = path.join(dshHome(), 'openai-gateway', 'api-key');
      return String(fs.readFileSync(file, 'utf8')).trim();
    } catch {
      return '';
    }
  }

  export function listDshSessionDirs() {
    const candidates = [
      path.join(dshHome(), 'storages', 'session_projcache', 'sessions'),
      path.join(dshHome(), 'sessions'),
    ];
    return candidates.filter((d) => {
      try { return fs.statSync(d).isDirectory(); } catch { return false; }
    });
  }

  /** 物理删除一条黑话会话（投影 + 原始目录）；摘要必须**先**由调用方入库并校验。 */
  export function deleteSlangSessionFiles(sessionId, file) {
    try { if (file) fs.unlinkSync(file); } catch {}
    const rawDir = path.join(dshHome(), 'sessions', '--D-qq-bridge-state-slang-agent--', sessionId.replace(/^session-/, ''));
    try { fs.rmSync(rawDir, { recursive: true, force: true }); } catch {}
  }
