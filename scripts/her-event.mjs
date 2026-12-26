// her-event — 往她的事件队列里丢一条（2026-12-23，阶段 2 的写入口）。
// 用法：node scripts/her-event.mjs "桥接崩了" [--kind=bridge] [--id=自定义幂等键]
// 为什么要单独一个入口：任何脚本/人都只往 events.jsonl 追加一行，投递、去重、限速
// 全在 her-events-pump 里做；写的人不需要知道 her-qq-send 和退避台账。
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

const argv = process.argv.slice(2);
const opt = (name) => {
    const eq = argv.find((a) => a.startsWith(`--${name}=`));
    return eq ? eq.slice(name.length + 3) : '';
};
const text = argv.filter((a) => !a.startsWith('--')).join(' ').trim();
const EVENTS = opt('events') || '/srv/\qq-bridge\\state\\events.jsonl';

if (!text) {
    console.error('用法：node scripts/her-event.mjs "要说的事" [--kind=bridge] [--id=幂等键]');
    process.exit(2);
}

const row = {
    id: opt('id') || `ev:${randomUUID().slice(0, 8)}`,
    at: new Date().toISOString(),
    kind: opt('kind') || 'note',
    text,
};
mkdirSync(dirname(EVENTS), { recursive: true });
appendFileSync(EVENTS, `${JSON.stringify(row)}\n`, 'utf8');
console.log(`[event] 已入队 ${row.id} → ${EVENTS}`);
