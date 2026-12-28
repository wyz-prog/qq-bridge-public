// QQ 自带系统表情（小黄脸 / 超级表情 / QQ 黄脸 等）的权威清单与「文本标记 → OneBot face 段」互转。
//
// 为什么需要这份数据：
//   QQ 的经典小黄脸在 OneBot 里是 `{type:'face', data:{id}}` 段，id 是 QQ 内部的 q_sid
//   （两位或三位的数字，例如 14=微笑、1=撇嘴）。桥接以前**只做单向**：收到时压成 `[表情14]`
//   这种谁也看不懂的数字串，**发送时根本不构造 face 段**，只能发纯文本。于是 AI 在 QQ 上
//   永远只能用 Unicode emoji（😊）假装自己有表情。
//
// 数据来源：SnowLuma 的 `fetch_sys_faces`（QQ 官方 qua 系统表情接口），不做任何记忆式硬编码。
//   实测返回 packs：超级表情 59 / 小黄脸表情 148 / 隐藏表情 6 / emoji 表情 68 / QQ黄脸 75 /
//   汪汪 10 / 喜花妮 10 / 企鹅 10 / 噗噗星人 10 / MagicFace 2。
//   其中 **emoji 表情包的 q_sid 是 emoji 字符本身**（如 "😊"），不是数字 id，进不了 face 段，
//   直接丢弃 —— Unicode emoji 本来就能当普通文本发，不需要走 face 段。
//
// 安全边界：
//   · 表情名来自远端数据，会进入模型上下文 ⇒ 一律 sanitize（压控制字符、限长），
//     防止一条表情带的换行伪造出新的提示词段落。
//   · 出站时 **id 只能来自本表**（纯数字白名单），模型无法借 face 段夹带其它段类型。
//   · 标记未被识别时**原样保留为文本**（绝不吞掉内容），超限时把多余标记降级为文本。

import fs from 'node:fs';
import path from 'node:path';

// 同名表情在不同包里重复出现时（如“微笑”同时存在于小黄脸与超级表情），
// 谁占用短名由这里决定：越靠前越优先。**小黄脸必须第一** —— 它是 QQ 最通用的经典小表情，
// face 段兼容性最好；超级表情虽然更花哨，但部分客户端/网关需要动画段支持。
const PACK_PRIORITY = [
  '小黄脸表情',
  '超级表情',
  'QQ黄脸',
  '隐藏表情',
  'MagicFace',
  '汪汪',
  '喜花妮',
  '企鹅',
  '噗噗星人'
];

export const EMPTY_FACE_TABLE = { faces: [], byId: new Map(), byName: new Map(), aliases: new Map(), loadedAt: 0, source: '' };

// ── 清洗 ────────────────────────────────────────────────────────────────────
// q_des 形如 "/微笑"、"[微笑]" 或带表情文案；统一压掉引导符号与控制字符。
export function normalizeFaceName(raw, max = 24) {
  const s = String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/^[/\s【\[]+/u, '')
    .replace(/[\s】\]]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
  return s ? s.slice(0, max) : '';
}

function packRank(name) {
  const idx = PACK_PRIORITY.indexOf(String(name ?? '').trim());
  return idx < 0 ? PACK_PRIORITY.length : idx;
}

// ── 建表 ────────────────────────────────────────────────────────────────────
// raw = { packs: [{ pack_name, emojis: [{ q_sid, q_des, is_super, emoji_name_alias }] }] }
export function buildFaceTable(raw) {
  const rows = [];
  const packs = Array.isArray(raw?.packs) ? raw.packs : [];
  const ordered = [...packs].sort((a, b) => packRank(a?.pack_name) - packRank(b?.pack_name));

  for (const pack of ordered) {
    const packName = String(pack?.pack_name ?? '').trim();
    const emojis = Array.isArray(pack?.emojis) ? pack.emojis : [];
    for (const em of emojis) {
      const sid = String(em?.q_sid ?? '').trim();
      // 只有纯数字 q_sid 能作为 face 段的 id；emoji 包的值本身就是 emoji 字符，排除。
      if (!/^\d{1,6}$/.test(sid)) continue;
      const name = normalizeFaceName(em?.q_des || sid);
      if (!name) continue;
      rows.push({
        id: String(Number(sid)),
        name,
        pack: packName,
        isSuper: em?.is_super === true,
        // 超级表情（ani_sticker）发送时要带的元数据：网关 face 段支持 resultId/large，
        // 社区（NapCat/LLOneBot）也要求超级表情带 resultId（连发结果 id）或 sub_type。
        // em_code 是 QQ 给这套系统表情的编码（如打call 311 → 10311），ani_sticker_id 是
        // 动画资源序号。建表时留住，出站才能把普通小黄脸和超级表情区分开。
        // 两者都按纯数字白名单收，绝不引入远端字符串进消息段。
        emCode: /^\d{1,8}$/.test(String(em?.em_code ?? '').trim()) ? String(em.em_code).trim() : '',
        aniStickerId: /^\d{1,8}$/.test(String(em?.ani_sticker_id ?? '').trim()) ? String(em.ani_sticker_id).trim() : '',
        aliases: (Array.isArray(em?.emoji_name_alias) ? em.emoji_name_alias : [])
          .map((a) => normalizeFaceName(a))
          .filter(Boolean)
          .slice(0, 6)
      });
    }
  }

  const byId = new Map();
  const faces = [];
  for (const row of rows) {
    if (byId.has(row.id)) continue; // id 唯一：第一个（按包优先级）胜出
    byId.set(row.id, row);
    faces.push(row);
  }

  const byName = new Map();
  const aliases = new Map();
  const claim = (key, id) => {
    const k = String(key ?? '').trim().toLowerCase();
    if (!k || byName.has(k) || aliases.has(k)) return;
    aliases.set(k, id);
    if (!byName.has(k)) byName.set(k, id);
  };
  for (const row of faces) {
    // 名称本体优先于别名：claim 先写 aliases 再回填 byName，
    // 保证同名的第二个包只能落到 aliases（仍可搜索，但短名不被抢走）。
    if (!byName.has(row.name.toLowerCase())) byName.set(row.name.toLowerCase(), row.id);
    else aliases.set(row.name.toLowerCase(), row.id);
    for (const a of row.aliases) claim(a, row.id);
  }

  return { faces, byId, byName, aliases, loadedAt: Date.now(), source: 'fetch_sys_faces' };
}

// ── 缓存读写 ────────────────────────────────────────────────────────────────
export function loadFaceTable(file) {
  try {
    if (!file || !fs.existsSync(file)) return null;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rebuilt = buildFaceTable(raw?.raw ?? raw);
    rebuilt.loadedAt = Number(raw?.updatedAt) || Date.now();
    rebuilt.source = String(raw?.source || 'cache');
    return rebuilt;
  } catch {
    return null;
  }
}

export function saveFaceTable(file, raw) {
  try {
    if (!file) return false;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ updatedAt: Date.now(), source: 'fetch_sys_faces', raw }, 'utf8'), 'utf8');
    return true;
  } catch {
    return false;
  }
}

export async function fetchFaceTable({ httpUrl, accessToken, timeoutMs = 15000 } = {}) {
  const base = String(httpUrl || 'http://127.0.0.1:3000').replace(/\/+$/, '');
  const res = await fetch(`${base}/fetch_sys_faces`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {})
    },
    body: '{}',
    signal: AbortSignal.timeout(Math.max(3000, Number(timeoutMs) || 15000))
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.status !== 'ok' || body.retcode !== 0) {
    throw new Error(`fetch_sys_faces 失败: ${body.wording || body.retcode || res.status}`);
  }
  const packs = body?.data?.packs;
  if (!Array.isArray(packs) || packs.length === 0) throw new Error('fetch_sys_faces 返回为空');
  return { raw: { packs }, table: buildFaceTable({ packs }) };
}

/**
 * 取表情表：缓存新鲜就直接用，否则向 SnowLuma 拉一次并落盘。
 * 拿到什么样都**不抛** —— 表情是增强能力，不能因为它没就绪就拖垮桥接启动。
 */
export async function ensureFaceTable({ file, httpUrl, accessToken, maxAgeMs = 12 * 60 * 60 * 1000, force = false } = {}) {
  const cached = force ? null : loadFaceTable(file);
  const age = cached ? Date.now() - Number(cached.loadedAt || 0) : Infinity;
  if (cached && cached.faces.length > 0 && age >= 0 && age < maxAgeMs) return { table: cached, refreshed: false };
  try {
    const { raw, table } = await fetchFaceTable({ httpUrl, accessToken });
    saveFaceTable(file, raw);
    return { table, refreshed: true };
  } catch (error) {
    // 网络/SnowLuma 不可用时，宁可用过期缓存也不要空表上线（空表 = 识别退回 [表情14]）。
    return { table: cached && cached.faces.length > 0 ? cached : EMPTY_FACE_TABLE, refreshed: false, error: error?.message ?? String(error) };
  }
}

// ── 查表 ────────────────────────────────────────────────────────────────────
export function faceIdToName(table, id) {
  const key = String(id ?? '').trim();
  if (!key) return '';
  const hit = (table?.byId instanceof Map ? table.byId : EMPTY_FACE_TABLE.byId).get(String(Number(key) || key));
  return hit?.name ?? '';
}

/** 取一张表情的完整元数据行（超级表情发送要用的 isSuper/emCode 都在这里）。 */
export function faceRowById(table, id) {
  const key = String(id ?? '').trim();
  if (!key) return null;
  const byId = table?.byId instanceof Map ? table.byId : EMPTY_FACE_TABLE.byId;
  return byId.get(String(Number(key) || key)) ?? null;
}

/** 名称 / 别名 / 数字 id → face id；查不到返回 null。 */
export function resolveFaceToken(table, token) {
  const t = normalizeFaceName(token, 40);
  if (!t) return null;
  const byName = table?.byName instanceof Map ? table.byName : EMPTY_FACE_TABLE.byName;
  const byId = table?.byId instanceof Map ? table.byId : EMPTY_FACE_TABLE.byId;
  const aliases = table?.aliases instanceof Map ? table.aliases : EMPTY_FACE_TABLE.aliases;
  const key = t.toLowerCase();
  if (byName.has(key)) return byName.get(key);
  // 纯数字：必须是表内真实存在的 id，避免把任意数字当成 face 段发出去。
  if (/^\d{1,6}$/.test(t) && byId.has(String(Number(t)))) return String(Number(t));
  return aliases.get(key) ?? null;
}

export function searchFaces(table, query = '', limit = 30) {
  const q = String(query ?? '').trim().toLowerCase();
  const faces = Array.isArray(table?.faces) ? table.faces : [];
  const hit = (f) => !q
    || f.name.toLowerCase().includes(q)
    || String(f.pack ?? '').toLowerCase().includes(q)
    || (f.aliases || []).some((a) => a.toLowerCase().includes(q));
  return faces.filter(hit).slice(0, Math.max(1, Math.min(120, Number(limit) || 30)));
}

// ── 出站：文本标记 → 消息段 ──────────────────────────────────────────────────
// 明确语法 `[[face:微笑]]` / `[[face:14]]`：双方括号是为了和正文里被引用的 `[微笑]` 区分开，
// 避免用户文本里的方括号被误当指令。
export const FACE_TAG_RE = /\[\[face:([^\[\]]{1,40})\]\]/g;

export function hasFaceTag(text) {
  FACE_TAG_RE.lastIndex = 0;
  return FACE_TAG_RE.test(String(text ?? ''));
}

/**
 * 把一条待发文本切成「文本片段 + face 片段」。
 * 未识别/超限的标记**原样留在文本里**（不吞内容），这样最坏情况只是多发几个方括号，
 * 不会出现「用户说的话被静默吃掉」。
 */
export function splitFaceText(table, input, { maxPerMessage = 5 } = {}) {
  const s = String(input ?? '');
  if (!hasFaceTag(s)) return [{ kind: 'text', text: s }];
  const limit = Math.max(0, Math.min(20, Number(maxPerMessage) || 0));
  const parts = [];
  let last = 0;
  let used = 0;
  let match;
  FACE_TAG_RE.lastIndex = 0;
  while ((match = FACE_TAG_RE.exec(s)) !== null) {
    if (match.index > last) parts.push({ kind: 'text', text: s.slice(last, match.index) });
    const token = String(match[1] ?? '').trim();
    const id = limit > 0 && used < limit ? resolveFaceToken(table, token) : null;
    if (id) {
      const row = faceRowById(table, id);
      // 超级表情标记跟着 part 走到出站层：网关 face 段要靠它补 resultId/large，
      // 否则超级表情会退化成普通小黄脸。普通表情这些字段都是空/false，不受影响。
      parts.push({
        kind: 'face',
        id,
        name: faceIdToName(table, id) || token,
        isSuper: row?.isSuper === true,
        emCode: String(row?.emCode ?? ''),
        aniStickerId: String(row?.aniStickerId ?? '')
      });
      used += 1;
    } else {
      // 未知表情名 / 超出本条上限：保留原文，让模型下次自己看到“这个没发出去”。
      parts.push({ kind: 'text', text: match[0] });
    }
    last = match.index + match[0].length;
  }
  if (last < s.length) parts.push({ kind: 'text', text: s.slice(last) });
  return parts.length ? parts : [{ kind: 'text', text: s }];
}

/**
 * splitFaceText 产出的 face part → OneBot face 段的 data。
 *
 * 普通小黄脸只发 `{id}`（历史行为不变）。超级表情（isSuper）额外带网关/社区都认的
 * resultId 与 large，否则动画表情会退化成静态小黄脸、对方只看到一个小图甚至空白。
 *
 * resultId 的取值集中在这一处，便于拿真实 QQ 客户端验收后一处校准：
 * 优先 emCode（QQ 给系统表情的编码，如打call 311 → 10311），退回 aniStickerId，
 * 都没有就只带 large。所有值都是建表时经纯数字白名单过滤的，模型无法夹带别的段类型。
 */
export function buildFaceSegmentData(part, { superMode = 'resultId' } = {}) {
  const id = String(part?.id ?? '').trim();
  const data = { id };
  if (part?.isSuper !== true) return data;
  const emCode = String(part?.emCode ?? '').trim();
  const aniId = String(part?.aniStickerId ?? '').trim();
  const resultId = /^\d{1,8}$/.test(emCode) ? emCode : (/^\d{1,8}$/.test(aniId) ? aniId : '');
  if (superMode === 'resultId' && resultId) {
    data.resultId = resultId;
    data.large = true;
  } else if (superMode === 'large') {
    data.large = true;
  } else if (superMode === 'idOnly') {
    // 验收用它做对照：证明只发 id 会退化成小黄脸。
  } else if (resultId) {
    data.resultId = resultId;
    data.large = true;
  }
  return data;
}

// 分条发送（splitForQQ）会把长文本按标点/长度硬拆，可能把 `[[face:微笑]]` 拦腰截断。
// 发送前先把它压缩成不可拆的占位 token，拆完再还原。
const PROTECT_OPEN = '\uE000';
const PROTECT_CLOSE = '\uE001';

export function protectFaceTags(text) {
  const s = String(text ?? '');
  if (!hasFaceTag(s)) return { text: s, tags: [] };
  const tags = [];
  FACE_TAG_RE.lastIndex = 0;
  const out = s.replace(FACE_TAG_RE, (m) => {
    const i = tags.push(m) - 1;
    // 固定宽度的私有区包裹：内部只有数字，不会被中英文标点切分规则拆开。
    return `${PROTECT_OPEN}${i}${PROTECT_CLOSE}`;
  });
  return { text: out, tags };
}

export function restoreFaceTags(text, tags = []) {
  if (!Array.isArray(tags) || tags.length === 0) return String(text ?? '');
  let out = String(text ?? '').replace(new RegExp(`${PROTECT_OPEN}(\\d+)${PROTECT_CLOSE}`, 'g'), (m, n) => tags[Number(n)] ?? m);
  // 被硬拆断的孤片段：只能丢掉占位符本体（对应表情随之丢失），不能把乱码发出去。
  out = out.replace(new RegExp(`${PROTECT_OPEN}\\d*`, 'g'), '').replace(new RegExp(`\\d*${PROTECT_CLOSE}`, 'g'), '');
  return out;
}

// ── 入站：face 段 → 给模型看的文字 ───────────────────────────────────────────
// 名字查不到时要明确写出「这张没有图」：以前只输出 `[QQ表情#489]`，模型会以为是
// 「我看不清」，于是反复要求对方重发/自己猜内容。实测 2026-10-29 她对着 489 说
// 「我这边只收到一个编号，看不清画的是啥」。标成「无图」才符合事实：
// 网关只给了 id，QQ 服务端没有对应实体（fetch_face_entity 返回 null），谁也没法还原。
export function describeIncomingFace(table, id) {
  const name = faceIdToName(table, id);
  if (name) return `[QQ表情:${name}]`;
  const raw = String(id ?? '').replace(/[^\d]/g, '').slice(0, 8) || '未知';
  return `[QQ表情#${raw}·无图]`;
}

// ── 提示词片段 ──────────────────────────────────────────────────────────────
/**
 * 告诉模型「QQ 自带表情可以这样发」。名单按 pack 优先级取前 maxNames 个
 * （小黄脸排在前面 ⇒ 拿到的是最常用那一批），其余靠 qq_search_face 现查，
 * 免得把 300+ 个名字全塞进系统提示词。
 */
// 2026-12-23：默认 96 → 24（这块实测 820 字/次全量注入）。96 个名字里绝大多数她一辈子不写，
// 真要用别的有 qq_search_face 现查（下面第 4 行已经教了她），24 个常用够覆盖日常。
export function buildFacePromptSection(table, { maxNames = 24, maxPerMessage = 5 } = {}) {
  const faces = Array.isArray(table?.faces) ? table.faces : [];
  if (faces.length === 0) return '';
  const names = faces.slice(0, Math.max(8, Math.min(faces.length, Number(maxNames) || 24))).map((f) => f.name);
  const packCount = new Set(faces.map((f) => f.pack)).size;
  return [
    `【QQ 自带表情】你可以直接发 QQ 系统表情（小黄脸/超级表情等，共 ${faces.length} 个，分 ${packCount} 个系列），它会显示成真正的表情图而不是文字。`,
    `怎么写：在回复里插入 [[face:微笑]] —— 可以夹在句子中间当语气，也可以单独一条只发表情；每条最多 ${maxPerMessage} 个。名字必须照下面的名字写，写错会变成字面文本。`,
    `常用：${names.join('、')}`,
    '还想用别的（比如"拍桌大哭""打call"）：调 qq_search_face(query="哭") 查名字，查到了再发。',
    '分寸：闲聊、起哄、吐槽、安慰、接梗时用，正经话题别夹一堆。同一个表情想连发几个就写几个（[[face:左亲亲]][[face:左亲亲]][[face:左亲亲]]），几个就发几个——这是老大盘过的表达自由，不算刷屏、不会被折叠；刷屏指的是正经话题里堆一堆不同表情。',
    '别人发来的 QQ 表情，你会看到 [QQ表情:xxx] 这样的标注，那 xxx 就是它的名字 —— 你可以照着这个名字回同一个表情。',
    '偶尔会看到 [QQ表情#数字·无图]：这张 QQ 没下发图片，谁都看不到画的是什么。别问「这是什么」「看不见」「发个能看见的」，也别猜内容——按对方这句话的语气和上下文自然接话，就当收到一个心情。'
  ].join('\n');
}
