// check-scaffold-retire.mjs — 判断「我会的本事」这页是不是已经她自己撑起来了。
// 判据（三条全中才算 READY）：①有 ≥3 条她自己写的条目；②落在 ≥3 个不同日期；
// ③正文 ≥120 字（太短说明只是抄了个标题）。READY 才该把 alarm.md 里那句脚手架撤掉。
// 用法：node check-scaffold-retire.mjs [--page=路径] [--template=路径] [--apply]
// 不加 --apply 只报状态；加 --apply 才改模板（先备份）。
import { readFileSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';

const arg = (name, fallback) => {
    const hit = process.argv.find(a => a.startsWith(`--${name}=`));
    return hit ? hit.slice(name.length + 3) : fallback;
};
const pagePath = arg('page', '/srv/\agent-data\\.dsh\\worlds\\default\\room\\认识\\我会的本事.md');
const templatePath = arg('template', '/home/user\\.dsh\\profiles\\desktop\\local-plugins\\her-world\\templates\\alarm.md');
const apply = process.argv.includes('--apply');
const SCAFFOLD = '自己手上会用的本事、摸索出来的用法，收进「我会的本事」这一页';

export function judge(text) {
    const lines = String(text ?? '').split(/\r?\n/);
    const entries = lines.filter(line => /^\s*[-*]\s+\S/.test(line));
    const dates = new Set();
    for (const line of entries) {
        const d = line.match(/(\d{2})-(\d{2})/) || line.match(/(\d{4})-(\d{2})-(\d{2})/);
        if (d)
            dates.add(d[0]);
    }
    const chars = lines.join('').replace(/\s/g, '').length;
    const reasons = [];
    if (entries.length < 3)
        reasons.push(`条目只有 ${entries.length} 条（要 ≥3）`);
    if (dates.size < 3)
        reasons.push(`日期只散了 ${dates.size} 天（要 ≥3，说明是连着三次写的而不是一次补完）`);
    if (chars < 120)
        reasons.push(`正文 ${chars} 字（要 ≥120，现在多半只有标题）`);
    return { entries: entries.length, days: dates.size, chars, ready: reasons.length === 0, reasons };
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('check-scaffold-retire.mjs')) {
    const text = existsSync(pagePath) ? readFileSync(pagePath, 'utf8') : '';
    const verdict = judge(text);
    if (!verdict.ready) {
        console.log(`NOT_READY｜条目 ${verdict.entries} / 日期 ${verdict.days} / 字数 ${verdict.chars}`);
        for (const reason of verdict.reasons)
            console.log('  - ' + reason);
    }
    else {
        console.log(`READY｜条目 ${verdict.entries} / 日期 ${verdict.days} / 字数 ${verdict.chars}`);
        if (!apply) {
            console.log('  她这页已经自己撑起来了，可以撤脚手架。要撤加 --apply。');
        }
        else {
            const source = readFileSync(templatePath, 'utf8');
            const lines = source.split(/\r?\n/);
            const kept = lines.filter(line => !line.includes(SCAFFOLD));
            if (kept.length === lines.length) {
                console.log('  模板里找不到那句脚手架，可能已经撤过了。');
            }
            else {
                const backup = `${templatePath}.bak-scaffold-${new Date().toISOString().replace(/[:.]/g, '').slice(0, 15)}`;
                copyFileSync(templatePath, backup);
                writeFileSync(templatePath, kept.join('\n'), 'utf8');
                console.log(`  已撤脚手架（删 ${lines.length - kept.length} 行），备份 ${backup}`);
            }
        }
    }
}
