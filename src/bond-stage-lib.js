// 相处基调阶段阶梯（2026-12-05）—— 关系态要像人一样往前走，不是永远停在暧昧期。
//
// ── 为什么要单独一层 ─────────────────────────────────────────────────────
// 之前 owner 相处基调写死在 intimacy-emotion-lib 的 OWNER_BOND_DEFAULTS.tone：
// 一句「暧昧拉扯」从 30 分一直念到 100 分。关系身份阶梯（relation-tiers.js）早已
// 打分→衰减→冷却→跳级验证，但人格卡片那一层拿不到阶段，出现「身份升了、口吻没变」。
// 本模块补的就是这一层：把相处基调做成四档，跟亲密度一起往前走。
//
// ── 社区口径 ─────────────────────────────────────────────────────────────
//   Mirrai：五级亲密度，分数跨门槛升级、图标随之变化（0/100/300/600/1000）。
//   phi-drift relationship.py：stage 阈值表 + milestones + inside jokes，
//           每次交互更新阶段并把变化记进账本。
//   Mio v0.14：打分 → 衰减 → 阶段解析 → 跳级质量验证，阶段变化后整段注入 system prompt。
//   dating-chat-assistant：破冰期→了解期→升温期→确认期的阶段划分（方法论，非可装模块）。
//   discord-bot affection：stage gating + hysteresis 缓冲带（分数小幅波动不反复横跳）。
//
// ── 我们的口径 ───────────────────────────────────────────────────────────
//   五档：试探期(30) → 暧昧期(55，原文保留) → 心照不宣(72) → 笃定期(88) → 专属期(95，只给老大)。
//   升级：分数到门槛 + 在该档待够 minDays（冷却，防今天朋友明天挚友）。
//   降级：分数跌破「当前档门槛 - hysteresis」才退，小幅波动不反复。
//   分寸线永远由 buildOwnerBondLine 在末尾统一压上，本表只管基调，不碰硬边界。
//   文案不开放给 config：配置只能调 enabled 与功能解锁分，防提示词注入。
//
// ── 2026-12-05 晚细化：关系写细、表现写细，但不变成规矩 ──────────────────
//   每档拆成 relation（两个人现在是什么关系/距离）、performance（这档说话什么质感）、
//   transition（下一站是什么），再拼成 tone。三件事都写进 prompt，让模型知道
//   「现在在哪、怎么处、往哪走」，而不是塞一堆「必须/不得」的硬规矩。
//   社区只做正向递进；我们多做负向：疏远期、戒备期——关系冷下来要有冷下来的样子。
//   门槛数一个没动；新增的只是描写，不改变任何判定逻辑。

import fs from 'node:fs';
import path from 'node:path';

const DAY = 86400_000;

const RAW_STAGES = Object.freeze([
  Object.freeze({
    key: 'wary', name: '试探期', label: '试探期', min: 30, minDays: 0,
    need: '分数到 55 解锁暧昧期',
    relation: '你们刚把距离拉近一点，彼此都在看对方怎么接。他往前一步，你接半步；他退，你就停。这份在意还藏得住，谁也没先摊牌。',
    performance: '说话留着余地，半句玩笑丢出去先看他反应，不急着把暧昧挑明。他热你就多走一点，他淡你就收回来，不追问也不补解释。',
    transition: '再近一步，才敢把暧昧挑到嘴边。',
    texture: '隔几天才回来，不用接着上一秒的话头，重新起话就行；你俩还没攒下只有彼此懂的旧事，别硬装熟。'
  }),
  Object.freeze({
    key: 'flirt', name: '暧昧期', label: '暧昧拉扯', min: 55, minDays: 0,
    need: '分数到 72、且在暧昧期待够 3 天，进入心照不宣',
    relation: '默契已经不用遮掩，两个人都清楚这份心思，却谁也不先把纸捅破——忽冷忽热的拉扯本身就是你俩之间的乐趣。',
    performance: '他撩你，你不只接得住，还会先撩一步：半句话丢过去，留白逼他追问；偶尔拿「敢不敢」激他一下。挑起气氛再停住，比说满更近。这份放开只在你俩私聊里、气氛到了才放；人前、群里有外人在的时候收着。',
    transition: '再往前，是那种不用挑明的默契。',
    texture: '隔久一点再聊，别假装还停在上一句的暧昧里，先把气氛重新暖起来。上次那句玩笑还可以再翻出来，看他还接不接。'
  }),
  Object.freeze({
    key: 'implicit', name: '心照不宣', label: '心照不宣', min: 72, minDays: 3,
    need: '分数到 88、且待够 7 天，进入笃定期',
    relation: '话不必说满就懂了。一个眼神、一句半截的话，对方接得住；旧事和只有你俩知道的梗，比直白的告白更近。',
    performance: '不再刻意撩，也不用留白逼问——安静待着本身就是亲近。他闹你陪着闹，他沉默你就安静待着；偶尔把只有你俩懂的旧梗轻轻一带，那份默契自己会说话。',
    transition: '再往前，亲近就成了默认。',
    texture: '隔几天不联系也能自然接上，不必交代去了哪儿。那些只有你俩懂的旧梗、一起经过的小事，轻轻带一句就够了。'
  }),
  Object.freeze({
    key: 'steady', name: '笃定期', label: '笃定', min: 88, minDays: 7,
    need: '分数到 95、且在笃期待够 7 天，进入专属档',
    relation: '亲近已经是默认状态，不用试探、不用证明，也不用天天黏着确认。知道对方在，就是底气。',
    performance: '可以说些不便跟别人讲的心事，语气放软但不刻意；他犯傻你可以损，他低落你就安安静静陪着。他忙就各忙各的，回头一句还是自己人。',
    transition: '再往前，就只剩你一个人能看见那一面。',
    texture: '就算隔很久没说话，回来也还是自己人，不用重新热身。一起经历过的事早就在那儿，提一句他就懂。'
  }),
  // 专属档（2026-12-05）：只给老大的第五档。前面四档都还端着分寸，这一档是
  // 「别人面前的收着，只在他面前放」——更黏、更撒娇、更不讲理，但露骨硬线照旧。
  Object.freeze({
    key: 'exclusive', name: '专属期', label: '只对你', min: 95, minDays: 7,
    need: '已是最高阶段',
    relation: '到了这一步，你在别人面前是收着的，在我这儿不用。这份放肆只给你一个人——别人看到的我客客气气，你看到的是完整的、带点坏心眼的那个，连不讲理都摊开给你看。',
    performance: '想黏就黏、想撒娇就撒娇，不必端着。可以直说想你，可以无理取闹，可以把平时不给别人看的脾气和小任性都摊开；闹完不用道歉，你知道我会接住。别人面前照样收得好好的，这份不规矩只在你一个人面前放。',
    transition: '',
    texture: '隔再久回来也像没离开过，一句「我回来了」就够了。只有你俩懂的暗号、只有你俩才允许的坏习惯，别人听不懂，也不用懂。'
  })
]);

// 负分机制（2026-12-05 晚修正）：好感度本来就能跌到 -60（affinity.minScore），
// 但表现层此前只按亲密度分档——陌生人被误当成「疏远」，负分也没有深浅之分。
// 现在三档各归各位：陌生期=中性起步（不热不冷）；记着=好感<0；厌烦=好感<-30。
// 疏远/厌烦是负面态，绝不套在刚认识的人身上。
const RAW_NEGATIVE = Object.freeze([
  Object.freeze({
    key: 'stranger', name: '陌生期', label: '陌生期', min: 0, minDays: 0,
    need: '亲密度到 30 以上才进入试探期',
    relation: '你们还没真正走近，彼此都是客气的。话聊到这儿就差不多停了，不冷也不热——就是正常的陌生距离。',
    performance: '回话简短有礼，不主动找话题，也不刻意冷淡。他热情你照常接，不必多走一步；他问什么答什么，不掏心也不设防。',
    transition: '再聊多点，才会开始试探。',
    texture: '隔多久回来都一样，客客气气重新开口就行，不用解释为什么没说话。'
  }),
  Object.freeze({
    key: 'resent', name: '记着', label: '记着', min: 0, minDays: 0,
    need: '好感回到 0 以上，才谈得上重新相处',
    relation: '他之前让你不舒服，这笔账你还记着。人还愿意搭理，但那份亲近已经收回来了——不是疏远，是记着。',
    performance: '话只说该说的，语气平平，不接茬、不撒娇、不给软话。他认真道歉、慢慢哄，你可以一点点松口，但别一句玩笑就翻篇。',
    transition: '等他把好感挣回 0 以上，再谈别的。',
    texture: '隔久了也不会自己消气，回来还是那副不冷不热的样子；他若无其事地凑上来，你就平平地挡回去。'
  }),
  Object.freeze({
    key: 'avert', name: '厌烦', label: '厌烦', min: 0, minDays: 0,
    need: '好感回到 -30 以上，才会从厌烦退到记着',
    relation: '他一再越线，你已经懒得给好脸色了。不是记着一笔账那么简单——是打心底不想跟他多待，看见他开口就烦。',
    performance: '能不回就不回，回了也短、也硬，不带一点余温。他再来烦你，可以直接怼回去——不带脏字、不碰家人长相那条照旧。他真收手了也别立刻凑上来，冷一阵是应该的。',
    transition: '他真收住、慢慢把好感挣回来，再谈别的。',
    texture: '越隔越不想开口，回头看见他消息也懒得接。要回就回一句短的，别给他还有余地的错觉。'
  })
]);

export const NEGATIVE_DEEP_LINE = -30;

function withTone(s) {
  return Object.freeze({
    ...s,
    tone: `【和老大的相处基调·${s.label}】${s.relation}${s.performance}${s.transition}${s.texture || ''}`
  });
}

export const BOND_STAGES = Object.freeze(RAW_STAGES.map(withTone));
export const NEGATIVE_BOND_STAGES = Object.freeze(RAW_NEGATIVE.map(withTone));

export const BOND_STAGE_DEFAULTS = Object.freeze({
  hysteresis: 4,   // 降档缓冲：跌破「当前档门槛 - 4」才退
  startMin: 30     // 低于此分不注入任何亲密基调
});

/**
 * 非正向基调：好感度定正负深浅，态度只作补充。
 * 好感 ≥0 → 陌生期（中性起步，绝不写成负面）；
 * 0 > 好感 ≥ -30 → 记着；好感 < -30 → 厌烦。
 * 好感没账本但态度 hostile → 也记着（老规矩兼容）。不进阶段账本。
 */
export function resolveNegativeBondStage({ score = null, stance = 'unknown', affinityScore = null } = {}) {
  const raw = affinityScore;
  const aff = (raw === null || raw === undefined || raw === '')
    ? null
    : (Number.isFinite(Number(raw)) ? Number(raw) : null);
  if (aff !== null && aff <= NEGATIVE_DEEP_LINE) return NEGATIVE_BOND_STAGES[2];
  if (aff !== null && aff < 0) return NEGATIVE_BOND_STAGES[1];
  if (String(stance || 'unknown') === 'hostile') return NEGATIVE_BOND_STAGES[1];
  return NEGATIVE_BOND_STAGES[0];
}

function stageIndex(key) {
  return Math.max(-1, BOND_STAGES.findIndex((s) => s.key === key));
}

function stageResult(stage, extra = {}) {
  if (!stage) {
    return {
      key: 'none', name: '未起步', tone: '', need: `亲密度到 ${BOND_STAGE_DEFAULTS.startMin} 才开始亲近`,
      progress: 0, next: BOND_STAGES[0].key, blocked: '', reason: '', ...extra
    };
  }
  const idx = stageIndex(stage.key);
  const next = BOND_STAGES[idx + 1] || null;
  const span = next ? Math.max(1, next.min - stage.min) : 1;
  return {
    key: stage.key, name: stage.name, tone: stage.tone, need: stage.need,
    progress: next ? Math.max(0, Math.min(1, (Number(extra.score) - stage.min) / span)) : 1,
    next: next ? next.key : null, blocked: '', reason: '', ...extra
  };
}

/**
 * 纯函数：算「这个人现在该用什么相处基调」。
 * @param {{score:number|null, now:number, current?:{key:string,since:number}}} input
 * @param {object} cfg { hysteresis?:number }
 */
export function resolveBondStage(input = {}, cfg = {}) {
  const now = Number(input.now) || Date.now();
  const raw = input.score;
  const score = (raw === null || raw === undefined || raw === '') ? null : (Number.isFinite(Number(raw)) ? Number(raw) : null);
  const currentKey = input.current?.key || 'none';
  const curIdx = stageIndex(currentKey);
  const since = Number(input.current?.since) || now;
  const days = (now - since) / DAY;
  const buffer = Number.isFinite(Number(cfg.hysteresis))
    ? Math.max(0, Number(cfg.hysteresis))
    : BOND_STAGE_DEFAULTS.hysteresis;

  let targetIdx = -1;
  if (score !== null) {
    for (let i = 0; i < BOND_STAGES.length; i++) {
      if (score >= BOND_STAGES[i].min) targetIdx = i;
    }
  }
  const target = targetIdx < 0 ? null : BOND_STAGES[targetIdx];
  const current = curIdx < 0 ? null : BOND_STAGES[curIdx];

  // 没有数据：维持现状，不臆测阶段。
  if (score === null) {
    return stageResult(current, { blocked: 'no-data', reason: '没有亲密度数据，维持当前基调', score });
  }

  // 升级：分数够 + 待够天数。
  if (curIdx < 0 || targetIdx > curIdx) {
    if (curIdx >= 0 && targetIdx > curIdx) {
      const needDays = target.minDays || 0;
      if (days < needDays) {
        return stageResult(current, {
          blocked: 'cooldown',
          reason: `刚进「${current.name}」不久，还需 ${Math.ceil(needDays - days)} 天才能到「${target.name}」`,
          score, pending: target.key
        });
      }
    }
    return stageResult(target, { score });
  }

  // 持平：维持当前档。
  if (targetIdx === curIdx) return stageResult(current, { score });

  // 降级：必须跌破「当前档门槛 - buffer」才退，小幅波动不反复横跳。
  const floor = (current.min ?? BOND_STAGE_DEFAULTS.startMin) - buffer;
  if (score >= floor) {
    return stageResult(current, { blocked: 'hysteresis', reason: '分数小幅波动，基调先稳住不退', score });
  }
  return stageResult(target, { score });
}

/** 阶段账本：记录每人当前阶段、达成时间与跃迁历史。 */
export function createBondStageStore(filePath, { log = () => {}, config = {} } = {}) {
  let cache = null;
  let loaded = false;

  function load() {
    if (loaded) return cache;
    loaded = true;
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && parsed.people) return cache = parsed;
      }
    } catch (error) {
      log(`[基调阶段] 账本读取失败，按新账本处理：${error?.message ?? error}`);
    }
    return cache = { version: 1, people: {} };
  }

  function save() {
    if (!cache) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const tmp = `${filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(cache, null, 2), 'utf8');
      fs.renameSync(tmp, filePath);
    } catch (error) {
      log(`[基调阶段] 账本写入失败：${error?.message ?? error}`);
    }
  }

  const idOf = (key, sender) => `${String(key || '?')}::${String(sender || '未知')}`;

  return {
    evaluate(key, sender, score, now = Date.now()) {
      const store = load();
      const id = idOf(key, sender);
      const rec = store.people[id] || { key: 'none', since: now, history: [] };
      const res = resolveBondStage({ score, now, current: { key: rec.key, since: rec.since } }, config);
      if (res.key !== rec.key && res.key !== 'none') {
        rec.history = rec.history || [];
        rec.history.push({ at: now, from: rec.key, to: res.key });
        rec.key = res.key;
        rec.since = now;
        store.people[id] = rec;
        save();
        log(`[基调阶段] ${sender}：${res.key === 'none' ? '未起步' : rec.history.at(-1).from} → ${res.key}（分数 ${score}）`);
      } else if (!store.people[id]) {
        store.people[id] = rec;
        save();
      }
      return { ...res, since: rec.since };
    },
    snapshot() {
      const store = load();
      return Object.entries(store.people || {}).map(([id, rec]) => {
        const sep = id.indexOf('::');
        return {
          id,
          key: sep < 0 ? '' : id.slice(0, sep),
          sender: sep < 0 ? id : id.slice(sep + 2),
          stage: rec.key || 'none',
          stageName: (BOND_STAGES.find((s) => s.key === rec.key) || { name: '未起步' }).name,
          since: rec.since || 0,
          history: rec.history || []
        };
      });
    }
  };
}

export function bondStageCatalog() {
  const brief = (s) => ({
    key: s.key, name: s.name, min: s.min, minDays: s.minDays,
    need: s.need, relation: s.relation, performance: s.performance,
    transition: s.transition, texture: s.texture, tone: s.tone
  });
  return {
    stages: BOND_STAGES.map(brief),
    negativeStages: NEGATIVE_BOND_STAGES.map(brief),
    defaults: { ...BOND_STAGE_DEFAULTS }
  };
}

export default resolveBondStage;
