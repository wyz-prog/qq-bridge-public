// 经验图（2026-12-13，ADR-0046）：向量能找"说法像"，图能找"和谁有关"。
//
// 为什么现在才做：此前一律判"194 条规模下图是负收益"，那是对的——但漏了一条：
// 召回的分差主要出在"换个说法、换个实体名就问不出来"，向量只能救措辞，救不了关系链。
// 做法取最小可用：SQLite 两张表（entity / edge），边带双时态（valid_at / invalid_at）
// 和来源（source_id），召回时先向量 top-k，再做 1 跳扩展——不做全图推理、不做社区检测。
//
// 三条硬规矩：
//   ① 图只索引经验条目，不索引人设/私料/知识库正文（用户边界）。
//   ② 抽取靠 LLM，但抽取结果必须能落成"实体→实体"的边；抽不出边的条目图里就没有它，
//      不编造、不拿 tags 凑数。
//   ③ 影子期只读：`expand()` 只返回候选 id 供对比，不进召回排序，开关在调用方。

import { DatabaseSync } from 'node:sqlite';

const ENTITY_KINDS = ['file', 'cmd', 'tool', 'concept', 'person', 'project', 'other'];

// 路径归一（2026-12-13，ADR-0047）：实体消歧的第一道坎。
// 实测同一个文件会以四种写法进图：`/srv/qq-bridge\src\bridge.js`、`D:/qq-bridge/src/bridge.js`、
// `src/bridge.js`、`bridge.js`——四种写法四个节点，边上根本连不起来。
// 这里只做"确定无损"的归一：反斜杠、盘符+仓库前缀、`./`、重复斜杠、大小写。
// 只写文件名的（`bridge.js`）不在这里合并——那需要"库里这个名字唯一"才能判断，放 dedup 阶段做。
const PATH_EXT = /\.(js|mjs|cjs|db|json|md|yml|yaml|txt|html|css)$/i;
const looksLikePath = (s) => s.includes('/') || s.includes('\\') || PATH_EXT.test(s);

export function canonicalPath(input) {
  let t = String(input ?? '').replace(/\\/g, '/').replace(/^file:\/\//i, '');
  t = t.replace(/^[a-z]:\/qq-bridge\//i, '');
  t = t.replace(/^\/?qq-bridge\//i, '');
  t = t.replace(/^(\.\/)+/, '');
  t = t.replace(/\/{2,}/g, '/');
  return t.replace(/\/$/, '');
}

/** 实体名归一：去引号空白、统一小写、压掉末尾句读；像路径的再走一遍路径归一。 */
export function entityKey(name) {
  let t = String(name ?? '')
    .replace(/[「」『』"'`]/g, '')
    .replace(/[\s\u3000]+/g, ' ')
    .trim()
    .replace(/[。，、；：！？.?,;:!]+$/g, '');
  if (looksLikePath(t)) t = canonicalPath(t);
  return t.toLowerCase().slice(0, 80);
}

// 关系词黑名单：模型很喜欢把"是/不是/得/没"当关系，这种边在图上没有语义，等于噪声。
const REL_BANNED = new Set(['是', '不是', '得', '没', '有', '没有', '的', '和', '按', '把', '被', '在', '要', '会', '能',
  '但', '但是', '且', '并', '而', '或', '则', '即', '再', '就', '都', '也', '还', '又', '很', '太', '却', '只',
  'related']);
// 端点长度上限：超过就是整句（"转绘不是换皮，敢按原片呼吸才算数"），不是实体。
const ENTITY_MAX = 24;

/** 解析抽取结果。模型给什么形状都认，但只留"两个端点都不为空、且不像整句"的边。 */
export function parseTriples(raw) {
  let data = raw;
  if (typeof raw === 'string') {
    const s = raw.indexOf('{');
    const e = raw.lastIndexOf('}');
    if (s < 0 || e <= s) return [];
    try { data = JSON.parse(raw.slice(s, e + 1)); } catch { return []; }
  }
  const list = Array.isArray(data?.triples) ? data.triples : Array.isArray(data) ? data : [];
  const out = [];
  for (const t of list) {
    if (!t || typeof t !== 'object') continue;
    const from = entityKey(t.from ?? t.subject ?? t.a);
    const to = entityKey(t.to ?? t.object ?? t.b);
    if (!from || !to || from === to) continue;
    if (from.length > ENTITY_MAX || to.length > ENTITY_MAX) continue;
    // 中英文标点、比较运算符都是"这是句代码或整句"的信号（实测漏进来过 `r.kind === ok`）
    if (/[，。；：！？,;:!?=<>{}]/.test(from) || /[，。；：！？,;:!?=<>{}]/.test(to)) continue;
    const rel = String(t.rel ?? t.relation ?? t.predicate ?? 'related').trim().slice(0, 40) || 'related';
    if (REL_BANNED.has(rel)) continue;
    const kind = ENTITY_KINDS.includes(String(t.kind ?? '').trim()) ? String(t.kind).trim() : 'other';
    out.push({ from, to, rel, kind });
  }
  return out.slice(0, 12);
}

export function openGraph(dbPath) {
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS entity (
      key TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL DEFAULT 'other',
      first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, mentions INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE IF NOT EXISTS edge (
      id TEXT PRIMARY KEY, src TEXT NOT NULL, dst TEXT NOT NULL, rel TEXT NOT NULL,
      source_id TEXT NOT NULL DEFAULT '', confidence REAL NOT NULL DEFAULT 0.5,
      valid_at INTEGER NOT NULL, invalid_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS edge_src ON edge(src);
    CREATE INDEX IF NOT EXISTS edge_dst ON edge(dst);
    CREATE TABLE IF NOT EXISTS item_entity (
      item_id TEXT NOT NULL, entity_key TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (item_id, entity_key)
    );
    CREATE INDEX IF NOT EXISTS item_entity_key ON item_entity(entity_key);
  `);
  return db;
}

/** 写一条经验的抽取结果。同一条重跑是幂等的：先删它的旧边，再按新结果写。 */
export function ingestItem(db, item, triples, { at = Date.now(), confidence = 0.5 } = {}) {
  const itemId = String(item?.id || '');
  if (!itemId || !Array.isArray(triples) || !triples.length) return { ok: false, reason: 'no-triples' };
  const now = Number(at) || Date.now();
  const upEnt = db.prepare(`INSERT INTO entity (key, name, kind, first_seen, last_seen, mentions) VALUES (?,?,?,?,?,1)
    ON CONFLICT(key) DO UPDATE SET last_seen=excluded.last_seen, mentions=mentions+1`);
  const upItem = db.prepare('INSERT OR IGNORE INTO item_entity (item_id, entity_key, at) VALUES (?,?,?)');
  const insEdge = db.prepare(`INSERT OR REPLACE INTO edge (id, src, dst, rel, source_id, confidence, valid_at, invalid_at)
    VALUES (?,?,?,?,?,?,?,NULL)`);
  db.exec('BEGIN');
  try {
    for (const t of triples) {
      // 抽取结果可能不带 kind（手工构造的边、旧格式），SQLite 绑 undefined 会直接抛，
      // 而抛在建边中段会把整条经验的图写入回滚掉——所以这里必须给默认值。
      const kind = ENTITY_KINDS.includes(String(t.kind ?? '').trim()) ? String(t.kind).trim() : 'other';
      upEnt.run(t.from, t.from, kind, now, now);
      upEnt.run(t.to, t.to, kind, now, now);
      upItem.run(itemId, t.from, now);
      upItem.run(itemId, t.to, now);
      insEdge.run(`${itemId}:${t.from}>${t.to}:${t.rel}`, t.from, t.to, t.rel, itemId, confidence, now);
    }
    db.exec('COMMIT');
    return { ok: true, edges: triples.length };
  } catch (err) {
    db.exec('ROLLBACK');
    return { ok: false, reason: String(err?.message || err) };
  }
}

/** 1 跳邻域：给定实体集，返回相连的实体与"通过它们连到的条目"。
 *  `kinds` 是实体类型白名单（2026-12-13 实测）：concept 类端点噪声大（"重启抖动""真功夫"），
 *  真正能把两篇排障记录连起来的是 file/cmd/tool/project 这类专名。默认只沿这些扩展。 */
const LINK_KINDS = ['file', 'cmd', 'tool', 'project'];
export function neighbors(db, keys, { limit = 40, kinds = LINK_KINDS } = {}) {
  const clean = (Array.isArray(keys) ? keys : []).map(entityKey).filter(Boolean);
  if (!clean.length) return { entities: [], items: [] };
  const ph = clean.map(() => '?').join(',');
  const ents = db.prepare(`SELECT key, name, kind, mentions FROM entity WHERE key IN (${ph})`).all(...clean);
  const kindList = (Array.isArray(kinds) && kinds.length ? kinds : LINK_KINDS);
  const kph = kindList.map(() => '?').join(',');
  // 只用"白名单类型"的实体去连：泛概念不参与，否则任何两篇都会因为共享"重启"而连上。
  const linkKeys = db.prepare(`SELECT key FROM entity WHERE key IN (${ph}) AND kind IN (${kph})`)
    .all(...clean, ...kindList).map((r) => r.key);
  if (!linkKeys.length) return { entities: ents, items: [] };
  const lph = linkKeys.map(() => '?').join(',');
  const edges = db.prepare(`SELECT src, dst, rel, source_id FROM edge
    WHERE invalid_at IS NULL AND (src IN (${lph}) OR dst IN (${lph})) LIMIT ${Math.max(1, Number(limit) || 40) * 4}`)
    .all(...linkKeys, ...linkKeys);
  const others = [...new Set(edges.flatMap((e) => [e.src, e.dst]))].filter((k) => !clean.includes(k));
  const ph2 = others.length ? others.map(() => '?').join(',') : null;
  const rows = ph2
    ? db.prepare(`SELECT DISTINCT item_id, entity_key FROM item_entity WHERE entity_key IN (${ph2}) LIMIT ${Math.max(1, Number(limit) || 40) * 4}`).all(...others)
    : [];
  const byItem = new Map();
  for (const r of rows) {
    if (!byItem.has(r.item_id)) byItem.set(r.item_id, []);
    byItem.get(r.item_id).push(r.entity_key);
  }
  return { entities: ents, items: [...byItem].map(([id, via]) => ({ id, via })) };
}

/** 影子期用：一条经验能通过图扩展到哪些别的条目（去掉自己）。只返回候选，不做排序。 */
export function expand(db, itemId, { limit = 20 } = {}) {
  const keys = db.prepare('SELECT entity_key FROM item_entity WHERE item_id = ?').all(String(itemId || ''))
    .map((r) => r.entity_key);
  if (!keys.length) return [];
  const { items } = neighbors(db, keys, { limit });
  return items.filter((it) => it.id !== itemId).slice(0, Math.max(1, Number(limit) || 20));
}

/** 图规模：给面板和文档报数用。 */
export function graphStats(db) {
  const one = (sql) => Number(db.prepare(sql).get()?.n || 0);
  return {
    entities: one('SELECT COUNT(*) AS n FROM entity'),
    edges: one('SELECT COUNT(*) AS n FROM edge WHERE invalid_at IS NULL'),
    items: one('SELECT COUNT(DISTINCT item_id) AS n FROM item_entity')
  };
}

/**
 * 别名合并计划（2026-12-13，ADR-0047）：只写文件名的节点（`bridge.js`）并入唯一带目录的那个
 * （`src/bridge.js`）。规则保守：
 *   · 同名文件出现在多个目录（`src/a.js` 与 `tests/a.js`）→ 有歧义，整个 basename 不动，报出来。
 *   · 只有一个目录 → 全部并入该目录里最短的那个写法（它就是最稳定的身份）。
 * @returns {{merges:Array<{from:string,to:string,base:string}>, ambiguous:Array<{base:string,keys:string[]}>}}
 */
export function planMerges(db) {
  const keys = db.prepare('SELECT key FROM entity').all().map((r) => r.key);
  const groups = new Map();
  for (const k of keys) {
    if (!k.includes('/')) continue;
    const base = k.split('/').pop();
    if (!groups.has(base)) groups.set(base, []);
    groups.get(base).push(k);
  }
  const merges = [];
  const ambiguous = [];
  for (const [base, withDir] of groups) {
    const bare = keys.includes(base) ? base : null;
    if (!bare) continue;
    const dirs = new Set(withDir.map((k) => k.split('/').slice(0, -1).join('/')));
    if (dirs.size > 1) { ambiguous.push({ base, keys: [...withDir, bare] }); continue; }
    const canonical = [...withDir].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
    merges.push({ from: bare, to: canonical, base });
  }
  return { merges, ambiguous };
}

/** 把一个实体并进另一个：连接表去重、边重定向、重边合成一条、自环删掉、提及数累加。
 *  `to` 不存在时会先建出来（旧数据里 `D:/qq-bridge/src/bridge.js` 要并到 `src/bridge.js`，
 *  后者可能还没有节点），名字/类型沿用来源。 */
export function mergeEntity(db, from, to) {
  if (!from || !to || from === to) return { ok: false, reason: 'same' };
  db.exec('BEGIN');
  try {
    const src = db.prepare('SELECT name, kind, first_seen FROM entity WHERE key = ?').get(from);
    if (!src) { db.exec('ROLLBACK'); return { ok: false, reason: 'missing-source' }; }
    if (!db.prepare('SELECT key FROM entity WHERE key = ?').get(to)) {
      db.prepare('INSERT INTO entity (key, name, kind, first_seen, last_seen, mentions) VALUES (?,?,?,?,?,0)')
        .run(to, to, src.kind, src.first_seen, Date.now());
    }
    db.prepare('INSERT OR IGNORE INTO item_entity (item_id, entity_key, at) SELECT item_id, ?, at FROM item_entity WHERE entity_key = ?').run(to, from);
    db.prepare('DELETE FROM item_entity WHERE entity_key = ?').run(from);
    db.prepare('UPDATE edge SET src = ? WHERE src = ?').run(to, from);
    db.prepare('UPDATE edge SET dst = ? WHERE dst = ?').run(to, from);
    // 重定向后可能出现同 (来源条目, src, dst, rel) 的多条边——只留最早那条。
    // 注意必须带上 source_id：不同知识条目各说一遍同一件事是两票证据，不能并成一票。
    db.exec('DELETE FROM edge WHERE rowid NOT IN (SELECT MIN(rowid) FROM edge GROUP BY source_id, src, dst, rel)');
    db.exec('DELETE FROM edge WHERE src = dst');
    db.prepare('UPDATE entity SET mentions = mentions + COALESCE((SELECT mentions FROM entity WHERE key = ?), 0) WHERE key = ?').run(from, to);
    db.prepare('DELETE FROM entity WHERE key = ?').run(from);
    db.exec('COMMIT');
    return { ok: true };
  } catch (err) {
    db.exec('ROLLBACK');
    return { ok: false, reason: String(err?.message || err) };
  }
}

/** 清掉"根本不是实体"的节点（2026-12-13）：早期抽取把 `r.kind === ok`、`1.2.3` 这类代码片段
 *  当端点写进了库。解析层已经加闸，但历史数据得清一遍，否则它们会一直占着实体表和邻域。 */
/** 一个名字像不像"文件路径"（2026-12-13，ADR-0052）。
 *  来由：真库里 955 个 file 类实体有 311 个是句子碎片（"跨工作区租约""写入""pid 瞬时失效"）——
 *  早期抽三元组把整句当文件名，这些节点参与 1 跳扩展，会把毫不相干的案例连起来。
 *  判据取保守：有分隔符（/ . \）、无空白、无中文标点、不超 80 字符。`roles/小鲸鱼.md` 这类
 *  带中文的合法路径要能通过，所以不能简单按"含中文"判掉。 */
export function isPathLikeName(name) {
  const s = String(name || '').trim();
  if (!s || s.length > 80) return false;
  if (/\s/.test(s)) return false;
  if (/[，。：；！？、（）【】《》“”‘’…·]/.test(s)) return false;
  if (!/[/.\\]/.test(s)) return false;
  return true;
}

/** 把"不像路径的 file 节点"降成 concept：不掉信息、不再参与 1 跳扩展。 */
export function demoteBadFileKinds(db) {
  const rows = db.prepare("SELECT key, name FROM entity WHERE kind='file'").all();
  const bad = rows.filter((r) => !isPathLikeName(r.name) && !isPathLikeName(r.key));
  if (!bad.length) return { demoted: 0, scanned: rows.length };
  const upd = db.prepare("UPDATE entity SET kind='concept' WHERE key=?");
  db.exec('BEGIN');
  try {
    for (const r of bad) upd.run(r.key);
    db.exec('COMMIT');
  } catch { db.exec('ROLLBACK'); return { demoted: 0, scanned: rows.length }; }
  return { demoted: bad.length, scanned: rows.length };
}

/** 一个名字能不能当"同一个地方"的专名（2026-12-13，ADR-0053 补）。
 *  来由：kind 标注在真库里不可靠——"answered 布尔"被标成 project、"复读闸门"被标成 tool，
 *  按 kind 取专名会把话题词当真名。判据落在名字本身：无中文、无空白、像标识符/路径/端点。 */
export function isHandleName(name) {
  const s = String(name || '').trim();
  if (!s || s.length > 60) return false;
  if (/\s/.test(s)) return false;
  // 中文文件名（roles/小鲸鱼.md）是合法路径，也是真能连起来的同一个文件；
  // 但"复读闸门""写入"这类中文词没有路径形状，不算专名。
  const pathShaped = /[/\\]/.test(s) && /\.(md|js|mjs|cjs|json|bat|ps1|cmd|sh|yml|yaml|db|txt|log|jsonl)$/i.test(s);
  if (/[\u4e00-\u9fa5]/u.test(s) && !pathShaped) return false;
  return /[/._:$#-]/.test(s) || /^[A-Za-z][A-Za-z0-9_-]*$/.test(s);
}

export function pruneNonEntities(db) {
  const bad = db.prepare('SELECT key FROM entity').all().map((r) => r.key)
    .filter((k) => /[=<>{}]/.test(k) || /^[\d.]+$/.test(k) || !k.trim());
  if (!bad.length) return 0;
  const del = db.prepare('DELETE FROM entity WHERE key = ?');
  const delEdge = db.prepare('DELETE FROM edge WHERE src = ? OR dst = ?');
  const delItem = db.prepare('DELETE FROM item_entity WHERE entity_key = ?');
  db.exec('BEGIN');
  try {
    for (const k of bad) { delEdge.run(k, k); delItem.run(k); del.run(k); }
    db.exec('COMMIT');
  } catch { db.exec('ROLLBACK'); return 0; }
  return bad.length;
}

/** 旧节点 key 的路径归一（2026-12-13，ADR-0047）：库里可能还挂着 `/srv/\qq-bridge\\src\\x.js`
 *  这种写法——那时 entityKey 还没做路径归一。返回需要改名的清单，交给 mergeEntity 执行。 */
export function planKeyMigrations(db) {
  const rows = db.prepare('SELECT key FROM entity').all();
  const out = [];
  for (const r of rows) {
    if (!looksLikePath(r.key)) continue;
    const to = canonicalPath(r.key).toLowerCase();
    if (to && to !== r.key) out.push({ from: r.key, to });
  }
  return out;
}