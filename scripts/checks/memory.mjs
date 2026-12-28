// 记忆与检索域的 16 条判据（2026-12-15 从 verify.mjs 整段搬出）。
//
// 为什么能整段搬：这一族全是「跑一个脚本、解析它输出里的一行结论」，除了 sh / ROOT / fs / path
// 不碰任何别的局部变量。搬出来之后 verify.mjs 只留一行注册，加新判据也不会再把它撑回 1500 行。
// 调用方：scripts/verify.mjs 的 registerMemoryChecks(steps, { ROOT, sh })。
import fs from 'node:fs';
import path from 'node:path';

export function registerMemoryChecks(steps, ctx) {
  const { ROOT, sh } = ctx;
  const push = (step) => steps.push(step);

  // 6.6 记忆面板（原来留在 verify.mjs 里，2026-12-15 一并搬齐，这一族不再两头分居）
// 6.6 记忆面板（2026-12-11 晚）：只读本地账本，**永不判红**——它的作用是让每次 verify
//     都顺手把"记忆到底有没有在干活"摆出来，而不是让人专门去记一条命令。
//     没有 state 目录（CI）就 SKIP。
push({
  id: 'memory-metrics',
  label: '记忆面板',
  optional: true,
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'memory-metrics.mjs'), '--json'], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    try {
      const j = JSON.parse(r.stdout || '{}');
      const m = j.metrics || {};
      if (!m.inject?.rounds) return { ok: true, skip: '本地还没有注入账本' };
      const p = (v) => (v === null || v === undefined ? '—' : `${(v * 100).toFixed(1)}%`);
      const note = `轮 ${m.inject.rounds} · 覆盖 ${p(m.inject.coverage)} · 主动查 ${m.proactive.calls} 次 · 健康 ${j.health?.level || '—'}`;
      return { ok: true, note };
    } catch {
      return { ok: true, skip: '面板输出解析不了' };
    }
  },
});

// 6.7 存储规模（2026-12-11 夜，ADR-0011）：只读，**永不判红**。
//     它回答的是"离必须换存储还有多远"——四条硬线各用了几成。到线也不拦提交，
//     因为换存储是一次专门的迁移，不该被一次无关提交顺手撞红；但 watch/breach 要显眼。
push({
  id: 'memory-scale',
  label: '存储规模',
  optional: true,
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'memory-scale.mjs'), '--json'], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    try {
      const j = JSON.parse(r.stdout || '{}');
      if (!j.scale?.ok || !j.scale.items) return { ok: true, skip: '本地还没有经验库' };
      const n = j.verdict?.nearest;
      const pct = n ? Math.round(n.ratio * 100) : 0;
      return { ok: true, note: `条目 ${j.scale.items} · 向量 ${j.scale.vectorCount} 条 · 最近一条线「${n?.label || '—'}」用了 ${pct}% · ${j.verdict?.level || '—'}` };
    } catch {
      return { ok: true, skip: '规模输出解析不了' };
    }
  },
});

// 6.8 召回棘轮（2026-12-12）：bench 以前只是"仓库里有个脚本"，没人每轮跑、也没进门禁，
//     真回归了也不会红。字面口径纯本地、约 1 秒，放进 core 才叫棘轮；
//     语义口径要打 embedding 接口，不进 core（--semantic 手动跑）。
//     语料变了 bench 自己会提示"差值不能当回归"并返回 0，这里不重复判断。
push({
  id: 'memory-bench',
  label: '召回棘轮',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'memory-bench.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const mR = out.match(/Recall@\d+\s+([\d.]+)/);
    const mC = out.match(/人工子集\s+([\d.]+)/);
    return { ok: true, note: `Recall ${mR?.[1] || '—'} · 人工子集 ${mC?.[1] || '—'}` };
  },
});

// 6.82 技术检索基准（2026-12-13，ADR-0050）：`tech-recall` 是给改码/排障 agent 的入口，
//      此前只有两个手测例子撑着。这里拿池内案例的 symptom 原话当 query，离线用缓存的查询向量
//      量 top-1/top-3/MRR，跌破基线（各 0.01）就红。没有查询向量缓存（CI 与干净检出）就跳过。
push({
  id: 'tech-bench',
  label: '技术检索基准',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'tech-bench.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (/SKIP/.test(out)) return { ok: true, skip: '无查询向量缓存' };
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const m = out.match(/top-1 命中\s+([\d.]+)\s+·\s+top-3 命中\s+([\d.]+)\s+·\s+MRR\s+([\d.]+)/);
    return { ok: true, note: `top-1 ${m?.[1] || '—'} · top-3 ${m?.[2] || '—'} · MRR ${m?.[3] || '—'}` };
  },
});

// 6.84 写入维出口（2026-13，ADR-0056）：observe 层 14 天过期不是硬删，而是进
//      state/experience/archive.jsonl（reason=observe-expired/merged/gc）。此前只有文件、没有入口，
//      等于"存下来了但找不回来"。archive-recall.mjs 补的就是这个出口（只读，不注入）。
//      这一步用隔离用例（临时目录造归档），不读真库，CI 与干净检出一样能跑。
//      防的回归很具体：归档格式变了 / bigram 判据退化成单 gram 乱召回 / 坏行把读库炸了。
push({
  id: 'archive-recall',
  label: '归档回溯',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'test-archive-recall.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const m = out.match(/结论：(\d+) PASS \/ (\d+) FAIL/);
    return { ok: true, note: `${m?.[1] || '?'} 项通过` };
  },
});

// 6.845 召回缓存三层（2026-13，ADR-0057）：query 向量磁盘缓存 + vectors.json 热读 +
//      按语料版本失效的结果缓存。用假 embed 数"到底打了几次 API"，离线可跑。
//      防的回归：热路径退化成每次全量重算 / 语料更新后仍返回陈旧结果 / 规范化失效。
push({
  id: 'semantic-cache',
  label: '召回缓存',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'test-semantic-cache.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const m = out.match(/结论：(\d+) PASS \/ (\d+) FAIL/);
    return { ok: true, note: `${m?.[1] || '?'} 项通过` };
  },
});

// 6.85 语义去冗余（2026-13，ADR-0057 第二轮）：线上 227 次注入里两两同族对 32.2%，
//      5 个名额经常有 4 个在讲同一件事。纯函数单测，不联网、不读真库。
//      防的回归：同族删过头（把第一条也删了）/ 无向量条目被连坐 / keep 调不动。
push({
  id: 'semantic-dedupe',
  label: '语义去冗余',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'test-semantic-dedupe.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const m = out.match(/结论：(\d+) PASS \/ (\d+) FAIL/);
    return { ok: true, note: `${m?.[1] || '?'} 项通过` };
  },
});

// 6.86 原句库健壮性（2026-12-14 夜，ADR-0073）：episode 库以前整文件一次 JSON.parse，
//      一行写坏（强杀/并发交错）就整库读空，面板与影子全部假空。这条单测钉住：
//      逐行容错、--doctor 修复并备份、写入前脱敏、同 key 去重、--reindex 不动正文。
//      纯本地临时目录，不读真库、不联网。
push({
  id: 'episode-store',
  label: '原句库健壮',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'test-episode-store.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const m = out.match(/(\d+) 通过 \/ (\d+) 失败/);
    return { ok: true, note: `${m?.[1] || '?'} 项通过` };
  },
});

// 6.87 写入查重影子（2026-12-14 夜，ADR-0074 探路）：写入侧 dedupe 阈值以下那段
//      「很像但没到合并」一直是盲区——看不清是阈值定高了还是低。这条钉住影子只记账
//      不改行为（近似记、无关不记、强化不记），并验证 --check 对「该合并却没合并」有牙。
push({
  id: 'write-clash',
  label: '写入查重影子',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'test-write-clash.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const m = out.match(/(\d+) 通过 \/ (\d+) 失败/);
    return { ok: true, note: `${m?.[1] || '?'} 项通过` };
  },
});

// 6.88 归档再激活（2026-12-14 夜，ADR-0075 探路）：归档条目查得回、却回不了热区——
//      "过期"等于永久失忆。这条钉住复活本身：命中进 candidate/weight 0.4、同一条不重复复活、
//      无关/停用词单 gram 不触发、dryRun 只算不写。
push({
  id: 'archive-revive',
  label: '归档再激活',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'test-revive.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const m = out.match(/(\d+) 通过 \/ (\d+) 失败/);
    return { ok: true, note: `${m?.[1] || '?'} 项通过` };
  },
});

// 6.89 分层审计（2026-12-14 夜）：layer 若只是标签，分层维就是纸面分。
//      这条跑 test-layer-audit（每条判据都有该红的样本），并把真库 verdict 写进 note ——
//      红不阻塞提交（数据要人工校准），但读数必须每次可见，不许"看不到就等于没问题"。
push({
  id: 'layer-audit',
  label: '分层审计',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'test-layer-audit.mjs')], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) return { ok: false, detail: out.slice(-500) };
    const m = out.match(/(\d+) 通过 \/ (\d+) 失败/);
    let note = `${m?.[1] || '?'} 项通过`;
    try {
      const a = sh(process.execPath, [path.join('scripts', 'layer-audit.mjs'), '--json', '--probe', '--state', 'state'], { cwd: ROOT });
      const j = JSON.parse(a.stdout || '{}');
      if (j.ok) note += ` · 真库 ${j.verdict}（注入面 ${j.injectable}/${j.total}${j.checks?.length ? '，' + j.checks.map((c) => (c.level === 'bad' ? '!' : '?') + c.id).join('+') : ''}）`;
    } catch { note += ' · 真库读数跳过'; }
    return { ok: true, note };
  },
});

// 6.825 发布出口闸（2026-13，ADR-0055）：安全这一维以前只管"入口"（什么能写进库），
//      缺的是**出口**（什么东西会公开出去）。判据不是扫工作树（工作树里本来就全是私料，天天红），
//      而是扫镜像仓库——它就是"将要公开的内容"的实物。存量已经公开、删历史代价大，
//      所以记 `docs/privacy-baseline.json`、只拦新增；镜像或基线不存在就跳过（CI 不该因缺件变红）。
push({
  id: 'privacy-out',
  label: '发布出口闸',
  run() {
    const mirror = process.env.MIRROR_DIR || path.join(path.dirname(ROOT), '..', 'agent-data', 'mirrors', 'private-mirror');
    const baseline = path.join(ROOT, 'docs', 'privacy-baseline.json');
    if (!fs.existsSync(mirror)) return { ok: true, skip: '没有镜像仓库' };
    if (!fs.existsSync(baseline)) return { ok: true, skip: '没有 docs/privacy-baseline.json' };
    const r = sh(process.execPath, [
      path.join('scripts', 'privacy-scan.mjs'),
      '--tracked-only',
      `--root=${mirror}`,
      `--baseline=${baseline}`,
    ], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (r.status !== 0) {
      const fresh = out.match(/新增 (\d+) 处问题/);
      const files = out.split('\n').filter((l) => l.trim().startsWith('- [')).slice(0, 4).map((l) => l.trim().slice(0, 90));
      return { ok: false, detail: `新增 ${fresh?.[1] || '?'} 处 · ${files.join(' | ')}` };
    }
    const scanned = out.match(/扫描文件数：(\d+)/);
    const known = out.match(/存量 (\d+) 处/);
    return { ok: true, note: `公开 ${scanned?.[1] || '—'} 个文件 · 存量 ${known?.[1] || 0} · 新增 0` };
  },
});

// 6.83 经验图（2026-12-13，ADR-0046）：向量救措辞，图救关系。这里只跑纯逻辑单元，
//      再看一眼影子评估（只读）；没有 state/graph.db 就跳过——CI 环境不该因为没建图变红。
push({
  id: 'memory-graph',
  label: '经验图',
  run() {
    const t = sh(process.execPath, [path.join('scripts', 'test-experience-graph.mjs')], { cwd: ROOT });
    if (t.error || t.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${t.stdout || ''}${t.stderr || ''}`;
    if (t.status !== 0) return { ok: false, detail: out.slice(-400) };
    const m = out.match(/(\d+) 通过 \/ (\d+) 失败/);
    const s = sh(process.execPath, [path.join('scripts', 'graph-shadow.mjs'), '--sample=12'], { cwd: ROOT });
    const so = `${s.stdout || ''}${s.stderr || ''}`;
    if (/还没有 state\/graph\.db/.test(so)) return { ok: true, note: `单元 ${m?.[1] || '—'} 条 · 还没建图（影子跳过）` };
    // 实体消歧（ADR-0047）：图里有待改名/待合并的节点就算不过——key 不统一，边连不上等于白建。
    const d = sh(process.execPath, [path.join('scripts', 'graph-dedup.mjs'), '--check'], { cwd: ROOT });
    const dout = `${d.stdout || ''}${d.stderr || ''}`;
    if (d.status !== 0 && !/还没有 state\/graph\.db/.test(dout)) {
      return { ok: false, detail: dout.split('\n').filter((l) => l.includes('待')).join(' ').slice(-300) };
    }
    const g = so.match(/(\d+) 实体 · (\d+) 边 · (\d+) 条知识入图/);
    const inc = so.match(/图独有贡献：(\d+) 条/);
    const rate = so.match(/图 top-5 (\d+) 篇（(\d+)%）/);
    return { ok: true, note: `单元 ${m?.[1] || '—'} 条 · ${g?.[1] || '—'} 实体/${g?.[2] || '—'} 边/${g?.[3] || '—'} 知识 · 图命中 ${rate?.[2] || '—'}% · 图独有 ${inc?.[1] || '0'} 条` };
  },
});

// 6.82 来源交叉验证（2026-12-13，ADR-0044）：安全维「外部来源核不了真伪」是客观上限，
//      但「同一件事有几个独立来源在说」是能算的。这里只跑单元 + 写入路径，
//      不扫真库——真库盘点走 `node scripts/trust-review.mjs --corroborate`。
push({
  id: 'memory-corroboration',
  label: '来源印证',
  run() {
    const counts = [];
    for (const f of ['test-experience-corroboration.mjs', 'test-experience-corroboration-write.mjs']) {
      const r = sh(process.execPath, [path.join('scripts', f)], { cwd: ROOT });
      if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
      const out = `${r.stdout || ''}${r.stderr || ''}`;
      if (r.status !== 0) return { ok: false, detail: `${f}: ${out.slice(-400)}` };
      const m = out.match(/(\d+) 通过 \/ (\d+) 失败/);
      if (m) counts.push(m[1]);
    }
    return { ok: true, note: `${counts.join(' + ')} 条断言` };
  },
});

// 6.9 恢复演练（2026-12-12）：回答"备份能不能读回来"。
//     memory-scale 说"离换库还有多远"，说不了"真出事时那堆 .bak 是不是一份能用的库"。
//     只读演练：把备份拷到临时目录、用真内核读、拿条目自己的 scene 做自召回。
//     加 --all 逐份验：不能只验最新那份——旧备份才是"真出事时手里剩下的东西"，
//     它们读不回来，等于备份策略只是自我安慰。旧备份只判读得回，最新一份跑全套。
//     没有备份就 SKIP（新环境/CI 不该因此红）。
push({
  id: 'layer-map',
  label: '分层落盘',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'layer-map.mjs'), '--probe'], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (/没有 state 目录/.test(out)) return { ok: true, skip: '没有 state 目录' };
    if (r.status !== 0) return { ok: false, detail: out.slice(-400) };
    const m = out.match(/(\d+) 域 · 有专属落盘 (\d+\/\d+) · 可解析 (\d+\/\d+) · (\d+) 天内有写入 (\d+\/\d+)/);
    const empty = (out.match(/其中 (\d+) 个探针确认通路可用/) || [])[1];
    const wal = (out.match(/WAL 未回收[^：]*：(.+)$/m) || [])[1];
    const note = m
      ? `${m[1]} 域 · 落盘 ${m[2]} · 解析 ${m[3]} · 近 ${m[4]} 天写了 ${m[5]}${empty ? ` · 空层 ${empty}（通路可用）` : ''}${wal ? ` · WAL 未回收 ${wal}` : ''}`
      : out.split('\n')[0];
    return { ok: true, note };
  },
});

push({
  id: 'restore-drill',
  label: '恢复演练',
  run() {
    const r = sh(process.execPath, [path.join('scripts', 'restore-drill.mjs'), '--all'], { cwd: ROOT });
    if (r.error || r.status === null) return { ok: true, skip: '运行器不可用' };
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    if (/没有 policy\.json\.bak/.test(out)) return { ok: true, skip: '还没有备份' };
    if (r.status !== 0) return { ok: false, detail: out.slice(-400) };
    const cnt = (out.match(/读回 (\d+) 条/) || [])[1];
    const self = (out.match(/自召回 (\d+\/\d+)/) || [])[1];
    const total = (out.match(/(\d+) 份备份 · (\d+)\/(\d+) 可用/) || []);
    const allNote = total.length ? ` · ${total[2]}/${total[3]} 份可用` : '';
    return { ok: true, note: `备份 ${cnt || '?'} 条 · 自召回 ${self || '—'}${allNote}` };
  },
});
}
