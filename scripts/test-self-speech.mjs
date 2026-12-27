#!/usr/bin/env node
// self-speech 判据自检（不碰真 state，用临时目录）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { noteSpeech, speechElsewhere, readSpeech, describeSpeechElsewhere, selfSpeechPath } from '../src/self/self-speech-lib.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'self-speech-'));
const file = selfSpeechPath(dir);
const T = 1_800_000_000_000;
let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) { pass++; console.log(`✓ ${name}${extra ? ' — ' + extra : ''}`); } else { fail++; console.log(`✗ ${name}${extra ? ' — ' + extra : ''}`); } };

ok('没有记录 → 别处也不拦', speechElsewhere(file, 'private:1', T) === null);

noteSpeech(file, 'group:<group-id>', T);
ok('记账读回', readSpeech(file)?.key === 'group:<group-id>' && readSpeech(file)?.at === T);

const hit = speechElsewhere(file, 'private:<qq-id>', T + 3000);
ok('3 秒后换地方 → 拦住', !!hit, hit && `等 ${hit.waitSec}s`);
ok('同一处连发 → 放行', speechElsewhere(file, 'group:<group-id>', T + 3000) === null);
ok('12 秒后换地方 → 放行', speechElsewhere(file, 'private:<qq-id>', T + 12000) === null);

const msg = describeSpeechElsewhere({ key: 'group:1', agoSec: 3, waitSec: 9 });
ok('人话里带秒数和"别重试"', /3 秒前.*群里/.test(msg) && /别重试/.test(msg), msg);

fs.writeFileSync(file, '{坏 json', 'utf8');
ok('账本坏行 → 不拦也不会崩', speechElsewhere(file, 'private:1', T) === null);
noteSpeech(file, 'private:9', T);
ok('坏行之后还能写', readSpeech(file)?.key === 'private:9');
ok('文件 0600 权限位（POSIX）', process.platform === 'win32' || (fs.statSync(file).mode & 0o777) === 0o600);

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
