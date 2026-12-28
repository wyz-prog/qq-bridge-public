// 知识检索族（4 个端点）：做法手册 / 旧话本回捞 / 记忆体检 / 每日摘要
//
// 搬出理由同其它 console-routes-*：这四段在 bridge.js 里各占 20–35 行 if 块，
// 共同特征是「读多写少 + 失败一律 200」，属于面板与工具侧的只读能力，
// 与消息主链无关。一次整族搬走，bridge 只剩挂载。
//
// 依赖口径（2026-12-14）：lib 侧函数（readGuide/searchGuides/guideCatalog/searchOldChat/
// runCheckup/buildOurMemoryBlock/appendDigest/dayOf/readDigestDays/记忆库）直接 import，
// 只有**运行时状态与编排层能力**走 d.*（sendJson / readBody / log / 三道守卫 / cfg / state / ROOT）。
//
// 两个缓存刻意留在模块内：
//   · checkupCache —— 记忆体检查询的 60 秒缓存，bridge 侧没有第二个读点；
//   · xiaojiMemoryDb —— 记忆库句柄，模块单例即可（fail-open，坏了不影响摘要本体）。
import path from 'node:path';
import { readGuide, searchGuides, guideCatalog } from '../guide-lib.js';
import { searchOldChat } from '../dsh/dsh-recall.js';
import { runCheckup } from '../memory/memory-checkup-core.js';
import { buildOurMemoryBlock } from '../dsh/dsh-our-memory.js';
import { appendDigest, dayOf, readDigestDays } from '../daily-digest.js';
import { openStore as memOpenStore, appendEvent as memAppendEvent } from '../lib-memory-store.mjs';
import { headerTokenGate } from '../social/social-send-gate.js';
import { venueOf } from '../bridge-pure-utils-misc.js';

// 两个状态按**引用**注入（与 console-routes-media-send 的 imageGenTimes 同款）：
//   · checkupCache —— 60 秒查询缓存，桥接侧全进程一份；测试传自己的对象就能隔离；
//   · memoryDbHolder —— 记忆库句柄，单例；open 失败时不留半截句柄（fail-open）。
const defaultCheckupCache = { at: 0, data: null };
const defaultMemoryDbHolder = { db: null };

function memoryStoreDb(d) {
  const open = d.memOpenStore ?? memOpenStore;
  const holder = d.memoryDbHolder ?? defaultMemoryDbHolder;
  try {
    if (!holder.db) holder.db = open();
    return holder.db;
  } catch (e) {
    try { d.log('[memory-store] open failed: ' + (e?.message || e)); } catch {}
    return null;
  }
}

export function createKnowledgeRoutes(d) {
  // 返回已绑定 d 的闭包：挂载侧只做 method+path 精确匹配，不参与组装。
  const bind = (fn) => (ctx) => fn(d, ctx);
  return {
    'GET /api/socialV2/guide': bind(guideHandler),
    'GET /api/socialV2/recall': bind(recallHandler),
    'GET /api/socialV2/memory-checkup': bind(checkupHandler),
    'POST /api/socialV2/digest': bind(digestHandler),
  };
}

async function guideHandler(d, { req, url }) {
  const { readGuide: readG, searchGuides: searchG, guideCatalog: catalog } = {
    readGuide: d.readGuide ?? readGuide,
    searchGuides: d.searchGuides ?? searchGuides,
    guideCatalog: d.guideCatalog ?? guideCatalog,
  };
  const key = String(url.searchParams.get('key') ?? '').trim();
  if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (!headerTokenGate(d, req, key, { tool: 'guide', label: 'qq_guide_search', check: 'agentTokenOk' })) return;
  const query = String(url.searchParams.get('query') ?? '').trim();
  const topic = String(url.searchParams.get('topic') ?? '').trim();
  const section = String(url.searchParams.get('section') ?? '').trim();
  const dir = path.join(d.ROOT, 'knowledge-base', 'guides');
  // 三种模式：传 topic 读正文；传 query 检索；都不传就给目录。
  // 「没找到」不是服务器错误，一律 200 —— 她要能看到 available 列表自己改口。
  if (topic) {
    const res = readG(dir, topic, { section });
    if (res.ok) d.log(`[guide] 读手册 ${res.id}${res.section ? `#${res.section}` : ''}（${res.body?.length ?? 0} 字）`);
    else d.log(`[guide] 读手册未命中：topic=${topic} section=${section}（${res.error}）`);
    d.sendJson(res);
    return;
  }
  if (query) {
    const items = searchG(dir, query);
    d.log(`[guide] 检索「${query}」→ ${items.length ? items.map((i) => `${i.id}(${i.score})`).join(', ') : '无命中'}`);
    d.sendJson({ ok: true, mode: 'search', query, count: items.length, items });
    return;
  }
  const items = catalog(dir);
  d.sendJson({ ok: true, mode: 'catalog', count: items.length, items });
  return;
}

async function recallHandler(d, { req, url }) {
  const searchOld = d.searchOldChat ?? searchOldChat;
  const key = String(url.searchParams.get('key') ?? '').trim();
  if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (!headerTokenGate(d, req, key, { tool: 'recall', label: 'qq_recall_old_chat', check: 'agentTokenOk' })) return;
  const query = String(url.searchParams.get('query') ?? '').trim();
  const days = Number(url.searchParams.get('days') ?? 14);
  const limit = Number(url.searchParams.get('limit') ?? 3);
  // 当前会话 + 已退役会话（sessions.json 里每个 key 最多留 60 条，2026-11-17 由 20 放宽）
  const cur = d.getState().sessions?.[key];
  const retired = Array.isArray(d.getState().retiredSessions?.[key]) ? d.getState().retiredSessions[key] : [];
  const sessionIds = [cur, ...retired].filter(Boolean).slice(-61);
  const res = searchOld({ key, query, sessionIds, days, limit });
  d.log(`[recall] 旧话本检索 ${key}「${query}」→ ${res.count} 条命中（扫了 ${res.scanned}/${sessionIds.length} 个会话，${days} 天窗）`);
  d.sendJson(res);
  return;
}

async function checkupHandler(d, { req, url }) {
  const runCheck = d.runCheckup ?? runCheckup;
  const buildOur = d.buildOurMemoryBlock ?? buildOurMemoryBlock;
  // 记忆体检（2026-11-17）：只读 persona / 我们的记忆 / 轻量记忆条目，
  // 查完全重复、高度相似、同实体正负矛盾；结果只用于展示，不改任何文件。
  const now = Date.now();
  const cache = d.checkupCache ?? defaultCheckupCache;
  if (!cache.data || now - cache.at > 60000) {
    cache.at = now;
    cache.data = runCheck({ stateFile: d.SOCIAL_V2_FILE });
    const data = cache.data;
    d.log(`[checkup] 记忆体检：${data.total} 行，完全重复 ${data.exactDup.length} 组，相似 ${data.nearDup.length} 组，疑似矛盾 ${data.conflicts.length} 组`);
  }
  // 顺带报「注入时去重省了多少字」：让面板上的重复数字不至于吓人（跨来源重复在注入时已经跳过）
  const ourRaw = buildOur({ file: d.getCfg().socialV2?.ourMemoryFile, dedupe: false }) || '';
  const ourNow = buildOur({ file: d.getCfg().socialV2?.ourMemoryFile }) || '';
  d.sendJson({
    ok: true,
    ...cache.data,
    dedupe: { savedChars: Math.max(0, ourRaw.length - ourNow.length), ourChars: ourNow.length },
  });
  return;
}

async function digestHandler(d, { req, url }) {
  const append = d.appendDigest ?? appendDigest;
  const readDays = d.readDigestDays ?? readDigestDays;
  const appendEvent = d.memAppendEvent ?? memAppendEvent;
  // 每日摘要落盘（2026-11-17）：DSH 侧断更后由 agent 自己写，
  // 只允许写今天/昨天，只追加不删除，写前留当天备份。
  const body = await d.readBody();
  const key = String(body?.key ?? '').trim();
  if (!key) { d.sendJson({ ok: false, error: 'key 不能为空' }, 400); return; }
  if (!headerTokenGate(d, req, key, { tool: 'digest', label: 'qq_digest_write', check: 'agentTokenOk' })) return;
  const today = dayOf();
  const yesterday = dayOf(Date.now() - 86400000);
  const day = String(body?.day ?? '').trim() || today;
  if (day !== today && day !== yesterday) { d.sendJson({ ok: false, error: '只能写今天或昨天，更早的日期请走归档' }, 400); return; }
  try {
    const r = append({ text: body?.text, day, src: 'agent' });
    d.log(`[digest] 每日摘要已写入 ${day}（${r.chars} 字，${key}）`);
    // 镜像进记忆库（fail-open：记忆库坏了不影响摘要本身）
    try {
      const isGroup = venueOf(key).isGroup;
      const mw = memoryStoreDb(d);
      if (mw) appendEvent(mw, {
        who: '小吉',
        window: isGroup ? 'qq-group' : 'qq-private',
        kind: 'event',
        privacy: isGroup ? 'public' : 'family',
        content: `每日摘要 ${day}（${key}）：${String(body?.text || '').slice(0, 200)}`,
        ts: `${day}T23:59:00`,
      });
    } catch (e) { try { d.log('[memory-store] 摘要镜像失败: ' + (e?.message || e)); } catch {} }
    d.sendJson({ ...r, days: readDays().size });
  } catch (e) {
    d.sendJson({ ok: false, error: String(e?.message || e) }, 400);
  }
  return;
}
