#!/usr/bin/env node
// 收件箱判据自检：合并、排序、过滤自己的话、时间窗、汇总人话。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mergeInbox, summarizeInbox, describeInbox, inboxFromStateFile, socialStatePath } from '../src/self/self-inbox.js';

let pass = 0, fail = 0;
const ok = (n, c, extra = '') => { if (c) { pass++; console.log(`✓ ${n}${extra ? ' — ' + extra : ''}`); } else { fail++; console.log(`✗ ${n}${extra ? ' — ' + extra : ''}`); } };
const T = 1_800_000_000_000;

const state = {
  conversations: {
    'group:1': { unread: [
      { sender: '阿甲', plain: '第一句', time: T - 5000 },
      { sender: '小吉', plain: '我说的', time: T - 4000, isSelf: true },
      { sender: '魏衍喆', plain: '管理员在群里说话', time: T - 3000, isOwner: true }
    ] },
    'private:2': { unread: [
      { sender: '阿乙', plain: '更早的私聊', time: T - 60000 },
      { sender: '阿丙', plain: '一小时前的', time: T - 3600000 }
    ] }
  }
};

const items = mergeInbox(state, { now: T });
ok('她自己说的话不进收件箱', !items.some((i) => i.from === '小吉'));
ok('半小时外的旧消息不算', !items.some((i) => i.text === '一小时前的'));
ok('按时间排，旧的在前面', items[0].text === '更早的私聊' && items[items.length - 1].text === '管理员在群里说话', items.map((i) => i.text).join(' → '));
ok('合并了两个地方', new Set(items.map((i) => i.place)).size === 2);

const s = summarizeInbox(items, T);
ok('汇总：3 条', s.total === 3);
const g = s.places.find((p) => p.place === 'group:1');
ok('群里 2 条且识别出老大在', g.count === 2 && g.ownerSaid);
ok('按条数从多到少', s.places[0].count >= s.places[s.places.length - 1].count);

const line = describeInbox(s);
ok('人话里有两个地方和条数', /群里 2 条/.test(line) && /私聊里 1 条/.test(line), line);

ok('空的收件箱说人话', /没人找你/.test(describeInbox({ total: 0, places: [] })));
ok('坏 json 不崩', inboxFromStateFile(path.join(os.tmpdir(), 'nope-social-v2.json')).summary.total === 0);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inbox-'));
fs.writeFileSync(socialStatePath(dir), JSON.stringify(state), 'utf8');
ok('从 state 文件读得出来', inboxFromStateFile(socialStatePath(dir), { now: T }).summary.total === 3);
fs.rmSync(dir, { recursive: true, force: true });

console.log(`\n${fail === 0 ? '全部通过' : '有失败'}：${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
