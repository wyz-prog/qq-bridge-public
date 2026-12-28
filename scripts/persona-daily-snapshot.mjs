#!/usr/bin/env node
/**
 * 人格留档：每天把她的 persona.md 存一份到 persona.history/，按日期+时间命名。
 * 照 dsh-world lib/self.js 的 keepSelfCopy：她的「我」每次变化都留底，改坏了能翻回去。
 *
 * 用法：
 *   node scripts/persona-daily-snapshot.mjs          # 跑一次（内容有变化才写）
 *   node scripts/persona-daily-snapshot.mjs --dry    # 只看会不会写
 *   node scripts/persona-daily-snapshot.mjs --list   # 列已有留档
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';

const SOURCES = [
    '/srv/\agent-data\\.dsh\\worlds\\default\\persona.md',
];
const HISTORY_DIR = '/srv/\agent-data\\.dsh\\worlds\\default\\persona.history';
const KEEP = 400;

const args = new Set(process.argv.slice(2));
const DRY = args.has('--dry');
const LIST = args.has('--list');

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const stamp = () => {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

if (LIST) {
    if (!existsSync(HISTORY_DIR)) { console.log('还没有留档'); process.exit(0); }
    const files = readdirSync(HISTORY_DIR).filter((f) => f.endsWith('.md')).sort();
    for (const f of files) {
        const st = statSync(join(HISTORY_DIR, f));
        console.log(`${f}  ${st.size} B  ${st.mtime.toISOString()}`);
    }
    console.log(`共 ${files.length} 份`);
    process.exit(0);
}

let wrote = 0;
for (const src of SOURCES) {
    if (!existsSync(src)) { console.log(`跳过（不存在）：${src}`); continue; }
    const buf = readFileSync(src);
    const digest = sha(buf);

    // 跟已有留档比：一模一样就不重复存
    let sameAsExisting = false;
    if (existsSync(HISTORY_DIR)) {
        for (const f of readdirSync(HISTORY_DIR)) {
            if (!f.endsWith('.md')) continue;
            try {
                if (sha(readFileSync(join(HISTORY_DIR, f))) === digest) { sameAsExisting = true; break; }
            } catch { /* 读不了就跳过 */ }
        }
    }
    if (sameAsExisting) { console.log(`没变化，不存：${src}`); continue; }

    const name = `${stamp()}.md`;
    const target = join(HISTORY_DIR, name);
    if (DRY) { console.log(`会写：${target}（${buf.length} B）`); wrote++; continue; }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, buf);
    console.log(`已存：${target}（${buf.length} B）`);
    wrote++;
}

// 只保留最近 KEEP 份（几十年也到不了，防的是异常刷屏）；这里只提醒，不自动删
if (!DRY && existsSync(HISTORY_DIR)) {
    const files = readdirSync(HISTORY_DIR).filter((f) => f.endsWith('.md')).sort();
    if (files.length > KEEP) {
        console.log(`已有 ${files.length} 份，超过 ${KEEP} 份上限，最早的是 ${files[0]}（不会自动删，需要时手工清）`);
    }
}
console.log(wrote ? `完成，写入 ${wrote} 份` : '完成，无新内容');