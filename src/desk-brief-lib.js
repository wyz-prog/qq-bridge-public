// 桌面简报（2026-12-14）—— 把「老大这台电脑此刻是什么状态」翻成她能读懂的一两句话。
//
// ── 为什么要这一层 ────────────────────────────────────────────────────────
// 她会自己找事做，但她对"老大"的全部认知原来只有两档：在场 / 离开。
// 粒度太粗，结果两种都不像人：
//   · 他在开会，她照常画画、截图、发消息 —— 抢麦克风抢焦点；
//   · 他在打游戏，她还在后台跑重活 —— 卡的是他的这一局。
// 真实的人知道同一件事在不同场合有不同分寸：开会别出声，游戏别抢焦点，
// 他在写代码的时候可以自己看会儿东西，但他刚走开的那十几分钟才是她的时间。
//
// ── 边界（别改坏）────────────────────────────────────────────────────────
// 1. **只读不采样**：采样在 scripts/autonomous-resource.mjs，这里只把快照翻成人话。
//    采样失败 / 字段缺失一律降级成"按他在的情况办"，绝不猜她不认识的状态。
// 2. **只提分寸，不改权限**：这段文字进提示词，是"你该有什么眼色"，
//    不是"你被禁止做 X"。真正的并发限制在 autonomous-lane-lib（车道），权限在 policy-lib。
// 3. **零模型调用、零 token 浪费**：纯字符串拼接；没有快照就返回空串，一个字不占。
// 4. 措辞用陈述句，不用祈使清单：这个仓库踩过坑（祈使句会被读成任务清单，
//    见 sticker-lib 的教训），"老大在开会"比"你不许说话"更像她自己看出来的。

import fs from 'node:fs';
import path from 'node:path';

// 前台分类 → 她该有的分寸。键与 autonomous-foreground-lib 的 class 对齐；
// 那边改了分类名这里要跟着改（测试里有一条守着这份对齐）。
export const DESK_RULES = Object.freeze({
  away: {
    label: '不在电脑前（锁屏或离开很久了）',
    rule: '这会儿是你的时间：想画画、唱歌、翻相册、联网看点什么都可以，但一次只干一件吃资源的活，别开一堆。'
  },
  idle: {
    label: '刚走开（屏幕还亮着）',
    rule: '他随时可能回来。你可以安静地做点自己的事，重活挑一件就够，做完就收。'
  },
  meeting: {
    label: '在开会',
    rule: '别出声、别截图、别发消息打岔——有话等他散会。'
  },
  'active-heavy': {
    label: '在跑吃硬件的东西（游戏/渲染/编译）',
    rule: '别抢焦点、别占带宽。吃资源的活先排着，等他这一段过去；安静的活照做。'
  },
  media: {
    label: '在全屏看片',
    rule: '安静点：别开声音、别截图、别另开播放——他的画面掉了会很明显。'
  },
  'active-light': {
    label: '正常用电脑',
    rule: '你可以做事，但重活要排队，一次只开一个，做完再开下一个。'
  }
});

/** 快照里没有/认不出的分类时的兜底措辞：按"他在"办，宁可她少做。 */
const FALLBACK_RULE = '我这会儿看不见老大在用哪个程序——按"他在"的情况办：安静的事照做，吃资源的活先排着。';

function readJsonSafe(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
}

/**
 * 读资源快照（state/resource.json，由 scripts/autonomous-resource.mjs --write 落盘）。
 * 过期快照（>maxAgeMs）当没有：拿一小时前的"他在开会"指导现在，比不说话更糟。
 */
export function readDeskSnapshot(stateDir, { now = Date.now(), maxAgeMs = 15 * 60 * 1000 } = {}) {
  const raw = readJsonSafe(path.join(stateDir, 'resource.json'));
  if (!raw || typeof raw !== 'object') return null;
  const at = Number(raw.at);
  if (Number.isFinite(at) && now - at > Math.max(60_000, Number(maxAgeMs) || 0)) {
    return { ...raw, stale: true, ageMs: now - at };
  }
  return { ...raw, stale: false, ageMs: Number.isFinite(at) ? now - at : null };
}

/** 读车道占用（state/heavy-lane.json，由 autonomous-lane-lib 维护）。没有就 null。 */
export function readHeavyLane(stateDir, { now = Date.now() } = {}) {
  const raw = readJsonSafe(path.join(stateDir, 'heavy-lane.json'));
  if (!raw || typeof raw !== 'object') return null;
  const expiresAt = Number(raw.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt <= now) return null;   // 过期当没有
  return raw;
}

/** 读每日用量摘要（state/pc-usage-summary.json）。没有就 null —— 不给就不说。 */
export function readUsageSummary(stateDir) {
  const raw = readJsonSafe(path.join(stateDir, 'pc-usage-summary.json'));
  return raw && typeof raw === 'object' ? raw : null;
}

/**
 * 把作息摘要压成一句话：只在"这个点有明显倾向"时才说话。
 * 判据：该小时样本 ≥ minSamples 且活跃比例 ≥ 0.7（在）/ ≤ 0.3（不在），否则闭嘴。
 */
export function summarizeHabit(summary, { hour = new Date().getHours(), minSamples = 6 } = {}) {
  const hours = summary && typeof summary === 'object' ? summary.hours : null;
  if (!hours || typeof hours !== 'object') return '';
  const slot = hours[String(hour)] ?? hours[hour];
  if (!slot || typeof slot !== 'object') return '';
  const total = Number(slot.samples) || 0;
  const active = Number(slot.active) || 0;
  if (total < minSamples) return '';
  const ratio = active / total;
  if (ratio >= 0.7) return `他平时这个点（${hour} 点）基本都在电脑前，别指望能独占机器。`;
  if (ratio <= 0.3) return `他平时这个点（${hour} 点）多半不用这台电脑，你可以放开点用——但别一连串狂开。`;
  return '';
}

// 进程全路径对她没用（她也记不住 /srv/Doubao\app\Doubao.exe），
// 说成"前台：豆包"才像人话。常见应用给中文名，其余退到可执行文件名。
const APP_ALIASES = Object.freeze({
  doubao: '豆包',
  chrome: '浏览器',
  msedge: '浏览器',
  firefox: '浏览器',
  iexplore: '浏览器',
  explorer: '资源管理器',
  code: 'VS Code',
  devenv: 'VS',
  wechat: '微信',
  qq: 'QQ',
  wxwork: '企业微信',
  feishu: '飞书',
  lark: '飞书',
  wemeetapp: '腾讯会议',
  zoom: 'Zoom',
  teams: 'Teams',
  steam: 'Steam',
  leagueclient: 'LOL',
  leagueclientux: 'LOL',
  yuanmeng: '(游戏)',
  vlc: '播放器',
  potplayermini64: '播放器',
  potplayermini: '播放器',
  mpv: '播放器',
  keepass: '密码库',
  windowsterminal: '终端',
  powershell: '终端',
  cmd: '终端'
});

function shortAppName(processPath) {
  const raw = String(processPath || '').trim();
  if (!raw) return '';
  const base = raw.split(/[\\/]/).pop() || raw;
  const stem = base.replace(/\.exe$/i, '');
  const alias = APP_ALIASES[stem.toLowerCase()];
  return alias || stem.slice(0, 24);
}

/**
 * 生成「【这台电脑现在】」段落。
 *
 * @param {{snapshot?:object, lane?:object, summary?:object, now?:number}} opts
 * @returns {string} 段落（结尾带两个换行）；没快照时返回空串
 */
export function buildDeskBriefBlock({ snapshot = null, lane = null, summary = null, now = Date.now() } = {}) {
  if (!snapshot || typeof snapshot !== 'object') return '';
  if (snapshot.stale) {
    return `【这台电脑现在】${FALLBACK_RULE}（上一次状态已经是 ${Math.round((Number(snapshot.ageMs) || 0) / 60000)} 分钟前，可能早变了）\n\n`;
  }
  const fg = snapshot.foreground && typeof snapshot.foreground === 'object' ? snapshot.foreground : null;
  const cls = fg && typeof fg.class === 'string' ? fg.class : '';
  const mapped = DESK_RULES[cls];
  const label = mapped ? mapped.label : FALLBACK_RULE;
  const rule = mapped ? mapped.rule : '';

  const bits = [];
  bits.push(fg && fg.process ? `老大${label}（前台：${shortAppName(fg.process)}）。` : `老大${label}。`);
  if (rule) bits.push(rule);
  if (fg && fg.privacyNoCapture === true) bits.push('这会儿前台是隐私窗口（密码/银行/私聊），别截图。');

  // 车道上还有重活在排队：提醒她别重复发起（"排队"要让她看得见，否则她会以为没人管）。
  if (lane && lane.action) {
    const leftMin = Math.max(1, Math.round((Number(lane.expiresAt) - now) / 60000));
    bits.push(`你先前那件重活（${String(lane.action).slice(0, 12)}）还在队里，${leftMin} 分钟内别重复开。`);
  }

  const habit = summarizeHabit(summary, { hour: new Date(now).getHours() });
  if (habit) bits.push(habit);

  return `【这台电脑现在】${bits.join('')}\n\n`;
}

// ── 小修小补：她发现的小毛病，还没跟他说 ────────────────────────────────
//
// 为什么单独一段：这是"真人相"最像人的一处——不是你问她她才有反应，
// 而是她自己在旁边看见了、攒着、找个话口提一句。但提第二次就变唠叨，
// 所以同一条只提一次：bridge 调 markHandyOfferTold 记账，之后不再注入。

export function readHandyOffer(stateDir) {
  const raw = readJsonSafe(path.join(stateDir, 'autonomous', 'handy-offer.json'));
  if (!raw || typeof raw !== 'object' || !raw.text) return null;
  return raw;
}

export function markHandyOfferTold(stateDir, offer, { now = Date.now() } = {}) {
  if (!offer) return false;
  try {
    const file = path.join(stateDir, 'autonomous', 'handy-offer.json');
    const next = { ...offer, toldAt: now };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * 生成「【你攒着的一件事】」段落。
 * @returns {string} 有未提过的 offer 才返回；长度控制在 60 字以内的引用 + 一句提示
 */
export function buildHandyOfferBlock({ offer = null, now = Date.now(), maxAgeMs = 3 * 24 * 3600 * 1000 } = {}) {
  if (!offer || !offer.text) return '';
  const at = Number(offer.at) || 0;
  if (at && now - at > maxAgeMs) return '';      // 三天前的小事就别再翻出来了
  if (Number(offer.toldAt) > 0 && Number(offer.toldAt) >= at) return '';  // 提过了
  const who = String(offer.target || '').includes('src/') ? '（这条在源码里，得他点头你才动）' : '';
  return `【你攒着的一件事】你发现了：${String(offer.text).slice(0, 60)}。还没跟老大说——找到话口顺口提一句就行，别专门汇报，也别提第二遍。${who}\n\n`;
}