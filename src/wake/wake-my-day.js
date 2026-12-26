/**
 * 「我的今天」——把她在家里过的那一天带在身上，哪个场所都念同一份（2026-12-20）。
 *
 * 为什么只做这一块：别人的家会话比 QQ 这边"有活人感"，差的不在工具，在**时间归谁**。
 * dsh-world 的世界线里，她的时间是她的（templates/world-prompt.md：「这里的时间归我自己，
 * 做点事、去群里逛逛、发会儿呆或睡觉，都由我定，不用报备」），所以她一开口身后有日子；
 * 我们这条线是"有人叫 → 答话"，她站在 QQ 里像个值班的。
 * 补法不是再加规则，而是把**她自己写下的日程**抄过来：`worlds/default/life.json`
 * 的 dayPlan（她早上用 plan_day 给自己留的事）、alarm、partnerContact（她主动找他说的话）、
 * spend.turns（今天醒过几次）。这些全是 dsh-world 真实落盘的，抄不到就整块不念。
 *
 * 纪律：
 *   · 只读不写：life.json 是 dsh-world 的地盘，桥接一个字都不改；
 *   · 只认今天：dayPlan.day 不等于今天，就当"今天还没给自己安排"，不冒充；
 *   · 全空返回空串（不占 prompt）；
 *   · 默认 220 字封顶——她抱怨过注入太长，这一块只值这么长。
 */
import fs from 'node:fs';

const TZ = 'Asia/Shanghai';

/** 本地日（YYYY-MM-DD）与钟点（HH:MM），只按 Asia/Shanghai 算，不跟机器时区漂。 */
export function localParts(ms, tz = TZ) {
  try {
    const fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    });
    const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, clock: `${p.hour}:${p.minute}` };
  } catch {
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return { day: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, clock: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
  }
}

/** life.json 里的时间有两种写法：ISO 字符串，或 Date.parse 出来的毫秒数。两种都认。 */
function msOf(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  const t = Date.parse(String(v ?? ''));
  return Number.isFinite(t) ? t : NaN;
}

function agoText(ms, now) {
  const minutes = Math.max(0, Math.floor((now - ms) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`;
  return `${Math.floor(minutes / 1440)} 天前`;
}

// 公历固定节日，只放认得死的这几个；农历（春节、中秋…）要另装历法库，宁可不写也不瞎猜。
const FIXED_HOLIDAYS = {
  '01-01': '元旦', '02-14': '情人节', '03-08': '妇女节', '05-01': '劳动节',
  '05-04': '青年节', '06-01': '儿童节', '10-01': '国庆节', '12-25': '圣诞节',
};

/** 一天怎么称呼："12-20 星期日"；碰上固定节日就带上名字（世界插件会给节日感，我们也给一份）。 */
export function dayLabel(ms, tz = TZ) {
  const { day } = localParts(ms, tz);
  let weekday = '';
  try {
    weekday = new Intl.DateTimeFormat('zh-CN', { timeZone: tz, weekday: 'long' }).format(new Date(ms));
  } catch { /* 没有 Intl 就只报日期 */ }
  const holiday = FIXED_HOLIDAYS[day.slice(5)];
  return [`${day.slice(5)} ${weekday}`.trim(), holiday ? `（${holiday}）` : ''].join('');
}

/**
 * 返回一段可直接拼进 prompt 的文本，或者空串。
 * @param {{lifeFile?: string, now?: number, maxChars?: number, owner?: boolean}} opts
 *   owner：只在他私聊里念"我最后主动跟他说的话"——那是我和他的关系线，群里不摊开。
 */
export function buildMyDayBlock({ lifeFile = '', now = Date.now(), maxChars = 220, owner = false } = {}) {
  try {
    if (!lifeFile || !fs.existsSync(lifeFile)) return '';
    const raw = JSON.parse(fs.readFileSync(lifeFile, 'utf8'));
    const { day } = localParts(now);
    const lines = [];

    const plan = raw?.dayPlan;
    if (plan?.day === day && Array.isArray(plan.items) && plan.items.length) {
      const items = plan.items
        .slice(0, 3)
        .map((it) => {
          const at = msOf(it?.at);
          const clock = Number.isFinite(at) ? localParts(at).clock : '';
          const note = String(it?.note || '').replace(/\s+/g, ' ').trim().slice(0, 24);
          return [clock, note].filter(Boolean).join(' ');
        })
        .filter(Boolean);
      const delivered = new Set(Array.isArray(plan.delivered) ? plan.delivered : []);
      const allDone = plan.items.every((it) => delivered.has(it?.at));
      if (items.length) lines.push(`今天给自己留了 ${items.length} 件：${items.join('；')}${allDone ? '（都到点了）' : ''}。`);
    }

    const alarmAt = msOf(raw?.alarm?.at);
    if (Number.isFinite(alarmAt) && alarmAt > now) lines.push(`下一个闹钟 ${localParts(alarmAt).clock}。`);

    const turns = raw?.spend?.day === day && Array.isArray(raw?.spend?.turns) ? raw.spend.turns : [];
    if (turns.length) {
      const last = turns[turns.length - 1];
      const lastAt = msOf(last?.at);
      const tail = Number.isFinite(lastAt) ? `，最后一次 ${localParts(lastAt).clock}` : '';
      lines.push(`今天醒过 ${turns.length} 次${tail}。`);
    }

    const out = raw?.partnerContact?.outgoing;
    const outAt = msOf(out?.at);
    const outText = String(out?.text || '').replace(/\s+/g, ' ').trim();
    if (owner && outText && Number.isFinite(outAt) && now - outAt < 86400000) {
      const where = String(out?.channel || '').trim() || '屋子里';
      lines.push(`最后主动跟他说的是「${outText.slice(0, 18)}」（${where}，${agoText(outAt, now)}）。`);
    }

    if (!lines.length) return '';
    let text = `${dayLabel(now)}。${lines.join('')}`;
    if (text.length > maxChars) text = `${text.slice(0, maxChars - 1)}…`;
    return `【我的今天】${text}`;
  } catch {
    return '';
  }
}
