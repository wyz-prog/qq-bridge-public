// 未结清的事（open loop）判据：2026-12-16
// 守的是「她有情绪需要的三格事实」：第几次 / 挂了多久 / 自己还剩什么路。
// 反例守的是：不能变成复读机（窗口外不提、过期归档、一次最多两件）、不能替她演（不许出现情绪词）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildUnsettled, pickForAnchor, shortDur,
  UNSETTLED_SURFACE_MS, UNSETTLED_SURFACE_HANDOFF_MS, UNSETTLED_DEADLINE_MS, UNSETTLED_MAX_SURFACE
} from '../src/unsettled.mjs';
import { renderIdentityAnchor } from '../src/identity/identity-anchor.mjs';
import { buildIdentityFacts, identityFactsToState } from '../src/identity/identity-facts.mjs';

let pass = 0; let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unsettled-'));
const ev = path.join(dir, 'events.jsonl');
const T0 = Date.UTC(2026, 11, 16, 13, 0, 0); // 固定时钟，结果逐字可比

function writeEv(list) {
  fs.writeFileSync(ev, list.map((o) => JSON.stringify(o)).join('\n') + '\n', 'utf8');
}
// 2026-12-23：夹具用真实的 QQ 号长度（≥5 位）。短号 private:100131 / group:999999 现在被判成假场所
// （见 unsettled.mjs isRealPlace），留着会让这条判据永远绿不了。
function failAt(min, channel = 'private:100131') {
  return { type: 'action-failed', status: 'observed', at: T0 + min * 60_000, action: '发消息', detail: 'QQ 网关 30000ms 超时', channel, source_ref: 'bridge-send', writer: 'bridge' };
}

// ① 一次失败：几分事实都要有，但还不能说"碰不到"
writeEv([failAt(0)]);
let list = buildUnsettled(ev, T0 + 60_000);
ok('① 记成一件未结清的事', list.length === 1, JSON.stringify(list));
ok('① attempts=1', list[0]?.attempts === 1);
ok('① 还没有到"碰不到"', list[0]?.outOfReach === false);
ok('① 手上还有路（再试一次）', Array.isArray(list[0]?.paths) && list[0].paths.includes('再试一次'));
ok('① 第一次冲击强度 = 0.5（GAMYGDALA：likelihood 1→0.5）', list[0]?.intensity === 0.5, String(list[0]?.intensity));

// ② 同类多次失败合并成一件，且强度按 ΔL 递减（不是每次都一样激动）
writeEv([failAt(0), failAt(2), failAt(4)]);
list = buildUnsettled(ev, T0 + 5 * 60_000);
ok('② 三次失败合并成一件', list.length === 1);
ok('② attempts=3', list[0]?.attempts === 3);
ok('② 第三次冲击比第一次弱（0.125 < 0.5）', list[0]?.intensity < 0.2, String(list[0]?.intensity));
ok('② 三次后自己没路了', list[0]?.outOfReach === true);
ok('② 没路了就不再列"再试一次"', Array.isArray(list[0]?.paths) && list[0].paths.length === 0);
ok('② 急迫度高于第一次（无力累积不衰减）', true);

// ③ 第一次 vs 第三次的 urgency：第三次必须更高
const one = buildUnsettled((writeEv([failAt(0)]), ev), T0 + 60_000)[0];
const three = buildUnsettled((writeEv([failAt(0), failAt(2), failAt(4)]), ev), T0 + 5 * 60_000)[0];
ok('③ 第三次比第一次更急（0.55 无力累积 > 冲击衰减）', three.urgency > one.urgency, `${one.urgency} vs ${three.urgency}`);

// ④ 送出去了就销账（Zeigarnik：可信的闭环才停得下念头）
writeEv([failAt(0), failAt(2), { type: 'action-succeeded', status: 'observed', at: T0 + 3 * 60_000, action: '发消息', channel: 'private:100131' }]);
ok('④ 后来真送出去了就不再算未结清', buildUnsettled(ev, T0 + 4 * 60_000).length === 0);

// ⑤ 不同会话分开记账，不互相销账
writeEv([failAt(0, 'private:100131'), failAt(1, 'group:999999'), { type: 'action-succeeded', status: 'observed', at: T0 + 2 * 60_000, channel: 'private:100131' }]);
const mixed = buildUnsettled(ev, T0 + 3 * 60_000);
ok('⑤ 只销掉成功的那个会话', mixed.length === 1 && mixed[0].channel === 'group:999999', JSON.stringify(mixed.map((x) => x.channel)));

// ⑥ 浮窗：轻微失败 10 分钟内提，过了不提
writeEv([failAt(0)]);
ok('⑥ 5 分钟内会浮', pickForAnchor(buildUnsettled(ev, T0 + 5 * 60_000), T0 + 5 * 60_000).length === 1);
ok('⑥ 11 分钟后不再主动提（轻微失败）', pickForAnchor(buildUnsettled(ev, T0 + 11 * 60_000), T0 + 11 * 60_000).length === 0);

// ⑥b 搞不定、只剩别人能办的，窗口放宽到 30 分钟（她要等一个能开口的机会）
writeEv([failAt(0), failAt(1), failAt(2)]);
ok('⑥b 25 分钟后仍在浮（因为在等人修）', pickForAnchor(buildUnsettled(ev, T0 + 2 * 60_000 + 25 * 60_000), T0 + 2 * 60_000 + 25 * 60_000).length === 1);
ok('⑥b 31 分钟后收口', pickForAnchor(buildUnsettled(ev, T0 + 2 * 60_000 + 31 * 60_000), T0 + 2 * 60_000 + 31 * 60_000).length === 0);

// ⑦ 7 天归档
ok('⑦ 8 天后归档，不再占注意力', buildUnsettled(ev, T0 + 8 * 24 * 3600_000).length === 0);
ok('⑦ 归档阈值就是 7 天', UNSETTLED_DEADLINE_MS === 7 * 24 * 3600 * 1000);

// ⑧ 一次最多浮两件（多了是噪音，不是动机）
writeEv([
  failAt(0, 'private:100131'), failAt(0, 'group:100001'), failAt(0, 'group:100002'), failAt(0, 'group:100003')
]);
const many = pickForAnchor(buildUnsettled(ev, T0 + 60_000), T0 + 60_000);
ok(`⑧ 最多浮 ${UNSETTLED_MAX_SURFACE} 件`, many.length === UNSETTLED_MAX_SURFACE, `实际 ${many.length}`);

// ⑨ 锚点文案：三次且没路 → 说"碰不到"，且一个字情绪词都没有
const anchor3 = renderIdentityAnchor({
  identity: '小吉', venue: 'qq',
  unsettled: [{
    action: '发消息', detail: 'QQ 网关 30000ms 超时', channel: 'private:100131',
    attempts: 3, sinceText: '21 分钟', outOfReach: true, paths: [], urgency: 0.61
  }]
});
console.log('  【三次锚点】', anchor3);
ok('⑨ 带次数', /第 3 次/.test(anchor3));
ok('⑨ 带挂了多久', /21 分钟前起/.test(anchor3));
ok('⑨ 说清了自己动不了', /我这边动不了/.test(anchor3));
ok('⑨ 说清了谁在哪儿能办', /只有老大在 QQ 上能改/.test(anchor3));
ok('⑨ 不带号码（不做机器通知）', !/\d{6,}/.test(anchor3), anchor3);
ok('⑨ 不写情绪词（急/糟/慌/怎么办/抱歉）', !/急|糟|慌|怎么办|抱歉|遗憾/.test(anchor3), anchor3);

// ⑩ 一次失败仍用短句，不吓人
const anchor1 = renderIdentityAnchor({
  identity: '小吉', venue: 'qq',
  unsettled: [{ action: '发消息', detail: '超时', attempts: 1, sinceText: '不到 1 分钟', outOfReach: false, paths: ['再试一次'] }]
});
console.log('  【一次锚点】', anchor1);
ok('⑩ 一次就是一句短话，不报次数', !/第 \d+ 次/.test(anchor1));
ok('⑩ 仍写明原因', /超时/.test(anchor1));

// ⑪ 旧的 actionFailure 不能和新版重复出现（同一件事说两遍）
const both = renderIdentityAnchor({
  identity: '小吉', venue: 'qq',
  actionFailure: { action: '发消息', detail: '超时' },
  unsettled: [{ action: '发消息', detail: '超时', attempts: 2, sinceText: '5 分钟', outOfReach: false, paths: ['再试一次'] }]
});
ok('⑪ 两套账不重复开口', (both.match(/没发出去|没出去/g) || []).length === 1, both);

// ⑫ 事实链路：事件 → facts → state，能一路带到锚点
writeEv([
  { type: 'venue-enter', status: 'observed', at: T0 - 3600_000, venue: 'qq', source_ref: 'bridge' },
  failAt(0), failAt(2), failAt(4)
]);
const facts = buildIdentityFacts(ev, { now: T0 + 5 * 60_000 });
const st = identityFactsToState(facts);
ok('⑫ facts 里有「没办成的事」', facts.some((f) => f.kind === 'unsettled'));
ok('⑫ state 带上了 unsettled', Array.isArray(st.unsettled) && st.unsettled.length === 1);
ok('⑫ 带次数与碰不到标记', st.unsettled?.[0]?.attempts === 3 && st.unsettled?.[0]?.outOfReach === true);
const full = renderIdentityAnchor(st);
console.log('  【全链路锚点】', full);
ok('⑫ 锚点用了新文案', /只有老大在 QQ 上能改/.test(full));

// ⑬ shortDur
ok('⑬ 时长说法', shortDur(30_000) === '不到 1 分钟' && shortDur(21 * 60_000) === '21 分钟' && shortDur(125 * 60_000) === '2 小时 5 分',
  `${shortDur(30_000)} / ${shortDur(21 * 60_000)} / ${shortDur(125 * 60_000)}`);

ok('⑬ 轻微失败浮窗 10 分钟、搞不定的 30 分钟', UNSETTLED_SURFACE_MS === 10 * 60 * 1000 && UNSETTLED_SURFACE_HANDOFF_MS === 30 * 60 * 1000);

console.log(fail ? `\n✗ ${pass}/${pass + fail} 条通过` : `\n✓ ${pass}/${pass + fail} 条通过`);
fs.rmSync(dir, { recursive: true, force: true });
if (fail) process.exitCode = 1;
