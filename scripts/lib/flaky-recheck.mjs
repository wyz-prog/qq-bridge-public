// 批红时的「单跑复验」：把每个红文件单独再跑一遍，分清「真红」与「批内偶发」。
// 背景：node:test 批量跑时，失败常常挂在文件级（uncaughtException / 通道半包），
// 单跑却全绿——12-19 的 test-butler-watchlist 就是这样，光看批输出只能猜。
// 硬约束：这里只产出诊断信息，**不改变门禁判定**（批红就是红，复验绿也不许放过）。
export function parseFailedFiles(raw) {
  const seen = new Set();
  const out = [];
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(/^not ok \d+ - (\S+\.mjs)\s*$/);
    if (!m) continue;
    const f = m[1].replace(/\\+/g, '/');
    if (seen.has(f)) continue;
    seen.add(f);
    out.push(f);
  }
  return out;
}

// runOne(file) 应返回 { ok, note } 或布尔；抛错按红处理
export function recheckFailed(files, runOne, now = Date.now) {
  const rows = [];
  for (const f of files) {
    const t0 = now();
    let ok = false;
    let note = '';
    try {
      const r = runOne(f);
      ok = typeof r === 'boolean' ? r : !!(r && r.ok);
      note = (r && r.note) || '';
    } catch (e) {
      ok = false;
      note = String((e && e.message) || e).slice(0, 120);
    }
    rows.push({ file: f, ok, ms: now() - t0, note });
  }
  return rows;
}

export function formatRecheck(rows) {
  if (!rows.length) return '';
  const bad = rows.filter((r) => !r.ok);
  const head = `单跑复验 ${rows.length} 个红文件：绿 ${rows.length - bad.length} / 红 ${bad.length}`
    + (bad.length ? '' : '（都是批内偶发，但判定仍然是红，别拿这个当借口）');
  const detail = rows.map((r) => `  ${r.ok ? '绿' : '红'}  ${r.file}  ${r.ms}ms${r.note ? '  ' + r.note : ''}`).join('\n');
  return `${head}\n${detail}`;
}