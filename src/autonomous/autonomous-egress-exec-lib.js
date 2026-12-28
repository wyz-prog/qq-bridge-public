// A2 外发执行器（2026-12-06）：publish / comment / dm / upload。
//
// 口径：
//   · 不再做事前审批；外发前一律过 egress guard（内容检查 + 审计 + 急停）。
//   · 走 OneBot 对应接口：
//       dm      → send_private_msg
//       upload  → upload_private_file / upload_group_file
//       publish → send_qzone_msg（QQ 空间说说）
//       comment → comment_qzone（QQ 空间评论）
//   · 平台没有对应接口时 fail-closed，明确报“不支持”，绝不假装成功：
//       标准 OneBot v11 / generic provider 没有 Qzone 接口 → publish/comment 直接拒。
//   · 能撤回的接 recall 窗口：dm 的 message_id、publish 的 tid 都记账；
//     upload 的 OneBot 返回通常只有 file_id，没有可撤回消息 id，就不假装有。
//
// 本模块只被 A2Runner（runEgressOnce）使用；不碰 bridge.js 的实时发送链路。

import fs from 'node:fs';
import path from 'node:path';
import { guardEgress, openRecallWindow, scanEgressText, writeEgressAudit } from '../egress-guard-lib.js';
import { resolveOneBotAuth, resolveProvider } from '../onebot-provider.js';

export const EGRESS_ACTIONS = Object.freeze(['publish', 'comment', 'dm', 'upload', 'group_message']);

const DEFAULT_ALLOW_EXT = Object.freeze([
  '.txt', '.md', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp3', '.mp4', '.zip'
]);
const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']);
const TEXT_EXT = new Set(['.txt', '.md', '.csv', '.log', '.html', '.xml']);
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TEXT_SCAN_BYTES = 256 * 1024;

function sanitizeName(name, fallback) {
  let s = String(name ?? '').trim() || String(fallback ?? 'file');
  s = s.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/^\.+/, '').trim();
  const ext = path.extname(s);
  const base = (path.basename(s, ext) || 'file').slice(0, 80);
  return base + ext.slice(0, 12);
}

function allowedExts(cfg) {
  const raw = cfg?.autonomous?.egress?.uploadAllowExt;
  if (Array.isArray(raw) && raw.length) {
    return raw.map((x) => String(x).toLowerCase()).map((x) => (x.startsWith('.') ? x : `.${x}`));
  }
  return [...DEFAULT_ALLOW_EXT];
}

function inspectFile(file, cfg) {
  let st;
  try { st = fs.statSync(file); } catch { throw new Error('文件不存在或不可读'); }
  if (!st.isFile()) throw new Error('不是一个普通文件');
  if (st.size <= 0) throw new Error('文件是空的（0 字节）');
  const maxBytes = Number(cfg?.socialV2?.file?.maxBytes) > 0
    ? Number(cfg.socialV2.file.maxBytes)
    : MAX_FILE_BYTES;
  if (st.size > maxBytes) throw new Error(`文件太大：${st.size} 字节，上限 ${maxBytes}`);
  const ext = path.extname(file).toLowerCase();
  const exts = allowedExts(cfg);
  if (exts.length && !exts.includes(ext)) {
    throw new Error(`不允许上传的文件类型「${ext || '无扩展名'}」（autonomous.egress.uploadAllowExt：${exts.join(' ')}）`);
  }
  return { size: st.size, ext, name: path.basename(file) };
}

function unsupportedAudit(stateDir, cfg, { action, target, reason }) {
  try {
    writeEgressAudit(stateDir, {
      at: Date.now(), who: '小吉', target: String(target ?? ''), channel: 'qzone', action,
      verdict: 'block', reason: `unsupported: ${reason}`,
      hits: [{ kind: '平台能力', detail: reason }],
      summary: '', hash: '', charsIn: 0, charsOut: 0, attachments: []
    }, { cfg });
  } catch { /* 审计失败不改变“不支持”的结论 */ }
}

function unsupportedError(action, reason) {
  const e = new Error(`平台不支持 ${action}：${reason}`);
  e.code = 'UNSUPPORTED';
  return e;
}

/**
 * 生成外发执行器表。闭包里带 cfg/stateDir，executeAction 调执行器时不必再传。
 * @param {object} p
 * @param {object} p.cfg
 * @param {string} p.stateDir
 * @param {object} [p.auth]    测试/自定义连接：{baseUrl, token}
 * @param {Function} [p.fetchImpl]
 */
export function createEgressExecutors({ cfg = {}, stateDir, auth = null, fetchImpl = fetch } = {}) {
  const provider = resolveProvider(cfg);
  const qzoneSupported = provider === 'snowluma';
  let cachedAuth = auth;

  async function getAuth() {
    if (cachedAuth && cachedAuth.baseUrl) return cachedAuth;
    const a = await resolveOneBotAuth({ cfg });
    if (!a?.ok || !a.baseUrl) throw new Error(`OneBot 连接不可用：${a?.error || '未发现可用的 HTTP 端点'}`);
    cachedAuth = a;
    return a;
  }

  async function callAction(name, params) {
    const a = await getAuth();
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 20000);
    try {
      const res = await fetchImpl(`${String(a.baseUrl).replace(/\/+$/, '')}/${name}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(a.token ? { authorization: `Bearer ${a.token}` } : {})
        },
        body: JSON.stringify(params),
        signal: ctrl.signal
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
        const detail = body.wording || body.message || body.retcode || `HTTP ${res.status}`;
        throw new Error(`OneBot ${name} 失败：${detail}`);
      }
      return body.data ?? {};
    } finally {
      clearTimeout(timer);
    }
  }

  function openRecall(messageId, target, channel, at = Date.now()) {
    if (messageId === undefined || messageId === null || messageId === '') return;
    try {
      openRecallWindow(stateDir, { messageId: String(messageId), target: String(target), channel, at }, { cfg });
    } catch { /* 记账失败不影响已经发出的消息 */ }
  }

  return {
    async dm({ intent = {} } = {}) {
      const to = String(intent.to ?? intent.target ?? '').replace(/^private:/i, '').trim();
      if (!/^\d{5,12}$/.test(to)) throw new Error(`dm 目标不是有效 QQ 号：${to || '(空)'}`);
      const text = String(intent.content ?? '').trim();
      if (!text) throw new Error('dm 缺少正文');

      const g = guardEgress(stateDir, {
        text, who: '小吉', target: to, channel: 'qq', action: 'dm', cfg
      });
      if (!g.ok) throw new Error(`出口检查拦截：${g.reason || 'blocked'}`);

      const data = await callAction('send_private_msg', {
        user_id: Number(to),
        message: [{ type: 'text', data: { text: g.text } }]
      });
      const mid = data?.message_id ?? data?.messageId ?? null;
      openRecall(mid, to, 'qq');
      return { target: to, meta: { action: 'dm', messageId: mid == null ? null : String(mid) } };
    },

    // 2026-12-08 对外社交：在群里说一句话。与 dm 同一条出口检查，可撤回窗口一样记账。
    // 不可逆外发 → 谁能调到这里由上层 social gate + 策略层双重把关，这里只负责发。
    async group_message({ intent = {} } = {}) {
      const to = String(intent.to ?? intent.target ?? '').replace(/^group:/i, '').trim();
      if (!/^\d{5,12}$/.test(to)) throw new Error(`群发言目标不是有效群号：${to || '(空)'}`);
      const text = String(intent.content ?? '').trim();
      if (!text) throw new Error('群发言缺少正文');

      const g = guardEgress(stateDir, {
        text, who: '小吉', target: to, channel: 'qq', action: 'group_message', cfg
      });
      if (!g.ok) throw new Error(`出口检查拦截：${g.reason || 'blocked'}`);

      const data = await callAction('send_group_msg', {
        group_id: Number(to),
        message: [{ type: 'text', data: { text: g.text } }]
      });
      const mid = data?.message_id ?? data?.messageId ?? null;
      openRecall(mid, to, 'qq');
      return { target: to, meta: { action: 'group_message', messageId: mid == null ? null : String(mid) } };
    },

    async upload({ intent = {} } = {}) {
      const file = String(intent.target ?? '').trim();
      if (!file) throw new Error('upload 缺少文件路径');
      const toRaw = String(intent.to ?? '').trim();
      const isGroup = /^group:/i.test(toRaw) || String(intent.channel ?? '').toLowerCase() === 'group';
      const to = toRaw.replace(/^(private|group):/i, '').trim();
      if (!/^\d{5,12}$/.test(to)) throw new Error(`upload 目标不是有效 QQ 号/群号：${to || '(空)'}`);

      const info = inspectFile(file, cfg);
      const name = sanitizeName(intent.fileName ?? info.name, info.name);
      const isImage = IMAGE_EXT.has(info.ext);

      let attachments;
      if (isImage) {
        // 图片不能像文本一样局部打码：必须有 OCR 文本，否则整张拦。
        attachments = [{ kind: 'image', source: 'upload', name, ocrText: String(intent.ocrText ?? '') }];
      } else {
        attachments = [{ kind: 'file', name }];
        if (TEXT_EXT.has(info.ext)) {
          // 文本文件先读内容过一遍出口检查；命中就不发，避免把密钥/聊天记录当附件传出去。
          const body = fs.readFileSync(file, 'utf8').slice(0, MAX_TEXT_SCAN_BYTES);
          const scan = scanEgressText(body, { cfg });
          if (scan.blocked || scan.changed) {
            throw new Error(`文件内容含隐私，已拦下：${scan.reason || '需要打码'}`);
          }
        }
      }

      const g = guardEgress(stateDir, {
        text: '', attachments, who: '小吉', target: to, channel: 'qq', action: 'upload', cfg
      });
      if (!g.ok) throw new Error(`出口检查拦截：${g.reason || 'blocked'}`);

      const data = isGroup
        ? await callAction('upload_group_file', { group_id: Number(to), file, name })
        : await callAction('upload_private_file', { user_id: Number(to), file, name });
      const mid = data?.message_id ?? data?.messageId ?? null;
      openRecall(mid, to, 'qq');
      return {
        target: file,
        meta: {
          action: 'upload', to, group: isGroup, fileId: data?.file_id ?? null,
          messageId: mid == null ? null : String(mid), size: info.size
        }
      };
    },

    async publish({ intent = {} } = {}) {
      if (!qzoneSupported) {
        const reason = `当前 provider=${provider} 没有 QQ 空间接口（标准 OneBot v11 不支持 send_qzone_msg）`;
        unsupportedAudit(stateDir, cfg, { action: 'publish', target: 'qzone', reason });
        throw unsupportedError('publish', reason);
      }
      const text = String(intent.content ?? '').trim();
      if (!text) throw new Error('publish 缺少正文');

      const rawRight = intent.ugcRight ?? intent.ugc_right ?? cfg?.autonomous?.egress?.publishUgcRight ?? 4;
      const ugcRight = Number(rawRight);
      if (![1, 4, 16, 64, 128].includes(ugcRight)) {
        throw new Error(`publish 的 ugc_right 非法：${rawRight}（只允许 1/4/16/64/128）`);
      }
      const targetUins = Array.isArray(intent.targetUins) ? intent.targetUins.map(Number).filter(Number.isFinite)
        : (Array.isArray(intent.target_uins) ? intent.target_uins.map(Number).filter(Number.isFinite) : []);
      if ((ugcRight === 16 || ugcRight === 128) && !targetUins.length) {
        throw new Error('publish 选 16/128 时必须提供 target_uins，否则拒绝发布（fail-closed）');
      }

      const g = guardEgress(stateDir, {
        text, who: '小吉', target: 'qzone', channel: 'qzone', action: 'publish', cfg
      });
      if (!g.ok) throw new Error(`出口检查拦截：${g.reason || 'blocked'}`);

      const params = { content: g.text, ugc_right: ugcRight };
      if (targetUins.length) params.target_uins = targetUins;
      const data = await callAction('send_qzone_msg', params);
      const tid = data?.tid ?? null;
      openRecall(tid, 'qzone', 'qzone');
      return { target: 'qzone', meta: { action: 'publish', tid: tid == null ? null : String(tid), ugcRight } };
    },

    async comment({ intent = {} } = {}) {
      if (!qzoneSupported) {
        const reason = `当前 provider=${provider} 没有 QQ 空间接口（标准 OneBot v11 不支持 comment_qzone）`;
        unsupportedAudit(stateDir, cfg, { action: 'comment', target: String(intent.tid ?? ''), reason });
        throw unsupportedError('comment', reason);
      }
      const tid = String(intent.tid ?? intent.target ?? '').trim();
      const targetUin = String(intent.targetUin ?? intent.to ?? '').replace(/^private:/i, '').trim();
      const text = String(intent.content ?? '').trim();
      if (!tid) throw new Error('comment 缺少说说 tid');
      if (!/^\d{5,12}$/.test(targetUin)) throw new Error(`comment 目标作者不是有效 QQ 号：${targetUin || '(空)'}`);
      if (!text) throw new Error('comment 缺少正文');

      const g = guardEgress(stateDir, {
        text, who: '小吉', target: tid, channel: 'qzone', action: 'comment', cfg
      });
      if (!g.ok) throw new Error(`出口检查拦截：${g.reason || 'blocked'}`);

      const params = { tid, target_uin: Number(targetUin), content: g.text };
      if (intent.commentId != null) params.comment_id = String(intent.commentId);
      if (intent.commentUin != null) params.comment_uin = Number(intent.commentUin);
      const data = await callAction('comment_qzone', params);
      // 自己空间评论没有稳定的一键删除接口，不假装有撤回窗口；comment_id 只回给调用方。
      return { target: tid, meta: { action: 'comment', commentId: data?.comment_id ?? null } };
    }
  };
}

/** 动作是否在这个执行器表里。用于 A2Runner 选路与 fail-closed 判定。 */
export function isEgressAction(action) {
  return EGRESS_ACTIONS.includes(String(action ?? ''));
}
