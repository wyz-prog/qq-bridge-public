// her-life-cli — 她的一天：看状态、定闹钟、算到点该说什么。应用级，不绑会话。
// 用法：
//   node her-life-cli.mjs status
//   node her-life-cli.mjs add --in=25 --note="锅里的汤"        # 相对时间（≥20 分钟会带抖动）
//   node her-life-cli.mjs add --at=2026-12-18T09:30:00+08:00 --note="开会"
//   node her-life-cli.mjs clear
//   node her-life-cli.mjs tick            # 只算，不记账、不发
//   node her-life-cli.mjs tick --apply    # 记账
//   node her-life-cli.mjs tick --send     # 记账并真的发到 QQ（她自己读到）
import { pathToFileURL } from 'node:url';

const base = 'D:/agent-data/.dsh/plugins/';
const life = await import(pathToFileURL(base + 'her-life/lib/index.js').href);
const arg = (name) => process.argv.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const has = (name) => process.argv.includes(`--${name}`);
const TZ = arg('tz') || 'Asia/Shanghai';
const file = process.env.HER_LIFE_FILE || life.DEFAULT_LIFE_FILE;
const [command] = process.argv.slice(2);
const now = Date.now();

const state = life.readState(file);
const fmt = (at) => life.localText(at, TZ).slice(0, 16).replace('T', ' ');

if (command === 'status') {
    console.log(`状态文件：${file}`);
    console.log(`每天：${state.wake} 醒，${state.review} 回顾`);
    if (state.alarm) {
        const left = Date.parse(state.alarm.at) - now;
        console.log(`闹钟：${fmt(state.alarm.at)}${left > 0 ? `（还有 ${life.formatDuration(left)}）` : '（已经到点）'}${state.alarm.note ? `｜念头「${state.alarm.note}」` : ''}`);
    }
    else
        console.log('闹钟：没有');
    const firedKeys = Object.keys(state.fired ?? {});
    if (firedKeys.length)
        console.log(`最近记账：${firedKeys.map(k => `${k}=${life.localText(Date.parse(state.fired[k]), TZ).slice(5, 16).replace('T', ' ')}`).join('，')}`);
}
else if (command === 'add') {
    const at = life.resolveAlarmTime({
        at: arg('at'),
        afterMinutes: arg('in') !== undefined ? Number(arg('in')) : undefined,
    }, now, { timeZone: TZ, note: arg('note') ?? '' });
    state.alarm = { at: new Date(at).toISOString(), note: arg('note') ?? '', source: 'plan', setAt: new Date(now).toISOString() };
    life.writeState(state, file);
    console.log(`记下了：${fmt(at)} 提醒${arg('note') ? `，念头「${arg('note')}」` : ''}。`);
}
else if (command === 'clear') {
    const had = state.alarm;
    state.alarm = null;
    life.writeState(state, file);
    console.log(had ? `取消了 ${fmt(had.at)} 的提醒。` : '本来就没有自己定的闹钟。');
}
else if (command === 'tick') {
    const items = life.dueItems(state, now, { timeZone: TZ });
    if (!items.length) {
        console.log('（现在没到点）');
    }
    for (const item of items)
        console.log(item.text);
    if (items.length && (has('apply') || has('send'))) {
        for (const item of items)
            life.markFired(state, item.key, now);
        if (state.alarm && Date.parse(state.alarm.at) <= now)
            state.alarm = null;
        life.writeState(state, file);
    }
    if (items.length && has('send')) {
        const send = await import(pathToFileURL(base + 'her-qq-send/lib/index.js').href);
        for (const item of items) {
            try {
                const sent = await send.sendText(item.text);
                console.log(`已发：messageId ${sent?.messageId ?? sent?.data?.message_id ?? '（无回执）'}`);
            }
            catch (error) {
                console.log(`发送失败（已记账，10 分钟内不重发）：${error?.message ?? error}`);
            }
        }
    }
}
else {
    console.log('用法：status | add --in=N --note=… / add --at=ISO --note=… | clear | tick [--apply] [--send]');
}
