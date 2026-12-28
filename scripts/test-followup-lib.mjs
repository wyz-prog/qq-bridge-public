// 对话后回访判定专项测试（2026-11-20，影子/设计态，不接主链路）
import { followupCandidate, buildFollowupPlan, FOLLOWUP_DEFAULTS } from '../src/followup-lib.js';

let pass = 0, fail = 0;
function ok(cond, name, extra = '') {
  if (cond) pass++; else { fail++; console.log(`FAIL ${name}${extra ? ' | ' + extra : ''}`); }
}

const NOW = Date.parse('2026-11-20T14:00:00+08:00'); // 周五 14 点，非深夜
const hot = { id: '1', topic: '明天体检报告还没看', weight: 70, createdAt: NOW - 2 * 86400000, lastMentionedAt: 0, status: 'open' };
const day = (n) => ({ ...hot, id: String(n), createdAt: NOW - n * 86400000 });

// 三道硬闸
ok(!followupCandidate({ now: NOW, lastInteractionAt: NOW - 10 * 60000, pendingTopics: [hot] }).shouldFollowUp, '安静不到30分钟不回访');
ok(!followupCandidate({ now: NOW, lastInteractionAt: NOW - 10 * 3600000, pendingTopics: [hot] }).shouldFollowUp, '隔超8小时不回访（算翻旧账）');
const night = Date.parse('2026-11-20T02:00:00+08:00');
ok(!followupCandidate({ now: night, lastInteractionAt: night - 60 * 60000, pendingTopics: [{ ...hot, createdAt: night - 2 * 86400000 }] }).shouldFollowUp, '深夜不回访');
ok(!followupCandidate({ now: NOW, lastInteractionAt: 0, pendingTopics: [hot] }).shouldFollowUp, '无互动时间不回访');

// 有够格待续话题 → 回访
const yes = followupCandidate({ now: NOW, lastInteractionAt: NOW - 60 * 60000, pendingTopics: [hot] });
ok(yes.shouldFollowUp, '安静1小时+热话题 → 该回访', JSON.stringify(yes));
ok(yes.bestTopic?.id === '1', '选中了最热的话题');
ok(yes.urgency >= FOLLOWUP_DEFAULTS.minUrgency, '紧急度过线');

// 话题状态过滤
ok(!followupCandidate({ now: NOW, lastInteractionAt: NOW - 60 * 60000, pendingTopics: [{ ...hot, status: 'done' }] }).shouldFollowUp, 'done 的话题不算');
ok(!followupCandidate({ now: NOW, lastInteractionAt: NOW - 60 * 60000, pendingTopics: [{ ...hot, status: 'dropped' }] }).shouldFollowUp, 'dropped 的话题不算');

// 刚提过的话题有 6 小时冷却
const justMentioned = { ...hot, lastMentionedAt: NOW - 1 * 3600000 };
ok(!followupCandidate({ now: NOW, lastInteractionAt: NOW - 60 * 60000, pendingTopics: [justMentioned] }).shouldFollowUp, '1小时前刚提过的话题不回访（冷却）');

// 老话题衰减：14 天前的几乎没劲
const stale = followupCandidate({ now: NOW, lastInteractionAt: NOW - 60 * 60000, pendingTopics: [day(14)] });
ok(!stale.shouldFollowUp, '14天前的话题衰减到不值得回访', `urgency=${stale.urgency}`);

// 关掉
ok(!followupCandidate({ now: NOW, lastInteractionAt: NOW - 60 * 60000, pendingTopics: [hot], config: { enabled: false } }).shouldFollowUp, '关掉后不回访');

// ── buildFollowupPlan：三道「能不能开口」的闸（2026-11-22）─────────────────
// 这三道不是"该不该"，是"此刻让不让她张嘴"。缺一条就会变成半夜骚扰 / 没人接还硬聊。
const QUIET_1H = NOW - 60 * 60000;
const planOf = (state) => buildFollowupPlan({ now: NOW, lastInteractionAt: QUIET_1H, pendingTopics: [hot], state });

const okPlan = planOf({ wakeConfig: { mode: 'diving', infinite: true, sleepUntil: null }, lastProactiveAt: NOW - 5 * 3600000, proactiveUnanswered: 0 });
ok(okPlan.viable && okPlan.shouldFollowUp, '该回 + 能开口 → 可回访', JSON.stringify(okPlan));

ok(!planOf({ mute: true }).viable, '静音的会话不回访');

// 静音对象的 until 过期 = 没静音。
// 真实数据里 social-v2.json 会留 {until:0, scope:'', groupName:'…'} 这种历史痕迹，
// 线上 bridge 判 mute 用的是 `until > now`，这里只判真假的话，一个从没静音过的会话
// 会被永久判成"会话被静音"——而且理由是"被静音"，排查会往完全反的方向找。
const muteExpired = planOf({ mute: { until: 0, scope: '', groupName: '大善人的养鱼群' } });
ok(muteExpired.viable, 'mute.until 已过期（=0）不算静音，可以回访', muteExpired.reason);
const mutePast = planOf({ mute: { until: NOW - 1000 } });
ok(mutePast.viable, '静音在 1 秒前结束 → 可以回访', mutePast.reason);
const muteNow = planOf({ mute: { until: NOW + 1800000 } });
ok(!muteNow.viable && /静音/.test(muteNow.reason), '静音到 30 分钟后 → 此刻不回访', muteNow.reason);

const sleeping = planOf({ wakeConfig: { mode: 'sleeping', sleepUntil: NOW + 1800000 } });
ok(!sleeping.viable && /睡/.test(sleeping.reason), '她还在睡不回访', sleeping.reason);

// 线上 sleepUntil 是 ISO 字符串（social-v2.json 实测），只认数字会让「她正在睡」永远判不出来。
const sleepingIso = planOf({ wakeConfig: { mode: 'sleeping', sleepUntil: new Date(NOW + 1800000).toISOString() } });
ok(!sleepingIso.viable && /睡/.test(sleepingIso.reason), '她还在睡（ISO 字符串）不回访', sleepingIso.reason);

const wokeIso = planOf({ wakeConfig: { mode: 'sleeping', sleepUntil: new Date(NOW - 1000).toISOString() } });
ok(wokeIso.viable, '睡醒时间已过（ISO 字符串）→ 可以回访', wokeIso.reason);

const infinite = planOf({ wakeConfig: { mode: 'diving', infinite: true, sleepUntil: NOW + 1800000 } });
ok(infinite.viable, '无限潜水（infinite）不算在睡，可以回访', infinite.reason);

const ignored = planOf({ wakeConfig: { mode: 'sleeping', sleepUntil: NOW - 1000 } });
ok(ignored.viable, '睡醒时间已过 → 可以回访', ignored.reason);

const tired = planOf({ proactiveUnanswered: 3 });
ok(!tired.viable && /没人接/.test(tired.reason), '连续 3 次没人接就停', tired.reason);
ok(planOf({ proactiveUnanswered: 2 }).viable, '连续 2 次还没到停线');

const justSpoke = planOf({ lastProactiveAt: NOW - 10 * 60000 });
ok(!justSpoke.viable && /分钟/.test(justSpoke.reason), '刚主动开口 10 分钟不回访', justSpoke.reason);

// 「该不该」是否决性的上游：不该回时，状态再好也不 viable
const notDue = buildFollowupPlan({ now: NOW, lastInteractionAt: NOW - 5 * 60000, pendingTopics: [hot], state: {} });
ok(!notDue.viable && !notDue.shouldFollowUp, '安静不够久时，后面三道不生效也不 viable');

// mode 默认必须是 shadow：没明说要真开口就绝不真开口
ok(FOLLOWUP_DEFAULTS.mode === 'shadow', '默认 mode=shadow（只记账不上线）', FOLLOWUP_DEFAULTS.mode);

console.log(`\n回访判定专项：${pass} PASS / ${fail} FAIL`);
process.exit(fail ? 1 : 0);
