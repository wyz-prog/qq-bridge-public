// B2 现场快照的落盘口径（2026-12-12）
//
// 这段从 bridge.js 抽出来（见 src/dsh-snapshot.js 头注释），抽的时候只有"行数没涨"这个证据，
// 没有证明"行为没变"。这个测试补上：正常采集、probe 失败、probe 抛异常三种情况都要落一行，
// 且异常不能往外抛（快照失败绝不影响主探测流程，这是原来那条 catch 的承诺）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { recordDshUnavailable } from '../src/dsh/dsh-snapshot.js';

let pass = 0;
let fail = 0;
const ok = (c, m) => { if (c) { pass += 1; console.log(`  ✓ ${m}`); } else { fail += 1; console.error(`  ✗ ${m}`); } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-snap-'));
const file = path.join(dir, 'dsh-unavailable-snapshot.jsonl');
const read = () => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// ① 正常：probe 返回端口听感
await recordDshUnavailable({
  stateDir: dir, errMsg: 'ECONNREFUSED', failStreak: 3,
  probe: async () => ({ kind: 'listen', detail: '127.0.0.1:3100 在听' }),
  apiBase: 'http://127.0.0.1:3100', convs: 7,
});
let rows = read();
ok(rows.length === 1, '正常采集落 1 行');
ok(rows[0]?.err === 'ECONNREFUSED' && rows[0]?.failStreak === 3, '错误与连续失败次数写入');
ok(rows[0]?.host === '127.0.0.1:3100', 'apiBase 解析出 host');
ok(rows[0]?.portKind === 'listen' && String(rows[0]?.portDetail).includes('3100'), '端口听感写入');
ok(rows[0]?.convs === 7, '会话数写入');

// ② probe reject：不抛、照样落一行、端口字段留空
let threw = false;
try {
  await recordDshUnavailable({ stateDir: dir, errMsg: 'x', failStreak: 1, probe: async () => { throw new Error('probe 挂了'); }, apiBase: '', convs: 0 });
} catch { threw = true; }
rows = read();
ok(!threw, 'probe reject 不往外抛');
ok(rows.length === 2 && rows[1]?.portKind === '' && rows[1]?.host === '', 'probe 失败仍落一行、端口字段留空');

// ③ apiBase 非法 URL：host 留空，不抛
threw = false;
try {
  await recordDshUnavailable({ stateDir: dir, errMsg: 'y', failStreak: 2, probe: null, apiBase: '::不是URL::', convs: -1 });
} catch { threw = true; }
rows = read();
ok(!threw && rows.length === 3, 'apiBase 非法时仍落一行');

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${pass} passed / ${fail} failed`);
process.exit(fail ? 1 : 0);