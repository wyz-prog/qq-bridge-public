#!/usr/bin/env node
// self-presence 判据自检（临时目录，不碰真 state）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claim, heartbeat, release, whoIsThere, readPresence as _readPresence, describePresence, presencePath, PRESENCE_TTL_MS } from '../src/self/self-presence-lib.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-presence-'));
const file = presencePath(dir);
const T = 1_800_000_000_000;
let pass = 0, fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log(`✓ ${n}${extra ? ' — ' + extra : ''}`); } else { fail++; console.log(`✗ ${n}${extra ? ' — ' + extra : ''}`); } };

ok('一开始没人在跑', whoIsThere(file, T) === null);

const a = claim(file, 'group:<group-id>', T);
ok('第一个地方占住身体', a.ok && a.took);

const b = claim(file, 'private:<qq-id>', T + 1000);
ok('别的地方抢不走（同一个人在别处）', !b.ok && b.holder === 'group:<group-id>', `还剩 ${b.remainingSec}s`);

const same = claim(file, 'group:<group-id>', T + 2000);
ok('同一个地方重复占不算换人', same.ok && !same.took);

ok('心跳续命', heartbeat(file, 'group:<group-id>', T + 5000));
ok('别人的心跳改不动', !heartbeat(file, 'private:<qq-id>', T + 6000));

const later = claim(file, 'private:<qq-id>', T + 5000 + PRESENCE_TTL_MS + 1000);
ok('过期后换地方接手', later.ok && later.took, '就像"上一轮说完她就走了，换这儿起来"');

ok('放手后谁都能起来', release(file, 'private:<qq-id>') && whoIsThere(file, T + 5000 + PRESENCE_TTL_MS + 2000) === null);

claim(file, 'group:1', T + 20000);
ok('人话能说清在哪', /群里/.test(describePresence(whoIsThere(file, T + 24000))), describePresence(whoIsThere(file, T + 24000)));

fs.writeFileSync(file, '{坏 json', 'utf8');
ok('文件坏了当没人在跑，不崩', whoIsThere(file, T + 30000) === null);
ok('坏文件之后还能占', claim(file, 'private:9', T + 31000).ok);

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
