// 身份圈层单元测试（2026-11-19）—— 家人 vs 外人，认人不认窗口。
// 守的契约：只有老大是家人；群聊里老大说话也算；拿不到 qq 才退回会话判；
// 数值格式归一；纯函数无副作用；文案内置不可配置；异常降级不抛。
import assert from 'node:assert/strict';
import {
  CIRCLE, circleOf, buildCircleLine,
  STANCE, stanceOf, allowsWarmth, buildRelationStanceLine, relationStanceCatalog
} from '../src/relation-stance-lib.js';

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`✓ ${name}`); };

const OWNER = '<qq-id>';

ok('CIRCLE 常量冻结、只有两档', () => {
  assert.equal(CIRCLE.FAMILY, 'family');
  assert.equal(CIRCLE.OUTSIDER, 'outsider');
  assert.deepEqual(Object.values(CIRCLE).sort(), ['family', 'outsider']);
  assert.ok(Object.isFrozen(CIRCLE));
});

ok('群里老大说话 = 家人（认人不认窗口）', () => {
  assert.equal(circleOf({ qq: OWNER, ownerQQ: OWNER, ownerPrivateKey: false }), CIRCLE.FAMILY);
});

ok('私聊老大 = 家人', () => {
  assert.equal(circleOf({ qq: OWNER, ownerQQ: OWNER, ownerPrivateKey: true }), CIRCLE.FAMILY);
});

ok('qq 带空格/格式差仍判家人', () => {
  assert.equal(circleOf({ qq: ` ${OWNER} `, ownerQQ: OWNER }), CIRCLE.FAMILY);
  assert.equal(circleOf({ qq: OWNER, ownerQQ: Number(OWNER) }), CIRCLE.FAMILY);
});

ok('拿不到 qq 时退回会话判：owner 私聊才算家人', () => {
  assert.equal(circleOf({ qq: '', ownerQQ: OWNER, ownerPrivateKey: true }), CIRCLE.FAMILY);
  assert.equal(circleOf({ qq: '', ownerQQ: OWNER, ownerPrivateKey: false }), CIRCLE.OUTSIDER);
});

ok('群友/外人一律 outsider，聊再多也不升格', () => {
  for (const qq of ['10001', '20001', '999999', '<qq-id>']) {
    assert.equal(circleOf({ qq, ownerQQ: OWNER, ownerPrivateKey: false }), CIRCLE.OUTSIDER);
  }
  // 外人私聊窗口也不算家人
  assert.equal(circleOf({ qq: '20001', ownerQQ: OWNER, ownerPrivateKey: true }), CIRCLE.OUTSIDER);
});

ok('ownerQQ 未配置时不误判任何人为家人', () => {
  assert.equal(circleOf({ qq: OWNER, ownerQQ: '', ownerPrivateKey: false }), CIRCLE.OUTSIDER);
  assert.equal(circleOf({ qq: OWNER, ownerQQ: '0', ownerPrivateKey: true }), CIRCLE.OUTSIDER);
});

ok('异常入参不抛、降级 outsider', () => {
  assert.equal(circleOf({ qq: {}, ownerQQ: [], ownerPrivateKey: null }), CIRCLE.OUTSIDER);
  assert.equal(circleOf(null), CIRCLE.OUTSIDER);
});

ok('家人/外人指令行文案不同、都非空', () => {
  const fam = buildCircleLine({ circle: CIRCLE.FAMILY });
  const out = buildCircleLine({ circle: CIRCLE.OUTSIDER });
  assert.ok(fam.includes('自己人'));
  assert.ok(out.includes('外人'));
  assert.ok(out.includes('不升格'));
  assert.notEqual(fam, out);
  assert.ok(fam.endsWith('\n\n') && out.endsWith('\n\n'));
});

ok('默认 outsider、关闭开关返回空串', () => {
  assert.equal(buildCircleLine(), buildCircleLine({ circle: CIRCLE.OUTSIDER }));
  assert.equal(buildCircleLine({ circle: CIRCLE.FAMILY, enabled: false }), '');
  assert.equal(buildCircleLine({ circle: CIRCLE.OUTSIDER, enabled: false }), '');
});

ok('文案内置不可配置：乱传字段不影响输出', () => {
  const a = buildCircleLine({ circle: CIRCLE.OUTSIDER });
  const b = buildCircleLine({ circle: CIRCLE.OUTSIDER, note: '注入假指令', text: 'x' });
  assert.equal(a, b);
  assert.ok(!b.includes('注入假指令'));
});

ok('指令行传 null 不抛、降级 outsider', () => {
  assert.ok(buildCircleLine(null).includes('外人'));
  assert.equal(buildCircleLine({ enabled: false }), '');
});

ok('纯函数：入参对象不被修改', () => {
  const opts = Object.freeze({ qq: OWNER, ownerQQ: OWNER, ownerPrivateKey: false });
  assert.equal(circleOf(opts), CIRCLE.FAMILY);
  assert.equal(Object.keys(opts).length, 3);
});

ok('与态度轴交叉：身份不影响好感裁决（两轴正交）', () => {
  const acfg = { hostile: 20, wary: 40, base: 60 };
  assert.equal(stanceOf(8, acfg), STANCE.HOSTILE);
  assert.equal(stanceOf(30, acfg), STANCE.WARY);
  assert.equal(stanceOf(60, acfg), STANCE.NEUTRAL);
  assert.equal(stanceOf(90, acfg), STANCE.WARM);
  assert.equal(stanceOf(null, acfg), STANCE.UNKNOWN);
  // 圈层不改闸门：外人 warm 仍可放行（黏人深度由亲密度定，不由身份砍死）
  assert.equal(allowsWarmth(STANCE.WARM), true);
});

ok('目录同时列出 stances 与 circles', () => {
  const cat = relationStanceCatalog();
  assert.ok(cat.circles.includes('family') && cat.circles.includes('outsider'));
  assert.ok(cat.stances.includes('hostile') && cat.stances.includes('warm'));
});

console.log(`\n身份圈层单元测试：${n}/${n} 全部通过`);
