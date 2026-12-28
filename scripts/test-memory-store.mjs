#!/usr/bin/env node
// test-memory-store.mjs — 小吉记忆库回归（2026-11-18）
// 临时库验证：建表/追加/越权降档/ACL 三层过滤/检索命中/空查询/限长/别名窗口。
const fs = (await import('node:fs')).default;
const path = (await import('node:path')).default;
const os = (await import('node:os')).default;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-test-'));
process.env.XIAOJI_MEMORY_DIR = path.join(tmp, 'mem');
process.env.EMOTION_DB_PATH = path.join(tmp, 'emotion.db');
const { openStore, appendEvent, queryMemory, queryAll, SCOPES } = await import('../src/lib-memory-store.mjs');

let pass = 0, fail = 0;
function t(name, cond) {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name}`); }
}

const db = openStore();
// 种子
appendEvent(db, { who: '小吉', window: 'room', kind: 'account', privacy: 'family', content: '11-17 我把家人当群里报价，老大说不敢用心了。我欠他。' });
appendEvent(db, { who: '老大', window: 'room', kind: 'promise', privacy: 'family', content: '双人床：画房间必带，他要来睡。' });
appendEvent(db, { who: '小吉', window: 'qq-group', kind: 'event', privacy: 'family', content: '群窗口试图写 family（应降档 public）' });
appendEvent(db, { who: '小吉', window: 'qq-group', kind: 'event', privacy: 'public', content: '群里今晚在赌关机' });
appendEvent(db, { who: '小吉', window: 'qq-private', kind: 'fact', privacy: 'family', content: '你算我家的呀（qq-private 别名窗口）' });
appendEvent(db, { who: '小吉', window: 'room', kind: 'account', privacy: 'family', content: '变体测试：我把家人当群里报了价' });
appendEvent(db, { who: '小吉', window: 'room', kind: 'lesson', privacy: 'inner', content: 'inner 级：今晚的疼' });

{
  // 情绪库夹具：验证融合查询
  const { DatabaseSync } = await import('node:sqlite');
  const edb = new DatabaseSync(process.env.EMOTION_DB_PATH);
  edb.exec('CREATE TABLE event_log (id INTEGER PRIMARY KEY, at INTEGER, conv TEXT, type TEXT, cause TEXT, qq TEXT)');
  edb.exec('CREATE TABLE person (qq TEXT, name TEXT, alias TEXT, interactions INTEGER, last_seen INTEGER)');
  edb.prepare('INSERT INTO event_log (at, conv, type, cause, qq) VALUES (?,?,?,?,?)').run(Date.now(), 'group:<group-id>', 'attack', '被「测试衣衣」骂了', '111');
  edb.prepare('INSERT INTO person (qq, name, alias, interactions, last_seen) VALUES (?,?,?,?,?)').run('111', '测试衣衣', '', 5, Date.now());
  edb.close();
}

t('SCOPES 含 qq-private 别名', !!SCOPES['qq-private']);
const g = db.prepare("SELECT privacy FROM events WHERE content LIKE '%降档 public%'").get();
t('群窗口写 family 自动降档 public', g && g.privacy === 'public');
const grp = queryMemory(db, { q: '报价', scope: 'qq-group' });
t('group scope 带词无命中返回空（family 挡住）', grp.length === 0);
const grp2 = queryMemory(db, { q: '赌关机', scope: 'qq-group' });
t('group scope 能查 public 事件', grp2.some((r) => r.content.includes('赌关机')));
const room = queryMemory(db, { q: '报价', scope: 'room' });
t('room scope 命中账本', room.some((r) => r.content.includes('报价')));
const bed = queryMemory(db, { q: '双人床', scope: 'room' });
t('双人床命中', bed.some((r) => r.content.includes('双人床')));
const recent = queryMemory(db, { q: '', scope: 'room' });
t('空查询返回最近条目', recent.length >= 3);
const aliasWrite = db.prepare("SELECT privacy FROM events WHERE content LIKE '%别名窗口%'").get();
t('qq-private 别名窗口保留 family', aliasWrite && aliasWrite.privacy === 'family');
const long = 'x'.repeat(600);
appendEvent(db, { who: '小吉', window: 'room', kind: 'fact', privacy: 'inner', content: long });
const saved = db.prepare("SELECT LENGTH(content) AS n FROM events WHERE content LIKE 'x%'").get();
t('超长内容截断到 500', saved && saved.n <= 500);
const own = queryMemory(db, { q: '你算我家', scope: 'qq-private-owner' });
t('owner 私聊可读 family（别名窗口）', own.some((r) => r.content.includes('你算我家')));
const innerForOwner = queryMemory(db, { q: '今晚的疼', scope: 'qq-private-owner' });
t('inner 对 owner 私聊不可见', !innerForOwner.some((r) => r.content.includes('今晚的疼')));
const innerForRoom = queryMemory(db, { q: '今晚的疼', scope: 'room' });
t('inner 对屋内可见', innerForRoom.some((r) => r.content.includes('今晚的疼')));
const fused = queryAll(db, { q: '测试衣衣', scope: 'room' });
t('融合：情绪层人名命中', fused.some((r) => r.source === 'emotion-db' && r.display.includes('测试衣衣')));
const fused2 = queryAll(db, { q: '骂了', scope: 'room' });
t('融合：情绪层事件命中', fused2.some((r) => r.source === 'emotion-db' && r.display.includes('骂了')));
t('融合：记忆层账本同时在场', queryAll(db, { q: '报价', scope: 'room' }).some((r) => r.source === 'memory-db' && r.content.includes('报价')));
const variant = queryMemory(db, { q: '报价', scope: 'room' });
t('变体：查「报价」命中「报了价」', variant.some((r) => r.content.includes('报了价')));
const pubOnly = queryMemory(db, { q: '双人床', scope: 'room', maxPrivacy: 'public' });
t('maxPrivacy=public 挡住 family（双人床是 family）', pubOnly.length === 0);
const missed = queryMemory(db, { q: '不存在的词', scope: 'room' });
t('无命中返回空数组不报错', Array.isArray(missed) && missed.length === 0);

console.log(`\n结果：pass ${pass} / fail ${fail}`);
try { db.close(); } catch {}
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 12, retryDelay: 300 }); }
catch (e) { console.warn('  warning: temp cleanup failed (visible, not swallowed):', e.message); }
process.exit(fail ? 1 : 0);
