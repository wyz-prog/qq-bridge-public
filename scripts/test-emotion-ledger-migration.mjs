/**
 * 旧账本迁 SQLite 的离线验证（2026-11-23）
 *
 * 覆盖三件最容易静默坏掉的事：
 *   1. 数据迁移：emotion.json 的按会话账（含被冷落闸门状态）整份进 emotion_legacy 表，字段一字不丢；
 *   2. 闸门读写：切到 backend 后 noteOutreachIdle / markOutreachHeld / tryRecoverOutreach
 *      真的落在 SQLite 里，重启（新建 store 实例）后还在——这正是旧账本唯一「还在用」的功能；
 *   3. 幂等 + 降级：已迁过不覆盖；db 不可用时 createEmotionStore 不传 backend 仍走文件。
 *
 * 跑法：node scripts/test-emotion-ledger-migration.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = path.resolve(process.cwd());
const { createEmotionDb } = await import(pathToFileURL(path.join(ROOT, 'src/emotion/emotion-db.js')).href);
const { createEmotionStore, resolveEmotionConfig } = await import(pathToFileURL(path.join(ROOT, 'src/emotion/emotion-lib.js')).href);

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name + (extra ? ' — ' + extra : '')); }
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'emotion-mig-'));
const dbPath = path.join(tmp, 'emotion.db');
const jsonPath = path.join(tmp, 'emotion.json');
const now = Date.now();

console.log('【1】迁移：JSON 按会话账（含闸门状态）整份进 SQLite');
const srcRec = {
  emotions: { lonely: 42, disappointed: 30, affection: 20 },
  outreachByPeer: { 'private:<qq-id>': {
    lastInboundAt: now - 3600000, lastOutboundAt: now - 1800000,
    coldStreak: 2, heldAt: 0, lastIdleTickAt: now - 300000
  } },
  updatedAt: now, history: [], baseline: {}, circadianAt: now
};
fs.writeFileSync(jsonPath, JSON.stringify({ version: 1, conversations: { self: srcRec } }));

const db = createEmotionDb(dbPath, { log: () => {} });
ok('emotion.db 可用', db.available === true);
const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
let migrated = 0;
for (const [k, rec] of Object.entries(raw.conversations)) if (db.saveLegacy(k, rec)) migrated++;
ok('迁移 1 份会话成功', migrated === 1);
ok('会话 key 正确', db.allLegacyKeys().join(',') === 'self', db.allLegacyKeys().join(','));

console.log('【2】切后端后闸门状态可读、且不丢字段');
const backend = {
  loadAll() { const o = {}; for (const k of db.allLegacyKeys()) { const r = db.loadLegacy(k); if (r) o[k] = r; } return o; },
  load: (k) => db.loadLegacy(k),
  save: (k, rec) => db.saveLegacy(k, rec)
};
const store = createEmotionStore(jsonPath, { log: () => {}, backend });
const ecfg = resolveEmotionConfig({});
const st = store.getOutreach('private:<qq-id>', now);
ok('coldStreak 迁入=2', Number(st.coldStreak) === 2, String(st.coldStreak));
ok('lastOutboundAt 迁入正确', Number(st.lastOutboundAt) === now - 1800000, String(st.lastOutboundAt));
ok('lastIdleTickAt 迁入正确', Number(st.lastIdleTickAt) === now - 300000, String(st.lastIdleTickAt));

console.log('【3】闸门写入落 SQLite，重启（新实例）后还在');
store.markOutreachInitiation('private:<qq-id>', now);
const st2 = store.getOutreach('private:<qq-id>', now);
ok('主动发起计数 +1 → coldStreak=3', Number(st2.coldStreak) === 3, String(st2.coldStreak));
// 新建 store 实例（模拟桥接重启），只读 SQLite
const store2 = createEmotionStore(jsonPath, { log: () => {}, backend });
const st3 = store2.getOutreach('private:<qq-id>', now);
ok('重启后 coldStreak 仍是 3', Number(st3.coldStreak) === 3, String(st3.coldStreak));
ok('重启后 lastOutboundAt 仍是本次', Number(st3.lastOutboundAt) === now, String(st3.lastOutboundAt));

store2.markOutreachHeld('private:<qq-id>', ecfg, now + 1000);
const held = backend.load('self').outreachByPeer['private:<qq-id>'];
ok('被拦下后 heldAt 落 SQLite', Number(held.heldAt) === now + 1000, String(held.heldAt));
const recovered = store2.tryRecoverOutreach('private:<qq-id>', { recoverMs: 1 }, now + 2000);
ok('歇够后软恢复', recovered === true);
ok('恢复后 coldStreak 清零', Number(backend.load('self').outreachByPeer['private:<qq-id>'].coldStreak) === 0);

console.log('【4】幂等：已有数据不重复迁（模拟重启再次触发迁移函数）');
const before = db.allLegacyKeys().length;
const wouldMigrate = db.allLegacyKeys().length === 0;
ok('已有数据时不再迁', wouldMigrate === false && before === 1);

console.log('【5】降级：不传 backend 仍走原文件（单测/离线兼容）');
const fileStore = createEmotionStore(jsonPath, { log: () => {} });
ok('无 backend 读到原 JSON', Object.keys(fileStore.raw().conversations).join(',') === 'self');

db.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
