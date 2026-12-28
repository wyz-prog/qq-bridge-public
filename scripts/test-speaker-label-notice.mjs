// speakerLabelOf 的机器播报标签闸（2026-12-27）
//
// 病根：appendRecentMessage 在入站处标了 fromNotice，但上游没有读取方，
// 机器播报因此和对方发言长得一样，她读到就当成「有人跟我说话」去接。
// 这里判三件事：① fromNotice 优先，压过 isOwner / 对方 / 我方；
// ② 标签不污染 pronounHintFor 的说话人统计（不能含「对方/我方/管理员」）；
// ③ 原有三种归属标签一字不改（回归）。
//
// 零污染：纯函数直接喂对象，不碰真实会话、不写任何状态。

import { speakerLabelOf, pronounHintFor } from '../src/bridge-islands-peel-1.js';

let pass = 0;
let fail = 0;
const out = [];
function check(name, ok, detail) {
  if (ok) { pass += 1; out.push(`  ✓ ${name}`); }
  else { fail += 1; out.push(`  ✗ ${name}${detail ? `：${detail}` : ''}`); }
}

// ── 用例 1：fromNotice 压过一切归属
check('fromNotice + isOwner → 机器播报', speakerLabelOf({ fromNotice: true, isOwner: true }) === '【机器播报·不是人说的话】');
check('fromNotice + 对方 → 机器播报', speakerLabelOf({ fromNotice: true, sender: '一尾' }) === '【机器播报·不是人说的话】');
check('fromNotice + 我方 → 机器播报', speakerLabelOf({ fromNotice: true, isSelf: true }) === '【机器播报·不是人说的话】');

// ── 用例 2：标签不污染说话人统计
{
  const tag = speakerLabelOf({ fromNotice: true, sender: '一尾' });
  check('标签不含「对方」', !tag.includes('对方'), tag);
  check('标签不含「我方」', !tag.includes('我方'), tag);
  check('标签不含「管理员」', !tag.includes('管理员'), tag);
  // 只有机器播报时，pronounHintFor 统计不出对立说话人 → 返回短提示，而不是「多说话人对照表」
  const hint = pronounHintFor(`（刚刚）${tag}：⚠️ 额度用尽`);
  check('只有机器播报时不产生对立说话人', !hint.includes('多'), hint.slice(0, 60));
}

// ── 用例 3：没有 fromNotice 时行为与改动前一致（回归）
check('isOwner → 管理员·对方', speakerLabelOf({ isOwner: true }) === '【管理员·对方】');
check('对方有名字 → 对方·名字', speakerLabelOf({ sender: '一尾' }) === '【对方·一尾】');
check('对方没名字 → 对方', speakerLabelOf({}) === '【对方】');
check('自己发的 → 我方', speakerLabelOf({ isSelf: true }) === '【我方】');
check('sender 是我 → 我方', speakerLabelOf({ sender: '我' }) === '【我方】');
check('sender 是小吉 → 我方', speakerLabelOf({ sender: '小吉' }) === '【我方】');

// ── 用例 4：fromNotice 为假值时不误判
check('fromNotice=false 不误判', speakerLabelOf({ fromNotice: false, sender: '一尾' }) === '【对方·一尾】');
check('null 输入不崩', speakerLabelOf(null) === '【对方】');

// ── 用例 5：机器播报与真人混排时，真人仍被正确标注
{
  const lines = [
    `（刚刚）${speakerLabelOf({ fromNotice: true })}：⚠️ agent 处理出错`,
    `（刚刚）${speakerLabelOf({ sender: '一尾' })}：在吗`,
  ].join('\n');
  const hint = pronounHintFor(lines);
  check('混排时真人仍算「对方」（lines 里标注正确）', lines.includes('【对方·一尾】'), lines);
  // 审查建议 2026-12-27：断言要落在 pronounHintFor 的输出上，而不是只查 lines 字串。
  // 机器播报不算说话人，所以这里只剩「对方」一种 → 应给短提示，不该展开多说话人对照表。
  check('混排时 hint 是单说话人短提示（不是对照表）', hint.includes('是你自己说过的话'), hint.slice(0, 80));
  check('混排时机器播报不计入说话人（只剩对方一人）', !hint.includes('多种'), hint.slice(0, 80));
}

console.log(out.join('\n'));
console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
