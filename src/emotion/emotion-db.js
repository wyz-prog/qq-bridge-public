/**
 * 情绪数据库（2026-10-30）
 *
 * 为什么从 JSON 换成 SQLite：
 *   · 情绪要**按人**记了。原来一个会话一份，群聊里十个人共用一份情绪档案，
 *     张三骂她、李四哄她，最后搅成同一坨 —— 这是「因人而异」最大的障碍。
 *   · 她要能**自己查**。JSON 只能整份读回来再自己筛；有了 SQL 她能问
 *     「这两天谁惹我生气」「我今天被夸了几次」「我跟他多久没说话了」。
 *   · 事件要有**流水**。对话优美地解释「你为什么对我这么冷淡」需要有据可查，
 *     而不是凭当前那几个浮动的数字。
 *
 * 用 Node 自带的 node:sqlite（v22 起可用），不引第三方依赖 —— 少一个
 * 原生编译包，就少一个「换机器跑不起来」的坑。
 *
 * 分层（这是整个设计的关键）：
 *   mood      整体心情。不针对任何人，是她此刻的底色。熬夜、被网暴、连轴转都会改它。
 *   feeling   她对某个具体的人的情绪。张三惹她只对张三生效。
 *   见到某人时的实际情绪 = 对这个人的情绪 与 整体心情 的加权混合，
 *   权重取决于亲疏 —— 越在意的人，被整体心情波及得越多；陌生人几乎不受影响。
 *
 * 本模块只管**存取与查询**，情绪怎么算、多久衰减一半，全在 emotion-lib.js。
 */
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

import { EMOTION_KEYS, resolveEmotionConfig } from './emotion-lib.js';

/** 默认 20 分一档溢出权重的基础值，具体数值在 config 里可调。 */
const DEFAULT_SPILLOVER = 0.25;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS person (
  qq           TEXT PRIMARY KEY,
  name         TEXT NOT NULL DEFAULT '',
  alias        TEXT NOT NULL DEFAULT '',
  first_seen   INTEGER NOT NULL,
  last_seen    INTEGER NOT NULL,
  interactions INTEGER NOT NULL DEFAULT 0,
  note         TEXT NOT NULL DEFAULT '',
  circle       TEXT NOT NULL DEFAULT '',
  tags         TEXT NOT NULL DEFAULT '[]'
);

-- 人物之间的关系（2026-11-19）：A 和 B 是什么关系、谁跟谁熟/有梁子。
-- 与 feeling 的分工：feeling 记「她对这个人的感觉」（她↔对方），
-- person_relation 记「她记得的、别人之间的关系」（对方↔对方），两者互不覆盖。
CREATE TABLE IF NOT EXISTS person_relation (
  from_qq    TEXT NOT NULL,
  to_qq      TEXT NOT NULL,
  kind       TEXT NOT NULL,
  note       TEXT NOT NULL DEFAULT '',
  weight     REAL NOT NULL DEFAULT 1.0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (from_qq, to_qq, kind)
);
CREATE INDEX IF NOT EXISTS idx_person_relation_to ON person_relation (to_qq);

CREATE TABLE IF NOT EXISTS feeling (
  qq         TEXT NOT NULL,
  dim        TEXT NOT NULL,
  value      REAL NOT NULL,
  baseline   REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (qq, dim)
);

CREATE TABLE IF NOT EXISTS mood (
  dim        TEXT PRIMARY KEY,
  value      REAL NOT NULL,
  baseline   REAL NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS event_log (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  at      INTEGER NOT NULL,
  qq      TEXT,
  conv    TEXT,
  type    TEXT NOT NULL,
  cause   TEXT NOT NULL DEFAULT '',
  deltas  TEXT NOT NULL DEFAULT '{}'
);

CREATE INDEX IF NOT EXISTS idx_event_at  ON event_log (at DESC);
CREATE INDEX IF NOT EXISTS idx_event_qq  ON event_log (qq, at DESC);
CREATE INDEX IF NOT EXISTS idx_event_type ON event_log (type, at DESC);

-- 完整记录镜像（2026-10-30）
-- feeling/mood 那两张表只存 8 个浮点数，够 SQL 查询用，但**不够还原一条记录**：
--   · history：同类型事件 10 分钟内要递减（连骂十句不该每次都满额），丢了就等于没去重；
--   · circadianAt：昼夜漂移的时间锚点，丢了每次读都会「瞬间跳到当前水位」而不是平滑爬。
-- 所以另开两张表存整条记录的 JSON；8 维表继续保留，专门服务「她能自己查」的 SQL。
CREATE TABLE IF NOT EXISTS person_state (
  qq         TEXT PRIMARY KEY,
  record     TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mood_state (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  record     TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 旧账本（emotion.json）迁入的按会话情绪 + 被冷落闸门状态（2026-11-23）。
-- 为什么单开一张表而不是塞进 mood_state：旧账按会话 key 分桶（self / private:QQ /
-- group:群号），一条一条独立衰减与计数；mood_state 是「她此刻整体心情」单行，
-- 两者语义不同，合在一起会让「按人/按会话」的账互相覆盖。
-- 这张表只服务 createEmotionStore 的 load/save，逻辑一行不改，纯换存储后端。
CREATE TABLE IF NOT EXISTS emotion_legacy (
  key        TEXT PRIMARY KEY,
  record     TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
`;

function clamp(v, lo = 0, hi = 100) {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return Math.max(lo, Math.min(hi, n));
}

function parseDeltas(raw) {
  try {
    const obj = JSON.parse(String(raw || '{}'));
    return obj && typeof obj === 'object' ? obj : {};
  } catch {
    return {};
  }
}

export function createEmotionDb(filePath, { log = () => {}, readOnly = false } = {}) {
  let db = null;
  let usable = false;

  try {
    if (readOnly) {
      // 只读模式给查询进程（MCP 工具）用：不建表、不切 WAL、不抢写锁。
      // 库还没被桥接创建出来时直接打不开，属于正常情况（安静降级）。
      db = new DatabaseSync(filePath, { readOnly: true });
      db.prepare('SELECT 1').get();
      usable = true;
    } else {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      db = new DatabaseSync(filePath);
      // WAL：读不阻塞写，桥接每轮都读_atomic 快照，不能被事件写入卡住。
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('PRAGMA synchronous = NORMAL');
      db.exec(SCHEMA);
      // 旧库补列（2026-11-19）：CREATE TABLE IF NOT EXISTS 不会给已有表加列，
      // 老库里的 person 没有 circle/tags —— 不迁移就会在第一次读时报 no such column。
      try {
        const cols = new Set(db.prepare('PRAGMA table_info(person)').all().map((c) => c.name));
        if (!cols.has('circle')) db.exec("ALTER TABLE person ADD COLUMN circle TEXT NOT NULL DEFAULT ''");
        if (!cols.has('tags')) db.exec("ALTER TABLE person ADD COLUMN tags TEXT NOT NULL DEFAULT '[]'");
      } catch (error) {
        log(`[情绪库] 人物表补列失败（按旧结构继续）：${error?.message ?? error}`);
      }
      usable = true;
    }
  } catch (error) {
    log(`[情绪库] SQLite 不可用，退回只读空实现：${error?.message ?? error}`);
    db = null;
    usable = false;
  }

  // ── 内部小工具 ──────────────────────────────────────────────────────────
  // bump=true 才算「一次互动」。recordEvent 也要保证人物存在，但一条消息可能
  // 同时触发「被骂 + 被夸」等多个事件，若每次事件都 +1，互动数就会虚高，
  // 而互动数直接喂给亲疏计算 —— 等于把「聊两句但戏很多」的人当成熟人。
  function ensurePerson(qq, name, now, bump = true) {
    if (!db) return;
    try {
      if (bump) {
        // INSERT 时 interactions 记 1：既然已经见到这个人，那就已经算一次互动，
        // 不该等第二次打招呼才开始计数。
        db.prepare(
          `INSERT INTO person (qq, name, first_seen, last_seen, interactions)
           VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(qq) DO UPDATE SET
             last_seen = excluded.last_seen,
             interactions = person.interactions + 1,
             name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE person.name END`
        ).run(String(qq), String(name ?? ''), now, now);
      } else {
        db.prepare(
          `INSERT INTO person (qq, name, first_seen, last_seen, interactions)
           VALUES (?, ?, ?, ?, 0)
           ON CONFLICT(qq) DO UPDATE SET
             last_seen = excluded.last_seen,
             name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE person.name END`
        ).run(String(qq), String(name ?? ''), now, now);
      }
    } catch (error) {
      log(`[情绪库] 更新人物失败：${error?.message ?? error}`);
    }
  }

  return {
    get available() {
      return usable;
    },

    /**
     * 记录一次人际互动：顺带维护「这个人」的存在感。
     * @param {string} qq 对方 QQ（群聊里传成员 QQ，不是群号）
     * @param {string} name 对方显示名
     */
    touchPerson(qq, name = '', now = Date.now()) {
      if (!usable || !qq) return;
      try {
        ensurePerson(String(qq), name, now);
      } catch (error) {
        log(`[情绪库] 更新人物失败：${error?.message ?? error}`);
      }
    },

    /** 读某人的档案（没有则 null）。 */
    personRow(qq) {
      if (!usable || !qq) return null;
      try {
        return db.prepare('SELECT * FROM person WHERE qq = ?').get(String(qq)) ?? null;
      } catch {
        return null;
      }
    },

    /** 读她对某个人的 8 维情绪；没见过的人返回 null。 */
    feelingRow(qq) {
      if (!usable || !qq) return null;
      try {
        const rows = db.prepare('SELECT dim, value, baseline, updated_at FROM feeling WHERE qq = ?').all(String(qq));
        if (!rows.length) return null;
        const out = {};
        let updatedAt = 0;
        for (const r of rows) {
          out[r.dim] = Number(r.value);
          updatedAt = Math.max(updatedAt, Number(r.updated_at) || 0);
        }
        return { emotions: out, updatedAt };
      } catch {
        return null;
      }
    },

    /** 写回她对某个人的 8 维情绪。 */
    writeFeeling(qq, emotions, cfg, now = Date.now()) {
      if (!usable || !qq) return false;
      const ecfg = cfg || resolveEmotionConfig({});
      try {
        const stmt = db.prepare(
          `INSERT INTO feeling (qq, dim, value, baseline, updated_at) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(qq, dim) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        );
        for (const dim of EMOTION_KEYS) {
          const v = clamp(emotions?.[dim] ?? ecfg.baseline[dim]);
          stmt.run(String(qq), dim, v, Number(ecfg.baseline[dim]) || 0, now);
        }
        return true;
      } catch (error) {
        log(`[情绪库] 写入情绪失败：${error?.message ?? error}`);
        return false;
      }
    },

    /** 整体心情。缺行按配置基线补齐。 */
    moodRow(cfg) {
      const ecfg = cfg || resolveEmotionConfig({});
      const out = {};
      let updatedAt = 0;
      if (usable) {
        try {
          const rows = db.prepare('SELECT dim, value, updated_at FROM mood').all();
          for (const r of rows) {
            out[r.dim] = Number(r.value);
            updatedAt = Math.max(updatedAt, Number(r.updated_at) || 0);
          }
        } catch {}
      }
      for (const dim of EMOTION_KEYS) if (out[dim] == null) out[dim] = Number(ecfg.baseline[dim]) || 0;
      return { emotions: out, updatedAt };
    },

    writeMood(emotions, cfg, now = Date.now()) {
      if (!usable) return false;
      const ecfg = cfg || resolveEmotionConfig({});
      try {
        const stmt = db.prepare(
          `INSERT INTO mood (dim, value, baseline, updated_at) VALUES (?, ?, ?, ?)
           ON CONFLICT(dim) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
        );
        for (const dim of EMOTION_KEYS) {
          const v = clamp(emotions?.[dim] ?? ecfg.baseline[dim]);
          stmt.run(dim, v, Number(ecfg.baseline[dim]) || 0, now);
        }
        return true;
      } catch (error) {
        log(`[情绪库] 写入整体心情失败：${error?.message ?? error}`);
        return false;
      }
    },

    /**
     * 记一笔情绪事件。这个人-resolution 会连带 touchPerson。
     * @param {{at?:number, qq?:string|null, name?:string, conv?:string, type:string, cause?:string, deltas:object}} e
     */
    recordEvent(e, now = Date.now()) {
      const at = Number(e?.at) || now;
      const deltas = e?.deltas && typeof e.deltas === 'object' ? e.deltas : {};
      try {
        // 事件只负责「确保这个人在档案里」，不涨互动数（见 ensurePerson 注释）。
        if (e?.qq) ensurePerson(String(e.qq), e.name ?? '', at, false);
        if (usable) {
          db.prepare(
            'INSERT INTO event_log (at, qq, conv, type, cause, deltas) VALUES (?, ?, ?, ?, ?, ?)'
          ).run(at, e?.qq ? String(e.qq) : null, e?.conv ? String(e.conv) : null,
            String(e?.type ?? 'unknown'), String(e?.cause ?? ''), JSON.stringify(deltas));
        }
      } catch (error) {
        log(`[情绪库] 记录事件失败：${error?.message ?? error}`);
      }
    },

    /**
     * 查询事件流水 —— 这是「她能自己查」的主入口。
     * @param {{qq?:string, since?:number, until?:number, type?:string, limit?:number}} q
     */
    queryEvents(q = {}) {
      if (!usable) return [];
      const limit = Math.max(1, Math.min(200, Number(q.limit) || 20));
      const clauses = [];
      const args = [];
      if (q.qq) { clauses.push('qq = ?'); args.push(String(q.qq)); }
      if (q.type) { clauses.push('type = ?'); args.push(String(q.type)); }
      if (Number.isFinite(Number(q.since))) { clauses.push('at >= ?'); args.push(Number(q.since)); }
      if (Number.isFinite(Number(q.until))) { clauses.push('at <= ?'); args.push(Number(q.until)); }
      const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
      try {
        return db.prepare(`SELECT * FROM event_log ${where} ORDER BY at DESC LIMIT ?`)
          .all(...args, limit)
          .map((r) => ({
            id: r.id,
            at: r.at,
            qq: r.qq,
            conv: r.conv,
            type: r.type,
            cause: r.cause,
            deltas: parseDeltas(r.deltas)
          }));
      } catch (error) {
        log(`[情绪库] 查询事件失败：${error?.message ?? error}`);
        return [];
      }
    },

    /** 最近互动过的人。 */
    recentPeople(limit = 10) {
      if (!usable) return [];
      try {
        return db.prepare('SELECT qq, name, last_seen, interactions FROM person ORDER BY last_seen DESC LIMIT ?')
          .all(Math.max(1, Math.min(100, limit)))
          .map((r) => ({ qq: r.qq, name: r.name, lastSeen: r.last_seen, interactions: r.interactions }));
      } catch {
        return [];
      }
    },

    /** 她见过的人总数。 */
    peopleCount() {
      if (!usable) return 0;
      try {
        return Number(db.prepare('SELECT COUNT(*) AS n FROM person').get()?.n ?? 0);
      } catch {
        return 0;
      }
    },

    /** 给她起/改备注：多数时候是「她自己」决定怎么称呼对方。 */
    setAlias(qq, alias) {
      if (!usable || !qq) return false;
      try {
        db.prepare('UPDATE person SET alias = ? WHERE qq = ?').run(String(alias ?? '').slice(0, 50), String(qq));
        return true;
      } catch {
        return false;
      }
    },

    /** 全量人物档案（关系网/查询用），按互动量降序。 */
    listPeople(limit = 500) {
      if (!usable) return [];
      const lim = Math.max(1, Math.min(2000, Number(limit) || 500));
      try {
        return db.prepare(
          'SELECT qq, name, alias, interactions, last_seen, note, circle, tags FROM person ORDER BY interactions DESC LIMIT ?'
        ).all(lim);
      } catch {
        // 老库/只读连接还没补列时退到旧结构，别让关系网整张空掉。
        try {
          return db.prepare(
            'SELECT qq, name, alias, interactions, last_seen, note FROM person ORDER BY interactions DESC LIMIT ?'
          ).all(lim).map((r) => ({ ...r, circle: '', tags: '[]' }));
        } catch {
          return [];
        }
      }
    },

    /** 人物之间的关系边（A↔B），可按 from 过滤。 */
    listRelations({ from = '', limit = 500 } = {}) {
      if (!usable) return [];
      try {
        const lim = Math.max(1, Math.min(2000, Number(limit) || 500));
        if (from) {
          return db.prepare('SELECT * FROM person_relation WHERE from_qq = ? ORDER BY updated_at DESC LIMIT ?')
            .all(String(from), lim);
        }
        return db.prepare('SELECT * FROM person_relation ORDER BY updated_at DESC LIMIT ?').all(lim);
      } catch {
        return [];
      }
    },

    /**
     * 写一条人物关系（她手动记）。同一对 (from,to,kind) 覆盖 note/weight。
     * 只写关系，不碰 feeling / affinity —— 两条账互不覆盖。
     */
    upsertRelation({ from, to, kind, note = '', weight = 1, now = Date.now() } = {}) {
      if (!usable || !from || !to || !kind) return false;
      if (String(from) === String(to)) return false;
      try {
        db.prepare(
          `INSERT INTO person_relation (from_qq, to_qq, kind, note, weight, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(from_qq, to_qq, kind) DO UPDATE SET
             note = excluded.note, weight = excluded.weight, updated_at = excluded.updated_at`
        ).run(String(from), String(to), String(kind).slice(0, 30), String(note ?? '').slice(0, 300),
          Number.isFinite(Number(weight)) ? Number(weight) : 1, Number(now) || Date.now());
        return true;
      } catch (error) {
        log(`[情绪库] 写人物关系失败：${error?.message ?? error}`);
        return false;
      }
    },

    /** 改人物档案的圈层/标签/备注（空值不动）。 */
    setPersonProfile(qq, { circle, tags, note, alias } = {}) {
      if (!usable || !qq) return false;
      const sets = [];
      const args = [];
      if (circle !== undefined) { sets.push('circle = ?'); args.push(String(circle ?? '').slice(0, 20)); }
      if (tags !== undefined) {
        const list = Array.isArray(tags) ? tags : String(tags ?? '').split(/[,，\s]+/);
        sets.push('tags = ?');
        args.push(JSON.stringify(list.map((t) => String(t).trim()).filter(Boolean).slice(0, 20)));
      }
      if (note !== undefined) { sets.push('note = ?'); args.push(String(note ?? '').slice(0, 300)); }
      if (alias !== undefined) { sets.push('alias = ?'); args.push(String(alias ?? '').slice(0, 50)); }
      if (!sets.length) return false;
      try {
        db.prepare(`UPDATE person SET ${sets.join(', ')} WHERE qq = ?`).run(...args, String(qq));
        return true;
      } catch (error) {
        log(`[情绪库] 改人物档案失败：${error?.message ?? error}`);
        return false;
      }
    },

    // ── 完整记录镜像：保留 history / circadianAt，供情绪算法无损接续 ──────────
    loadPersonRecord(qq) {
      if (!usable || !qq) return null;
      try {
        const row = db.prepare('SELECT record FROM person_state WHERE qq = ?').get(String(qq));
        if (!row) return null;
        const rec = JSON.parse(String(row.record || 'null'));
        return rec && rec.emotions ? rec : null;
      } catch {
        return null;
      }
    },

    savePersonRecord(qq, rec, now = Date.now()) {
      if (!usable || !qq || !rec) return false;
      try {
        db.prepare(
          `INSERT INTO person_state (qq, record, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(qq) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`
        ).run(String(qq), JSON.stringify(rec), now);
        return true;
      } catch (error) {
        log(`[情绪库] 保存人物记录失败：${error?.message ?? error}`);
        return false;
      }
    },

    loadMoodRecord() {
      if (!usable) return null;
      try {
        const row = db.prepare('SELECT record FROM mood_state WHERE id = 1').get();
        if (!row) return null;
        const rec = JSON.parse(String(row.record || 'null'));
        return rec && rec.emotions ? rec : null;
      } catch {
        return null;
      }
    },

    saveMoodRecord(rec, now = Date.now()) {
      if (!usable || !rec) return false;
      try {
        db.prepare(
          `INSERT INTO mood_state (id, record, updated_at) VALUES (1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`
        ).run(JSON.stringify(rec), now);
        return true;
      } catch (error) {
        log(`[情绪库] 保存整体心情失败：${error?.message ?? error}`);
        return false;
      }
    },

    // ── 旧账本迁入的按会话状态（2026-11-23）────────────────────────────────
    // 给 createEmotionStore 当存储后端用：键＝会话 key，值＝那条 conversation 记录。
    // 读全部用于一次性迁移核对，读单条/写单条供运行期 load/save。
    loadLegacy(key) {
      if (!usable || !key) return null;
      try {
        const row = db.prepare('SELECT record FROM emotion_legacy WHERE key = ?').get(String(key));
        if (!row) return null;
        const rec = JSON.parse(String(row.record || 'null'));
        return rec && typeof rec === 'object' ? rec : null;
      } catch { return null; }
    },

    saveLegacy(key, rec, now = Date.now()) {
      if (!usable || !key || !rec) return false;
      try {
        db.prepare(
          `INSERT INTO emotion_legacy (key, record, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET record = excluded.record, updated_at = excluded.updated_at`
        ).run(String(key), JSON.stringify(rec), now);
        return true;
      } catch (error) {
        log(`[情绪库] 保存旧账会话失败：${error?.message ?? error}`);
        return false;
      }
    },

    allLegacyKeys() {
      if (!usable) return [];
      try { return db.prepare('SELECT key FROM emotion_legacy ORDER BY key').all().map((r) => r.key); }
      catch { return []; }
    },

    close() {
      try { db?.close(); } catch {}
      db = null;
      usable = false;
    }
  };
}

/**
 * 见到某人时她的**实际情绪**。
 *
 * 纯函数，不碰数据库 —— 方便离线测，也让「组合规则」这一层能被单独调。
 *
 * 亲疏怎么定溢出权重：
 *   stranger（没档案）→ 几乎只看整体心情，因为没有「对他」的情绪可言；
 *   熟人 → 对这个人的情绪占主导，但整体心情仍会渗进来一部分。
 * 这是刻意的不对称：被陌生人骂会让她整体不爽，见到熟人时那点不爽还在；
 * 而被熟人哄好之后，她跟别人说话也跟着轻快起来 —— 后者就是「波及到别人」的机制。
 *
 * @param {object|null} feeling 对这个人的情绪（null = 没见过）
 * @param {object} mood 整体心情
 * @param {{spillover?:number, closeness?:number, cfg?:object}} opts
 *   closeness 0~1：0 = 陌生人，1 = 很亲近
 */
export function effectiveEmotion(feeling, mood, opts = {}) {
  const cfg = opts.cfg || resolveEmotionConfig({});
  const spill = Math.max(0, Math.min(1, Number(opts.spillover ?? DEFAULT_SPILLOVER)));
  const closeness = Math.max(0, Math.min(1, Number(opts.closeness) ?? (feeling ? 0.6 : 0)));
  const out = {};
  for (const dim of EMOTION_KEYS) {
    const neutral = Number(cfg.baseline[dim]) || 0;
    const m = clamp(mood?.emotions?.[dim] ?? neutral);
    if (!feeling || !feeling.emotions) {
      // 没见过的人：整体心情占七成、中性基线托三成。
      // 为什么不是对半开：对半开时，「心情不好见谁都烦」几乎体现不出来 ——
      // 她明明憋着火，见到陌生人却还是那张平和的脸。但也不能全给心情：
      // 陌生人没惹她，不该替她今天所有的坏情绪付全款。七三是这个平衡点。
      out[dim] = clamp(m * 0.7 + neutral * 0.3);
      continue;
    }
    const f = clamp(feeling.emotions[dim] ?? neutral);
    // 关系越近，整体心情渗进来的比例越大
    const w = spill * (0.4 + closeness * 0.6);
    out[dim] = clamp(f * (1 - w) + m * w);
  }
  return out;
}

/**
 * 一次事件如何同时改「对这个人的情绪」和「整体心情」。
 *
 * 分配比例：大部分留在这个人身上（人际的账算在人际上），少部分漏到整体心情。
 * 漏多少由 closeness 决定 —— 越在意的人，越能把她的整体心情搅动起来。
 * 被在意的人骂，整体心情掉得比被路人骂多得多。这是符合直觉的。
 *
 * @param {object} deltas 例如 { anger: 28, joy: -7 }
 * @param {{closeness?:number, leakage?:number}} opts leakage 0~1 控制漏到整体心情的比例
 */
export function splitDeltas(deltas, opts = {}) {
  const closeness = Math.max(0, Math.min(1, Number(opts.closeness ?? 0.6)));
  const leakage = Math.max(0, Math.min(1, Number(opts.leakage ?? 0.3)));
  const personal = {};
  const global = {};
  for (const [dim, d] of Object.entries(deltas || {})) {
    const value = Number(d);
    if (!Number.isFinite(value) || value === 0) continue;
    const leak = leakage * (0.35 + closeness * 0.65);
    personal[dim] = Math.round(value * (1 - leak) * 100) / 100;
    global[dim] = Math.round(value * leak * 100) / 100;
  }
  return { personal, global };
}
