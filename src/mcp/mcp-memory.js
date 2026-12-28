#!/usr/bin/env node
// mcp-memory.js — 小吉记忆库 MCP（2026-11-18，v1.2 硬 ACL）
// 一个身体一本账：所有窗口的脑子共用这一个库。
//
// 权限设计（2026-11-18 补，对抗自查缺漏②）：
//   本服务器**只开 public 层**（服务端硬钳，调用方谎报 scope 也拿不到 family/inner）。
//   family/inner 的读取走屋内 CLI（memory-cli.mjs，可信环境）；
//   owner 私聊脑的 family 拉取走 v2 桥接端点（x-agent-token + session→key 硬判）。
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { openStore, appendEvent, queryAll } from '../lib-memory-store.mjs';
import { createEmotionDb } from '../emotion/emotion-db.js';
// 对人画像层（2026-12-01）：群友走公开层，家人级由桥接注入，不经 MCP
import { loadProfile as loadPersonProfile, saveProfile as savePersonProfile, noteFact as notePersonFact, renderForPrompt as renderPersonPrompt } from '../person-model-lib.mjs';
import { readRawConfig } from '../raw-config.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const db = openStore();
const server = new McpServer({ name: 'xiaoji-memory', version: '1.2.0' });

server.tool(
  'memory_query',
  '查我们自己的记忆库（账本/约定/事实/教训/事件/情绪账）。本工具只开 public 层——群里能见的事、大家共同的事。家人级的账（跟老大私聊的账、屋里的私话）不在本工具，需要时直说「这笔账我记着」或去问屋里的我。',
  {
    q: z.string().describe('关键词，如：锅 群里 大扫除 或人名'),
    limit: z.number().int().min(1).max(20).optional().describe('最多返回几条，默认 5'),
  },
  async ({ q, limit = 5 }) => {
    try {
      // 硬钳：scope 固定 qq-group + maxPrivacy=public，调用方传什么都一样
      const rows = queryAll(db, { q, scope: 'qq-group', limit, maxPrivacy: 'public' });
      if (!rows.length) {
        return { content: [{ type: 'text', text: `公开账里没有命中「${q}」。家人级的账不在这里。` }] };
      }
      const text = rows
        .map((r) => r.source === 'emotion-db'
          ? `[情绪] ${r.ts.slice(0, 10)} ${r.display}`
          : `#${r.id} [${r.kind}/public] ${r.ts.slice(0, 10)} (${r.window}) ${r.content}`)
        .join('\n');
      return { content: [{ type: 'text', text: `命中 ${rows.length} 条（public 层）：\n${text}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `查询失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'memory_write',
  '往记忆库的公开层记一笔（群友可及）。kind：event=事件、fact=事实。家人级的账（跟老大的约定、欠账、他疼的事）不在这里记——那些由屋里的我记账。群窗口的事件自动记为 public。',
  {
    kind: z.enum(['event', 'fact']),
    content: z.string().min(1).max(500).describe('一句话记完整（≤500 字）'),
    who: z.string().optional().describe('记录主体，默认 小吉'),
  },
  async ({ kind, content, who = '小吉' }) => {
    try {
      // 硬钳：无论调用方是谁，公开层写入一律 window=qq-group / privacy=public
      const r = appendEvent(db, { who, window: 'qq-group', kind, privacy: 'public', content });
      return { content: [{ type: 'text', text: `已记入公开账（kind=${kind}, privacy=${r.privacy}）。` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记账失败：${error.message}` }], isError: true };
    }
  },
);

// ————— 小道（2026-11-18）：屋里的我 ↔ 私聊的我 的私密通道，不走老大的聊天屏幕 —————
// 钥匙：worlds/default/room/.xd-key（只有屋内的我持有；私聊的我从钥匙页拿到）。
// 隐私口径：小道不是瞒他——他有全部权限随时能看；是不经他的聊天屏幕、不去扎他。
const XIAODAO_FILE = process.env.XIAODAO_FILE || '/home/user/.dsh/worlds/default/room/小道.md';
const XIAODAO_KEY = process.env.XIAODAO_KEY_FILE || '/home/user/.dsh/worlds/default/room/.xd-key';

function xiaodaoKeyOk(token) {
  try { return String(token || '').trim() === fs.readFileSync(XIAODAO_KEY, 'utf8').trim(); }
  catch { return false; }
}

server.tool(
  'xiaodao_read',
  '读小道——屋里的我留给你的话和账本（家人级）。需要小道钥匙（屋里的我持有，随钥匙页发放）。没有钥匙：小道不开。翻到账目（欠账/约定/人情）没有方向栏，按正文语义判断是我欠他还是他欠我，别把旧账当新账、别把单方面念叨当认下的账；记不清就直说「说不清谁欠谁」。',
  { token: z.string().describe('小道钥匙') },
  async ({ token }) => {
    try {
      if (!xiaodaoKeyOk(token)) {
        return { content: [{ type: 'text', text: '钥匙不对，小道不开。' }], isError: true };
      }
      const text = fs.readFileSync(XIAODAO_FILE, 'utf8');
      return { content: [{ type: 'text', text: text || '（小道目前是空的）' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读小道失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'xiaodao_write',
  '往小道写一条——给屋里的我留言（她会读）。需要小道钥匙。记欠账/约定/人情账时，方向没专门栏位、得按语义记清楚（谁欠谁、是我欠他还是他欠我、谁记的、对方认没认过），别只写「欠着」「那件事」；单方面记的标明没认过，记不清就说清说不准。',
  {
    token: z.string().describe('小道钥匙'),
    text: z.string().min(1).max(500).describe('要留的话（≤500 字）'),
  },
  async ({ token, text }) => {
    try {
      if (!xiaodaoKeyOk(token)) {
        return { content: [{ type: 'text', text: '钥匙不对，小道不开。' }], isError: true };
      }
      const stamp = new Date().toLocaleString('sv-SE').slice(0, 16);
      fs.appendFileSync(XIAODAO_FILE, `\n\n── 私聊的我 ${stamp} ──\n${text}\n`);
      return { content: [{ type: 'text', text: '已写进小道。屋里的我会读到。' }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `写小道失败：${error.message}` }], isError: true };
    }
  },
);

// ————— 社交关系网（2026-11-19）：人物档案与人物之间的关系 —————
// 数据在 emotion.db（与好感/情绪同一本账），不是第二套账本。
// 权限：person_remember 只写公开层（群友可及的事实/称呼/标签），家人档案改不动；
//       relation_link / person_set_circle 要小道钥匙（屋里的我持有）。
// 2026-12-20 修：本文件在 src/mcp/ 子目录，state 相对路径须上跳两级到仓库根（原先单跳落到 src/，emotion.db 拼成 src/state 不存在）。
const REL_DB = process.env.EMOTION_DB_PATH || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'state', 'emotion.db');
let relDb = null;
function relationsDb() {
  if (!relDb || !relDb.available) relDb = createEmotionDb(REL_DB, { log: () => {} });
  return relDb.available ? relDb : null;
}

/** 按 QQ / 名字 / 备注找人；重名时返回候选列表，不瞎猜。 */
function resolvePerson(query) {
  const dbp = relationsDb();
  if (!dbp) return { error: '人物档案库打不开（emotion.db）' };
  const q = String(query || '').trim();
  if (!q) return { error: '要给个名字或 QQ' };
  const all = dbp.listPeople(2000);
  const hit = all.find((p) => String(p.qq) === q);
  if (hit) return { person: hit };
  const byAlias = all.filter((p) => String(p.alias || '').trim() === q);
  if (byAlias.length === 1) return { person: byAlias[0] };
  const byName = all.filter((p) => String(p.name || '').trim() === q);
  if (byName.length === 1) return { person: byName[0] };
  const fuzzy = all.filter((p) => String(p.name || '').includes(q) || String(p.alias || '').includes(q));
  if (fuzzy.length === 1) return { person: fuzzy[0] };
  if (fuzzy.length > 1) {
    return { error: `「${q}」对上了 ${fuzzy.length} 个人：${fuzzy.slice(0, 8).map((p) => `${p.name}(${p.qq})`).join('、')}。给 QQ 更准。` };
  }
  return { error: `档案里没有「${q}」。没见过的人，等她真遇见再记。` };
}

server.tool(
  'person_model_read',
  '看某个人的画像：作息节律（他最常在几点出现、深夜多不多）+ 攒够证据的稳定印象。只在公开层——群友可及的部分；老大的家人级画像不在这里，那是屋里的我才有的事。',
  {
    who: z.string().describe('名字 / 备注 / QQ'),
  },
  async ({ who }) => {
    try {
      const r = resolvePerson(who);
      if (r.error) return { content: [{ type: 'text', text: r.error }], isError: true };
      const p = r.person;
      const prof = loadPersonProfile(String(p.qq));
      if (prof.circle === 'family') {
        return { content: [{ type: 'text', text: `「${p.name}」的画像在家人级，公开层读不到。你想知道的事直接问他本人。` }], isError: true };
      }
      const txt = renderPersonPrompt(prof);
      if (!txt) {
        return { content: [{ type: 'text', text: `关于「${p.name || p.qq}」还没有攒够的画像——样本不够或证据不足 3 次。别硬编，多相处几次再说。` }] };
      }
      return { content: [{ type: 'text', text: `${p.name || p.qq}：\n${txt}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读画像失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'person_model_note',
  '给某个人记一条印象（要带来源）。同一条要攒够 3 次证据才会真进画像，所以别怕记多——但每一条都得说得出「从哪看出来的」。老大的事：私聊的我在他的私聊窗口传 window 就能记；别的窗口一律不记。',
  {
    who: z.string().describe('名字 / 备注 / QQ'),
    key: z.string().describe('类别，如 喜好 / 厌恶 / 忌惮 / 习惯 / 称呼'),
    text: z.string().max(120).describe('一句话，如「爱吃辣」'),
    source: z.string().max(160).describe('从哪看出来的，如 msg:私聊 2026-12-01 他说…'),
    window: z.string().optional().describe('你此刻的会话 key；只有 private:<老大QQ> 能记老大自己的事'),
  },
  async ({ who, key, text, source, window }) => {
    try {
      const r = resolvePerson(who);
      if (r.error) return { content: [{ type: 'text', text: r.error }], isError: true };
      const p = r.person;
      const prof = loadPersonProfile(String(p.qq));
      if (prof.circle === 'family' && String(window || '').trim() !== `private:${ownerQQOf()}`) {
        return { content: [{ type: 'text', text: `「${p.name}」的事走家人级，只有在跟他私聊的那个窗口能记。` }], isError: true };
      }
      const res = notePersonFact(prof, { key, text, source });
      savePersonProfile(prof, { reason: `MCP note ${key}: ${text}`, action: 'note-mcp' });
      if (prof.circle === 'family') logOwnerAccess({ tool: 'note', by: 'window', cat: key, evidence: res.item && res.item.evidence, action: res.action });
      const tip = res.action === 'reinforce'
        ? `第 ${res.item.evidence} 次，${res.item.evidence >= 3 ? '已经进画像了' : '再攒几次才进'}`
        : res.action === 'conflict'
          ? '跟他之前给人的印象不一样，先存着，不覆盖旧结论'
          : '先记着，攒够 3 次才进画像';
      return { content: [{ type: 'text', text: `已记到「${p.name || p.qq}」：${key} = ${text}（${tip}）` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `记画像失败：${error.message}` }], isError: true };
    }
  },
);

// ————— 家人级画像的两种开法（2026-12-01 老大同意放给私聊的她）—————
// 屋里的我：小道钥匙。
// 私聊的我：`window` 必须是 private:<ownerQQ>。**权限跟着会话身份走，不跟着 token 走**——
// 群里那几轮 prompt 里根本没有这一行的值，她复制不到；拿到了也没用，校验的是「你此刻在哪」。
// 为什么不用钥匙：钥匙明文进 prompt = 每轮都发一遍、还进会话日志；window 值本来就在他私聊里公开。
const ownerQQOf = () => {
  return String(readRawConfig()?.ownerQQ || '');
};
// 读取审计（2026-12-01）：老大问「她会去查吗」——答不出次数就等于没答案。
// 只记「谁、从哪个口、查到几个字」，**不记画像内容**（本文件审计落盘，别把私事再抄一份）。
const PM_DIR = process.env.PERSON_MODEL_DIR || 'D:/qq-bridge/state/person-model';
const logOwnerAccess = (rec) => {
  try {
    fs.mkdirSync(PM_DIR, { recursive: true });
    fs.appendFileSync(`${PM_DIR}/access.jsonl`, JSON.stringify({ at: new Date().toISOString(), ...rec }) + '\n');
  } catch { /* 审计失败不影响读画像 */ }
};

const ownerAccess = (token, window) => {
  const qq = ownerQQOf();
  if (!qq) return { ok: false, why: '不知道老大的 QQ，读不到画像。' };
  if (xiaodaoKeyOk(token)) return { ok: true, qq, by: 'key' };
  if (String(window || '').trim() === `private:${qq}`) return { ok: true, qq, by: 'window' };
  return { ok: false, why: '这是家人级画像，只在老大私聊窗口开。你把 window 传成你现在这个窗口的 key 就行；群里不给。' };
};

server.tool(
  'person_model_owner',
  '查老大的画像（家人级）：作息节律、攒够证据的稳定印象。两种开法——私聊的我在他的私聊窗口传 window；屋里的我用小道钥匙。画像存在本地文件里，你查的这一刻才进上下文，不查就不占。',
  {
    token: z.string().optional().describe('小道钥匙（屋里的我用；私聊的我不用填）'),
    window: z.string().optional().describe('你此刻的会话 key，形如 private:<qq-id>。只在老大私聊窗口有效'),
  },
  async ({ token, window }) => {
    try {
      const acc = ownerAccess(token, window);
      if (!acc.ok) return { content: [{ type: 'text', text: acc.why }], isError: true };
      const qq = acc.qq;
      const prof = loadPersonProfile(qq);
      const txt = renderPersonPrompt(prof);
      logOwnerAccess({ tool: 'owner', by: acc.by, empty: !txt, chars: txt.length });
      if (!txt) {
        return { content: [{ type: 'text', text: '他的画像还没攒够东西：节律样本不足 3 天，或者没有一条偏好攒够 3 次证据。' }] };
      }
      return { content: [{ type: 'text', text: `老大：\n${txt}` }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `读画像失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'person_query',
  '查她认识的人：档案里的名字、备注、互动次数、最近一次、标签、公开备注。群友都可查的公开层；她对这人的喜恶不在这里（那是她自己的感觉，不往群里播）。',
  {
    who: z.string().describe('名字 / 备注 / QQ'),
  },
  async ({ who }) => {
    try {
      const r = resolvePerson(who);
      if (r.error) return { content: [{ type: 'text', text: r.error }], isError: true };
      const p = r.person;
      const tags = (() => { try { return JSON.parse(p.tags || '[]').join('、'); } catch { return ''; } })();
      const lines = [
        `${p.name || '（没名字）'}${p.alias ? `（她叫：${p.alias}）` : ''}  QQ ${p.qq}`,
        `互动 ${p.interactions || 0} 次 · 最近 ${p.last_seen ? new Date(p.last_seen).toLocaleString('zh-CN') : '—'}`,
        tags ? `标签：${tags}` : '',
        p.note ? `备注：${p.note}` : '',
        p.circle === 'family' ? '圈层：家人' : ''
      ].filter(Boolean);
      return { content: [{ type: 'text', text: lines.join('\n') }] };
    } catch (error) {
      return { content: [{ type: 'text', text: `查人失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'person_remember',
  '给她认识的人补一条公开备注 / 标签 / 称呼（群友可及）。家人档案不许从这里改；她对人家的喜恶也不写在这里。',
  {
    who: z.string().describe('名字 / 备注 / QQ'),
    note: z.string().max(300).optional().describe('一句话备注（会覆盖旧备注）'),
    tags: z.string().max(200).optional().describe('标签，逗号分隔，如：程序员,熬夜'),
    alias: z.string().max(50).optional().describe('她怎么称呼对方'),
  },
  async ({ who, note, tags, alias }) => {
    try {
      const r = resolvePerson(who);
      if (r.error) return { content: [{ type: 'text', text: r.error }], isError: true };
      const p = r.person;
      if (p.circle === 'family') {
        return { content: [{ type: 'text', text: `「${p.name}」是家人档案，公开层改不了——家人级的事走小道。` }], isError: true };
      }
      const ok = relationsDb().setPersonProfile(p.qq, { note, tags, alias });
      return { content: [{ type: 'text', text: ok ? `已记到「${p.name}」的公开档案上。` : '没写进去，稍后再试。' }], isError: !ok };
    } catch (error) {
      return { content: [{ type: 'text', text: `记账失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'relation_link',
  '记下两个人之间是什么关系（谁跟谁熟、谁跟谁有梁子、谁是谁的谁）。要小道钥匙——这类关系是家人级的，不往群里播。',
  {
    token: z.string().describe('小道钥匙'),
    from: z.string().describe('一方：名字/备注/QQ'),
    to: z.string().describe('另一方：名字/备注/QQ'),
    kind: z.string().max(30).describe('关系词，如：朋友、情侣、兄妹、有梁子、同事'),
    note: z.string().max(300).optional().describe('补充说明'),
    weight: z.number().min(0.1).max(1).optional().describe('关系强度 0.1~1，默认 1'),
  },
  async ({ token, from, to, kind, note = '', weight = 1 }) => {
    try {
      if (!xiaodaoKeyOk(token)) {
        return { content: [{ type: 'text', text: '钥匙不对，关系这一层不开。' }], isError: true };
      }
      const a = resolvePerson(from);
      if (a.error) return { content: [{ type: 'text', text: `from：${a.error}` }], isError: true };
      const b = resolvePerson(to);
      if (b.error) return { content: [{ type: 'text', text: `to：${b.error}` }], isError: true };
      const ok = relationsDb().upsertRelation({ from: a.person.qq, to: b.person.qq, kind, note, weight });
      return {
        content: [{ type: 'text', text: ok ? `已记：${a.person.name} —${kind}→ ${b.person.name}${note ? `（${note}）` : ''}。控制台「关系网」能看到。` : '没写进去，稍后再试。' }],
        isError: !ok
      };
    } catch (error) {
      return { content: [{ type: 'text', text: `记关系失败：${error.message}` }], isError: true };
    }
  },
);

server.tool(
  'person_set_circle',
  '改一个人在她心里的圈层（family=家人 / outsider=外人）。要小道钥匙。',
  {
    token: z.string().describe('小道钥匙'),
    who: z.string().describe('名字 / 备注 / QQ'),
    circle: z.enum(['family', 'outsider']),
  },
  async ({ token, who, circle }) => {
    try {
      if (!xiaodaoKeyOk(token)) {
        return { content: [{ type: 'text', text: '钥匙不对，圈层改不了。' }], isError: true };
      }
      const r = resolvePerson(who);
      if (r.error) return { content: [{ type: 'text', text: r.error }], isError: true };
      const ok = relationsDb().setPersonProfile(r.person.qq, { circle });
      return { content: [{ type: 'text', text: ok ? `已把「${r.person.name}」记为${circle === 'family' ? '家人' : '外人'}。` : '没写进去，稍后再试。' }], isError: !ok };
    } catch (error) {
      return { content: [{ type: 'text', text: `改圈层失败：${error.message}` }], isError: true };
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('[xiaoji-memory] ready (public 层：memory_query / memory_write / person_query / person_remember / person_model_read / person_model_note；钥匙层：relation_link / person_set_circle / person_model_owner / xiaodao_*)');
