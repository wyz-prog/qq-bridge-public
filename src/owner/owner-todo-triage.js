// 「要你定的事」分诊器 —— 用可计算判据取代人肉 priority（2026-11-28）
//
// ## 为什么重写
// 旧实现：录入时人肉打 high/normal/low，之后从不复核；排序只按 priority→createdAt。
// 结果就是老大原话指出的毛病：「改完了的还在上面」。
// 根因不是排序算法错了，是**把三件不同性质的事塞进同一个池子**：
//   ① 非他不可的决策（要不要收窄安全面、A/B/C 选哪个）
//   ② 只有他那只手能做的操作（UAC 关窗口、登录账号）
//   ③ 我自己该办完、或者只要等时间就出结论的事
// ②③ 根本不该占「待你拍板」的版面，混进去只会让①被淹掉。
//
// ## 社区做法（凭已有知识，未联网核实，标注来源便于你复核）
// - ITIL/ITSM：Incident 与 Change Request 必须分池、各有独立状态机，
//   因为前者是「修」，后者是「批」，混在一起两边都失去意义。
// - Linear 的 Triage 状态 / GitHub 的 state+label 分离：
//   新条目先进 Triage，人确认后才进排期；state 承载生命周期，label 只承载属性。
// - stale bot：长期无进展自动标记、再自动关闭，这是「不让人肉清库存」的标准解。
// - SAFe WSJF：Score = Cost of Delay / Job Duration，用分量相乘代替拍脑袋定级。
// - Google SRE：按 SLO/error budget 告警，而不是按人打的 severity 标签。
//
// 本项目只借三样：**分池**、**可计算打分**、**自动出池**。
// WSJF 的完整权重、SLO 那套对几十条量级的单人清单属过度设计，不搬。

export const KIND_META = {
  decision: { label: "要你拍板", rank: 0, hint: "非你不可：有选项、有不可逆后果" },
  blocked:  { label: "等你动手", rank: 1, hint: "不是决策，是你的手才能做（UAC/登录/物理）" },
  observe:  { label: "等结果",   rank: 2, hint: "不需要任何人动手，等时间或数据给结论" },
  selffix:  { label: "我该办完", rank: 3, hint: "我自己能做完，不该占你的版面" },
  // settled 不是「池」，是终态：判过了就出池归档，不该再出现在任何列表里。
  // 留着它当第五个候选项，等于换个牌子的被告席。
  settled:  { label: "已判", rank: 99, terminal: true, hint: "正文已有结论 → 直接归档，不进任何待办列表" },
};

export const KIND_ORDER = ["decision", "blocked", "observe", "selffix"];
// 只用于归档，不用于展示
export const TERMINAL_KINDS = ["settled"];

// ── 特征判据（都是纯字符串/结构判断，不需要模型）──────────────────────────
// 顺序有讲究：先认「只有他的手能做」，再认「只是等」，最后才认「决策」。
// 因为一条事常常既像决策又需要他动手，按「他实际要付出的动作」归类更准。
const RE_BLOCKED = /(需要你手动|要你手动|你手动|必须你|你 UAC|需要 UAC|管理员确认|你登录|你本人|你去点|请你关|手动关一下)/;
const RE_OBSERVE = /(观察 ?\d+|观察24|等数据|攒够|攒几|累积.*观察|是否开始|是否真跑|跑一天|看是否)/;
const RE_SELFFIX = /(我自己|我来|自检|回归|语法|体检|脚本改|补上|重跑)/;
// 「已经判过了」的显式痕迹：正文里自己写着结论词。这类不是「等你拍」，是「等你归档」。
// 它不是靠猜——是条目正文自己招的。老大抱怨的「改完了的还在上面」多半长这样。
const RE_SETTLED = /(已拍板|拍板[:：]|按坏处大于好处拍板|结论[:：]|已定[:：]|按此执行|判为|定论)/;
const RE_DECISION = /(要不要|拍板|点头|还是|选哪个|三选一|二选一|哪个算数|留还是清|决定)/;

/**
 * 推断一条事该归哪个池。显式 kind 永远优先（允许人/我事后修正）。
 * 注意：这里只回答「谁该管」，不回答「多急」——那是两件事。
 */
export function inferKind(item) {
  if (item && KIND_META[item.kind]) return item.kind;
  const title = String(item?.title || "");
  const why = String(item?.why || "");
  const opts = Array.isArray(item?.options) ? item.options : [];
  const hay = title + " " + why;

  // 正文里已经有结论 → 这条不该再要人拍，只差归档。放在最前，因为它是事实不是推测。
  // 但要能人工推翻：显式 kind='decision' 仍优先（见上一行），reopen 也能把它拉回来。
  if (RE_SETTLED.test(hay) && !(item && item.needsOwner === true)) return "settled";

  if (RE_BLOCKED.test(hay)) return "blocked";
  // 2026-11-29 修「三选一被吞进折叠区」：observe 原来排在 decision 之前，
  // 一条正文写着 A/B/C 选哪个、只顺带提了句「先攒三天数据」的条目，
  // 会被判成等结果，直接从主区消失。有现成选项 + 决策词就是「现在能拍」，
  // 两个以上选项时优先于「等时间」。
  if (opts.length >= 2 && RE_DECISION.test(hay)) return "decision";
  if (RE_OBSERVE.test(hay)) return "observe";
  if (RE_SELFFIX.test(title)) return "selffix";
  if (opts.length >= 2) return "decision";
  if (RE_DECISION.test(hay)) return "decision";
  return "decision"; // 兜底：宁可让老大看一眼，也不要我自己悄悄结案
}

// ── 打分：只用客观量，不接受人肉 severity ───────────────────────────────
// blocking/irreversible 是「性质」，age 是「沉没成本」，optionCount/whyLen 是「你现在能不能立刻拍」。
// priority 只保留为一个**大档偏置**，不再是排序主键——它就是老大抱怨的那个东西。
export function scoreOf(item, nowMs) {
  const now = nowMs || Date.now();
  const ageDays = Math.max(0, (now - (item?.createdAt || now)) / 86400000);
  const opts = Array.isArray(item?.options) ? item.options.length : 0;
  const whyLen = String(item?.why || "").length;

  let s = 0;
  if (item?.blocking) s += 30;      // 卡住别的活：最该先拍
  if (item?.irreversible) s += 20;  // 拍错不可逆：值得优先想清楚
  if (item?.priority === "high") s += 25;   // 大档偏置，保留但不主导
  else if (item?.priority === "low") s -= 12;
  s += Math.min(ageDays, 20);       // 拖久了该催，但封顶，不能盖过真问题
  if (opts >= 2) s += 10;           // 有现成选项：你现在就能拍，成本低
  if (whyLen >= 120) s += 6;        // 背景写清了：不用来回追问
  if (item?.deadline) {
    const left = (Number(item.deadline) - now) / 86400000;
    if (left < 0) s += 25;          // 已过期
    else s += Math.max(0, 15 - left); // 越近越高
  }
  if (item?.stale) s -= 40;         // 已沉淀：让位
  return Math.round(s * 10) / 10;
}

// ── 准入门闸 + TTL 过期（2026-12-08 老大纠偏 + 社区审批门机制）──────────
// 老大原话：「只有高收益或者高风险的才要放进要我定的事，不要啥都放」
//           「一些做完的也不会自己撤，学下社区机制，用户什么时候决断」
// 旧实现 inferKind 兜底 return "decision" → 任何没特征的事都占主区，
// isOwnerFacing 只看池子不看价值 → 等于没有门。
// 社区审批门（agent-policy-kit / fail-closed-gate / SAFE-Agentathon）三条直接搬：
//   ① approve set 要小：只留人能加判断的高风险/高收益决策，其余 allow/deny
//   ② pending 带 TTL，过期 = 未决；沉默不是同意（silence is not consent）
//   ③ 过期记录不带决策人，不能被下游当成已批准
// 本库不是执行审批门（不阻塞动作），是提醒门：过期=自动出池归档，不执行任何动作。
export const DEFAULT_DECISION_TTL_DAYS = 14;
export const DEFAULT_OBSERVE_TTL_DAYS = 7;

/**
 * 准入门闸：一条事配不配占「要你定的事」主区。
 * 两个独立问题，不要混：
 *   - inferKind 回答「谁该管」（decision/blocked/observe/selffix/settled）
 *   - gateForOwner 回答「值不值得占版面」（高风险/高收益）
 * 只有 decision/blocked 池 + 命中风险或收益信号 + 没超期，才 admit。
 * 返回 { admit, reason, kind }，reason 给前端/CLI 显示为什么被挡。
 */
export function gateForOwner(item, nowMs) {
  const now = nowMs || Date.now();
  const kind = inferKind(item);
  const kMeta = KIND_META[kind] || KIND_META.decision;
  if (kMeta.terminal || kind === "observe" || kind === "selffix") {
    return { admit: false, reason: `${kMeta.label}：不占主区`, kind };
  }
  // 过期即出池：即使高风险，超 TTL 未决也不该继续挂在主区（社区：TTL 过期=未决）
  const exp = shouldExpireExpired(item, now);
  if (exp.expire) return { admit: false, reason: exp.reason, kind };

  const _why = String(item?.why || "");
  const _title = String(item?.title || "");
  const opts = Array.isArray(item?.options) ? item.options.length : 0;
  const signals = [];
  if (item?.irreversible) signals.push("不可逆后果");
  if (item?.blocking) signals.push("卡住别的活");
  if (item?.priority === "high") signals.push("人标高优先");
  if (item?.deadline) signals.push("有截止时间");
  if (opts >= 2) signals.push("现成方案可直接拍");
  if (item?.needsOwner === true) signals.push("显式点名要老大定");

  if (!signals.length) {
    return { admit: false, reason: "低收益/低风险：无不可逆、无阻塞、无现成方案，不进主区", kind };
  }
  return { admit: true, reason: "高收益/高风险：" + signals.join("、"), kind };
}

/**
 * 过期判定：pending 带 TTL，过期 = 未决（silence is not consent）。
 * 与 sweepExits 的分工：这里只判「一条该不该过期」，sweepExits 决定怎么出池。
 * done 项不重复过期——否则每次 sweep 都会重新归档同一条。
 */
export function shouldExpireExpired(item, nowMs) {
  const now = nowMs || Date.now();
  if (!item || item.status !== "open") return { expire: false, reason: "非开放项" };
  const kind = inferKind(item);
  const ttlDays = kind === "observe" || kind === "selffix" ? DEFAULT_OBSERVE_TTL_DAYS : DEFAULT_DECISION_TTL_DAYS;
  const base = Number(item.createdAt) || now;
  const ageDays = (now - base) / 86400000;
  if (ageDays <= ttlDays) return { expire: false, reason: `${ttlDays} 天窗口内` };
  return {
    expire: true,
    reason: `超 ${ttlDays} 天未决：沉默不是同意，自动出池（未决归档，非批准）`,
    ttlDays,
    ageDays: Math.round(ageDays * 10) / 10,
  };
}

/** 该不该出现在「要你定的事」主区：走新门闸，任何写入路径都绕不过。 */
export function isOwnerFacing(item, nowMs) {
  return gateForOwner(item, nowMs).admit;
}

/** 主区排序：池顺序 → 分数降序 → 创建时间升序（稳定）。 */
export function compareForOwner(a, b, nowMs) {
  const ka = KIND_META[inferKind(a)].rank;
  const kb = KIND_META[inferKind(b)].rank;
  if (ka !== kb) return ka - kb;
  const d = scoreOf(b, nowMs) - scoreOf(a, nowMs);
  if (d !== 0) return d;
  return (a.createdAt || 0) - (b.createdAt || 0);
}

/**
 * 自动出池：老大抱怨的核心是「改完了的还在上面」。
 * 两条客观出路，都不需要他动手：
 *  ① verify 最近一次结果是 pass → 这条已经自证结束，转 done
 *  ② 自己该办完的事（selffix）滞留超期 → 标 stale，从主区撤下（不清账，留着可查）
 * 返回要改的清单，由调用方写盘——本模块不碰文件。
 */
export function sweepExits(items, { nowMs, selffixStaleDays = 7 } = {}) {
  const now = nowMs || Date.now();
  const toDone = [];
  const toStale = [];
  for (const it of items) {
    if (!it || it.status !== "open") continue;
    if (it.verify && it.verify.lastResult === "pass") { toDone.push(it); continue; }
    // 已判的条目：正文里已经有结论，直接归档，不进任何待办列表。
    // 不做「先标 stale 再等人清」——那还是让它留在池子里，只是换了个牌子。
    if (inferKind(it) === "settled") { toDone.push(it); continue; }
    // ③ TTL 过期 = 未决出池（社区：silence is not consent）。
    // 放在 selffix stale 之前：过期的等结果项直接归档，不用先挂 stale 再等人清。
    if (shouldExpireExpired(it, now).expire) { toDone.push(it); continue; }
    if (inferKind(it) === "selffix") {
      const ageDays = (now - (it.createdAt || now)) / 86400000;
      if (ageDays > selffixStaleDays && !it.stale) toStale.push(it);
    }
  }
  return { toDone, toStale };
}
