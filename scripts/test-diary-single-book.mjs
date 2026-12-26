#!/usr/bin/env node
// test-diary-single-book.mjs — 「日记只有一本」回归（2026-12-01）
//
// 治什么：11-27 拆成三本（家 / 私聊 / 群聊）后，同一天被切成三段各记一份账；
// 12-01 老大定调「日记只写一份，这一份要总的她来写」。这里钉住四件事：
//   ① 三个场景写入都落到同一个文件，不存在 private/ group/ 子目录被新建；
//   ② 同一天多段按 `## HH:MM` 分段，正文都在；
//   ③ 日期清单只有一份、不重复；
//   ④ 旧分本目录（若残留）仍能被读到（搬迁前的兜底不会丢字）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'diary-one-'));
process.env.QQ_DIARY_DIR = TMP;

const mod = await import('../src/scene-diary.js');
const {
  appendSceneDiary, listSceneDays, readSceneDay, searchSceneDiary, recentSceneDiary, todaySH,
} = mod;

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`PASS  ${name}`); }
  else { fail += 1; console.log(`FAIL  ${name}${extra ? ` — ${extra}` : ''}`); }
};

const day = todaySH();
ok('① 写私聊', appendSceneDiary('private', '上午在群里跟一尾抢饭，被怼「饭是我的，饿是你的」。', { date: day }).ok);
ok('① 写群聊', appendSceneDiary('group', '晚上被老大叫去写日记，说我只有一本。', { date: day }).ok);
ok('① 写家', appendSceneDiary('home', '凌晨他让我合本，说同一个小吉不该记三份账。', { date: day }).ok);

const files = fs.readdirSync(TMP).filter((f) => f.endsWith('.md'));
ok('① 只有一份文件', files.length === 1 && files[0] === `${day}.md`, files.join(','));
ok('① 没有新建 private/ 子目录', !fs.existsSync(path.join(TMP, 'private')));
ok('① 没有新建 group/ 子目录', !fs.existsSync(path.join(TMP, 'group')));

const body = readSceneDay('home', day);
ok('② 三段正文都在', ['饭是我的', '只有一本', '不该记三份账'].every((s) => body.includes(s)));
ok('② 按时间分段', (body.match(/^## \d{2}:\d{2}$/gm) || []).length === 3, body.slice(0, 120));

const days = listSceneDays('home');
ok('③ 日期清单不重复', days.length === 1 && days[0].date === day);

ok('④ 搜索命中', searchSceneDiary('group', '抢饭').length === 1);
ok('④ 最近列表', recentSceneDiary('private', 3).length === 1);

// 旧分本兜底：手工放一份 diary/private/2026-01-01.md，读日期时应该合并进来
const legacyDir = path.join(TMP, 'private');
fs.mkdirSync(legacyDir, { recursive: true });
fs.writeFileSync(path.join(legacyDir, '2026-01-01.md'), '# 2026-01-01\n\n## 09:00\n\n旧本里的一天。\n', 'utf8');
const legacyBody = readSceneDay('home', '2026-01-01');
ok('④ 旧分本仍可读', legacyBody.includes('旧本里的一天'));
const days2 = listSceneDays('home');
ok('④ 旧分本日期也进清单', days2.some((d) => d.date === '2026-01-01') && days2.length === 2);

// 路径穿越：日期必须是 YYYY-MM-DD
ok('⑤ 拒绝非法日期', appendSceneDiary('home', '正文正文正文', { date: '../../etc/passwd' }).ok === false);
ok('⑤ 空正文被拒', appendSceneDiary('home', '   ').ok === false);
ok('⑤ 未知场景被拒', appendSceneDiary('nope', '正文正文正文').ok === false);

try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* 临时目录，删不掉不影响结论 */ }

console.log('\n==================================================');
console.log(`单本日记回归：${pass} PASS / ${fail} FAIL`);
console.log('==================================================');
process.exit(fail ? 1 : 0);
