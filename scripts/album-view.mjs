#!/usr/bin/env node
/**
 * 小吉的相册查看器。
 *
 *   node scripts/album-view.mjs                 列清单（时间 / 说明 / 标签 / 尺寸）
 *   node scripts/album-view.mjs --export        顺手把图导成文件（state/album-view/img/）
 *   node scripts/album-view.mjs --html          生成单文件图册 state/album-view/album.html（图内嵌，双击就能看）
 *   node scripts/album-view.mjs --html --export 两样都要
 *
 * 只读：不会往她的相册里写任何东西。
 */
import { DatabaseSync } from 'node:sqlite';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DB = process.env.ALBUM_DB || 'D:/agent-data/.dsh/worlds/default/photos/album.sqlite';
const OUT_DIR = process.env.ALBUM_OUT || 'D:/qq-bridge/state/album-view';
const argv = process.argv.slice(2);
const want = (flag) => argv.includes(flag);

if (!existsSync(DB)) {
    console.log('相册库还没建出来：' + DB);
    process.exit(0);
}

const db = new DatabaseSync(DB, { readOnly: true });
let rows = [];
try {
    rows = db.prepare('SELECT id,savedAt,ref,description,tags,data FROM photos ORDER BY rowid DESC').all();
} finally {
    /* 保持连接开着给后面的导出用 */
}

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' };
/** savedAt 存的是 UTC 的 ISO 串，展示一律转成本机时间，别让老大看着差 8 小时。 */
const localStamp = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16).replace('T', ' ');
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const meta = (row) => {
    let ref = {};
    try { ref = JSON.parse(row.ref); } catch { /* 坏行不该拦住整本相册 */ }
    let tags = [];
    try { tags = JSON.parse(row.tags); } catch { /* 同上 */ }
    return { ref, tags };
};

if (!rows.length) {
    console.log('相册是空的（一张都还没收）。');
} else {
    console.log(`相册共 ${rows.length} 张：\n`);
    for (const row of rows) {
        const { ref, tags } = meta(row);
        const size = ref.width && ref.height ? `${ref.width}×${ref.height}` : '尺寸未知';
        const kb = ref.bytes ? `${Math.round(ref.bytes / 1024)}KB` : '';
        const line = [
            localStamp(row.savedAt),
            size,
            kb,
            row.description || '（没写说明）',
            tags.length ? '#' + tags.join(' #') : '',
        ].filter(Boolean).join(' ｜ ');
        console.log('  ' + line);
    }
}

if (want('--export') || want('--html')) mkdirSync(OUT_DIR, { recursive: true });

if (want('--export') && rows.length) {
    const imgDir = join(OUT_DIR, 'img');
    mkdirSync(imgDir, { recursive: true });
    let n = 0;
    for (const row of rows) {
        const { ref } = meta(row);
        const ext = EXT[ref.mediaType] || 'bin';
        const name = `${localStamp(row.savedAt).slice(0, 10)}-${row.id.replace(/^photo-/, '').slice(0, 8)}.${ext}`;
        writeFileSync(join(imgDir, name), Buffer.from(row.data));
        n += 1;
    }
    console.log(`\n导出 ${n} 张 → ${imgDir}`);
}

if (want('--html')) {
    const cards = rows.map((row) => {
        const { ref, tags } = meta(row);
        const ext = EXT[ref.mediaType] || 'png';
        const b64 = Buffer.from(row.data).toString('base64');
        const when = localStamp(row.savedAt);
        const tagHtml = tags.map((t) => `<span class="tag">${esc(t)}</span>`).join('');
        return `<figure>
  <img src="data:image/${ext};base64,${b64}" alt="${esc(row.description || when)}" loading="lazy">
  <figcaption><b>${esc(when)}</b>${tagHtml ? '<br>' + tagHtml : ''}${row.description ? '<p>' + esc(row.description) + '</p>' : ''}</figcaption>
</figure>`;
    }).join('\n');

    const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>小吉的相册</title>
<style>
  :root { color-scheme: light; }
  body { margin:0; padding:32px 28px 64px; background:#faf8f5; color:#2b2724;
         font:15px/1.7 "PingFang SC","Microsoft YaHei",system-ui,sans-serif; }
  h1 { margin:0 0 6px; font-size:22px; font-weight:600; }
  .sub { color:#8a8177; font-size:13px; margin-bottom:28px; }
  .grid { display:grid; gap:20px; grid-template-columns:repeat(auto-fill,minmax(240px,1fr)); }
  figure { margin:0; background:#fff; border:1px solid #e8e2da; border-radius:14px; overflow:hidden;
           box-shadow:0 1px 2px rgba(0,0,0,.03); }
  figure img { display:block; width:100%; height:auto; cursor:zoom-in; background:#f2eee8; }
  figcaption { padding:12px 14px 14px; font-size:12.5px; color:#6f665c; }
  figcaption b { color:#2b2724; font-weight:600; }
  figcaption p { margin:6px 0 0; color:#4a443d; }
  .tag { display:inline-block; margin:6px 6px 0 0; padding:1px 8px; border-radius:99px;
         background:#f0ebe4; color:#6f665c; font-size:11.5px; }
  .empty { padding:64px 0; text-align:center; color:#9a9086; }
  dialog { border:none; padding:0; background:transparent; max-width:92vw; max-height:92vh; }
  dialog img { max-width:92vw; max-height:92vh; border-radius:10px; }
</style></head>
<body>
<h1>小吉的相册</h1>
<div class="sub">${rows.length ? `共 ${rows.length} 张 · 生成于 ${new Date().toLocaleString('zh-CN')}` : '还没有照片'}</div>
${rows.length ? `<div class="grid">\n${cards}\n</div>` : '<div class="empty">相册还是空的。她收进来的图会出现在这里。</div>'}
<dialog id="viewer"><img alt=""></dialog>
<script>
  const dlg = document.getElementById('viewer'), big = dlg.querySelector('img');
  document.querySelectorAll('figure img').forEach(img => img.addEventListener('click', () => {
    big.src = img.src; dlg.showModal();
  }));
  dlg.addEventListener('click', () => dlg.close());
</script>
</body></html>`;

    const file = join(OUT_DIR, 'album.html');
    writeFileSync(file, html, 'utf8');
    console.log(`\n图册 → ${file}`);
}

db.close();

function esc(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}