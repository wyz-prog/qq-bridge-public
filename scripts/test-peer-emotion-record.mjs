// 对方情绪落账测试（2026-11-19）
// 守：recordPeerEmotion 只写 event_log（peer_emotion），不碰 feeling/mood，
//     可按人/类型查回，异常降级不抛。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createPeopleEmotion } from '../src/emotion/emotion-people.js';
import { readEmotion } from '../src/emotion/emotion-read-lib.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peeremo-'));
const dbPath = path.join(dir, 'emotion.db');
const quiet = () => {};
const T0 = new Date(2026, 10, 19, 2, 0, 0).getTime();
const pe = createPeopleEmotion({ dbPath, log: quiet });

let passed = 0;
function ok(cond, label) { assert.ok(cond, label); passed++; console.log('  ✓ ' + label); }

console.log('── 落账与查询 ──');
const anger = readEmotion('气死我了！');
ok(pe.recordPeerEmotion(anger, { qq: '20001', name: '张三', conv: 'group:9', at: T0 }), '写入成功');
pe.recordPeerEmotion(readEmotion('我好担心'), { qq: '20001', name: '张三', conv: 'group:9', at: T0 + 1000 });
pe.recordPeerEmotion(readEmotion('太好了'), { qq: '30002', name: '李四', conv: 'private:30002', at: T0 + 2000 });

const zhang = pe.selfQuery({ action: 'events', qq: '20001', type: 'peer_emotion', limit: 20 });
ok(zhang.events.length === 2, '张三两条对方情绪事件查得到');
ok(zhang.events.every((e) => e.type === 'peer_emotion'), '类型都是 peer_emotion');
ok(zhang.events.some((e) => e.cause === '生气'), 'cause 记录情绪标签');

const li = pe.selfQuery({ action: 'events', qq: '30002', type: 'peer_emotion', limit: 20 });
ok(li.events.length === 1 && li.events[0].cause === '开心', '按人隔离：李四一条开心');

console.log('── 不污染她自己的情绪账 ──');
const before = pe.snapshot({ qq: '88888', at: T0 });
pe.recordPeerEmotion(readEmotion('气死我了！'), { qq: '88888', name: '测试', at: T0 });
const after = pe.snapshot({ qq: '88888', at: T0 });
ok(after.feeling.anger === before.feeling.anger, '对方发火没有加到她自己的 anger（前后相等）');
ok(pe.recordPeerEmotion(null, { qq: '20001' }) === false, '空读数不写库');
ok(pe.recordPeerEmotion({ key: 'joy' }, {}) === true, '单字段读数也能写（容错）');

pe.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n✓ 对方情绪落账测试：全部通过（${passed} 项）`);
