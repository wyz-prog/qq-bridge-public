/**
 * 从 verify.mjs 切出的步骤块（L432-L758，13 块）。
 * 由 scripts/factory-steps.mjs 生成：块原文逐字搬运（仅整体缩进 2 格），依赖全部经由 env 传入，
 * 本模块不 import 任何东西，保证只有一份来源。
 */
export function registerRuntimeChecks(steps, env) {
  const { NODE, ROOT, fs, path, sh } = env;

  steps.push({
    id: 'lease',
    label: '文件租约',
    optional: true,
    run() {
      const p = process.env.COORD_LEASES || '/home/user/.workbuddy/coord/leases.json';
      if (!fs.existsSync(p)) return { ok: true, skip: '没装跨工作区协调器（无 leases.json）' };
      let d;
      try { d = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return { ok: true, skip: 'leases.json 读不动，跳过' }; }
      const list = Array.isArray(d?.leases) ? d.leases : [];
      const hit = list.filter((l) => (l.files || []).some((f) => String(f).toLowerCase().includes('qq-bridge')));
      const notes = [];
      if (!hit.length) {
        notes.push('台账无会话占本仓库文件');
      } else {
        const who = hit.map((l) => {
          const files = (l.files || []).filter((f) => String(f).toLowerCase().includes('qq-bridge')).map((f) => path.relative(ROOT, f) || f).join(', ');
          const at = l.heartbeatAt || l.acquiredAt;
          let age = '';
          if (at) { const m = Math.round((Date.now() - Date.parse(at)) / 60000); if (Number.isFinite(m)) age = `，${m} 分钟前续租`; }
          return `${l.ws || '未署名'}${l.desc ? `(${l.desc})` : ''} → ${files}${age}`;
        }).join('；');
        // 判定是否含任务级租约（task-lease 的 desc 带 [任务租约] 标记）
        const hasTaskLease = hit.some((l) => String(l.desc || '').includes('[任务租约]'));
        notes.push(`⚠ 有会话占着本仓库文件：${who}`);
        if (hasTaskLease) notes.push('含跨工具「任务级租约」——在其 release 前请勿改动这些文件');
        notes.push('动共享文件前先 node ~/.workbuddy/coord/coord.js status 确认');
      }
      // (c) 任务级租约心跳文件：即便台账临时空窗，心跳文件也在，说明有人正持有
      // (d) 2026-12-12 新增唯一判红路径：心跳新鲜（5 分钟内启动）却查无台账租约 =
      //     租约已经掉了、心跳还在续，持有方以为占着其实没占——这比覆盖更危险，
      //     因为它让双方都以为互斥生效了。心跳陈旧（>5 分钟）只提醒：那是别人崩了，
      //     不能变成所有人的红灯（协作问题不做成阻塞源，沿用本步原有原则）。
      let inconsistent = '';
      try {
        const dir = path.join(ROOT, 'state');
        const hbs = fs.readdirSync(dir).filter((f) => /^task-lease-hb-.*\.json$/.test(f));
        if (hbs.length && !hit.length) {
          const parsed = hbs.map((f) => {
            try { return { f, j: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) }; }
            catch { return { f, j: null }; }
          });
          const owners = parsed.map(({ f, j }) =>
            `${f.replace(/^task-lease-hb-|\.json$/g, '')}: ${((j && j.files) || []).map((x) => path.relative(ROOT, x) || x).join(', ')}`);
          const fresh = parsed.filter(({ j }) => {
            const t = j && j.started ? Date.parse(j.started) : NaN;
            return Number.isFinite(t) && Date.now() - t < 5 * 60_000;
          });
          if (fresh.length) {
            inconsistent = `心跳在（${fresh.length} 个，5 分钟内启动）但台账查无租约：${owners.join('；')}`;
            notes.push(`✗ ${inconsistent} —— 持有方需重新 guard，或清掉 state/task-lease-hb-*.json`);
          } else {
            notes.push(`⚠ 任务级租约心跳仍在（台账空窗，均已超 5 分钟）：${owners.join('；')} —— 等对方 release 再动；僵尸心跳可手工清`);
          }
        }
      } catch { /* state 目录读不动就算了 */ }
      // (e) 最近一条任务租约事件（task-lease 埋点产出）：让"谁在什么时候占了什么"可倒查
      try {
        const ev = process.env.COORD_EVENTS || '/home/user/.workbuddy/coord/events.log';
        if (fs.existsSync(ev)) {
          const last = fs.readFileSync(ev, 'utf8').split('\n').filter((l) => l.includes('[任务租约]')).slice(-1)[0];
          if (last) notes.push(`最近租约事件：${last.trim().slice(0, 180)}`);
        }
      } catch { /* 事件流读不动不影响握手机制 */ }
      if (inconsistent) return { ok: false, note: notes.join(' ｜ ').slice(0, 600) };
      return { ok: true, note: notes.join(' ｜ ') };
    },
  });

  // 2.6 会话体积：单个会话文件涨到 80MB 就该搬家，150MB 下次启动有被整段物化的风险
  //     （2026-12-10 一条 315MB 家会话直接把 host 撑到 OOM）。判据本体在
  //     dsh-session-size-guard.mjs；这一步只负责"每天都被看见"——挂在每轮必走的校验上，
  //     不靠人记得去跑（12-11 造出守卫后一直没人跑，等于没造）。
  //     warn 不判红：别的会话正在长大不是本次改动的错；critical 才红，那是真会停机的线。
  steps.push({
    id: 'session-size',
    label: '会话体积',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/dsh-session-size-guard.mjs', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { /* 读不动就当没读数 */ }
      if (!j || !j.level) return { ok: true, skip: '体积守卫没给出读数' };
      const biggest = j.over && j.over.length
        ? `最大超线 ${j.over[0].mb}MB ${String(j.over[0].id).slice(0, 12)}${j.over[0].isHome ? '（家）' : ''}`
        : `无超线会话／家会话 ${j.home ? j.home.mb + 'MB' : '-'}`;
      const head = `${biggest} ／ ${j.totalSessions} 条合计 ${j.totalMb}MB ／ 线 ${j.warnMb}/${j.critMb}MB`;
      if (j.level === 'critical') return { ok: false, note: `✗ ${head} —— ${j.verdict}` };
      return { ok: true, note: `${j.level === 'warn' ? '⚠ ' : ''}${head} —— ${j.verdict}` };
    },
  });

  // 2.7 交接单 + 索引：长任务收尾必须留下机器能校验的 handoff/<taskId>.json，
  //     否则下一个会话只能去啃年鉴（见 docs/交接单规范-20261212.md）。
  //     单据本身只报不判红：豆包侧没有 hook、可能漏写，硬闸会变成"别人的习惯卡住我的校验"。
  //     索引（N20，2026-12-12）：HANDOFF.md 只能是 ≤8KB 的索引，且引用的单必须真实存在。
  //     这是仓库内文件、可确定性判定，所以与单据体检不同——它判红。
  steps.push({
    id: 'handoff',
    label: '交接单',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/handoff-check.mjs', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: '交接单体检没给出读数' }; }
      if (!j || typeof j.count !== 'number') return { ok: true, skip: '交接单体检没给出读数' };
      const bad = (j.problems || []).length;
      const head = `最近 ${j.days} 天 ${j.count} 张单${bad ? `，${bad} 处问题` : '，全部合规'}`;
      const detail = bad ? ` ⏎ ${j.problems.map((p) => p.file + '：' + p.why).join(' ⏎ ')}` : '';
      const md = process.env.HANDOFF_MD || path.join(ROOT, 'HANDOFF.md');
      let mdOk = true;
      let mdNote = '';
      if (!fs.existsSync(md)) {
        mdOk = false;
        mdNote = '缺 HANDOFF.md 索引';
      } else {
        const size = fs.statSync(md).size;
        const kb = Math.round(size / 1024);
        mdNote = `索引 ${kb}KB（上限 8KB）`;
        if (size > 8 * 1024) {
          mdOk = false;
          mdNote = `索引 ${kb}KB 超 8KB —— 正文进 handoff/<taskId>.json 或 docs/ 归档，HANDOFF.md 只留索引`;
        } else {
          const text = fs.readFileSync(md, 'utf8');
          const refs = [...new Set([...text.matchAll(/handoff\/([A-Za-z0-9._-]+)\.json/g)].map((m) => m[1]))];
          const missing = refs.filter((id) => !fs.existsSync(path.join(ROOT, 'handoff', `${id}.json`)));
          if (missing.length) {
            mdOk = false;
            mdNote = `索引指向不存在的交接单：${missing.join('、')}`;
          } else if (refs.length) {
            mdNote += `，引用 ${refs.length} 张单都在`;
          }
        }
      }
      return { ok: mdOk, note: `${mdOk ? '' : '✗ '}${head} ／ ${mdNote}${detail}`.slice(0, 500) };
    },
  });

  // 2.75 镜像边界：CI 要用的文件，镜像白名单带了吗？
  //      一天内连踩两次同一个形态（HANDOFF.md、data/judge）：本机全绿、CI 红，靠人肉发现。
  //      这条纯静态判定（读 mirror-push.mjs 的 INCLUDE + mirror-required.json），不联网、不碰 git，所以判红。
  steps.push({
    id: 'mirror-edge',
    label: '镜像边界',
    run() {
      const r = sh(NODE, ['scripts/mirror-include-check.mjs', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { j = null; }
      if (!j) return { ok: false, note: `镜像边界体检没给出读数：${(r.stderr || r.stdout || '').slice(-300)}` };
      if (j.reason) return { ok: false, note: `判据自身失效：${j.reason}` };
      const n = (j.rows || []).length;
      if (!j.ok) {
        const names = (j.missing || []).map((m) => m.path).join('、');
        return { ok: false, note: `${(j.missing || []).length}/${n} 条 CI 必需文件不在镜像里：${names}（本机看不出来，CI 会红）`.slice(0, 500) };
      }
      return { ok: true, note: `白名单 ${(j.include || []).length} 条 · CI 必需 ${n} 条全在边界内` };
    },
  });

  // 2.8 trace 覆盖：派活有 id、事件能对上，才谈得上"谁在什么时候把什么交给了谁"
  //     （OTel GenAI 把 agent 调用当一等 span；Azure 要求所有 handoff 都插桩。
  //      这里不引 OTel，只手写 id 把事件串起来，成本低且足以倒查。）
  //     只报不判红：id 靠约定传递，硬闸会在别人没带 id 时误红。
  steps.push({
    id: 'trace',
    label: 'trace 覆盖',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/trace.mjs', 'coverage', '--days', '7', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: 'trace 覆盖率没给出读数' }; }
      if (!j || typeof j.tasks !== 'number') return { ok: true, skip: 'trace 覆盖率没给出读数' };
      const head = `最近 ${j.days} 天 ${j.tasks} 张单：带 id ${j.withTrace}，事件能对上 ${j.matched}`;
      const missing = (j.cards || []).filter((c) => !c.ok).map((c) => c.taskId);
      return { ok: true, note: `${missing.length ? '⚠ ' : ''}${head}${missing.length ? `（待补：${missing.join('、')}）` : ''}` };
    },
  });

  // 2.8.1 OTel span（N21）：事件流里工具动作必须是标准 span，否则"可观测"只剩文本。
  //     判据在 otel-lint：必填属性 / 命名枚举 / 父子闭合，任一违规退出 1。
  //     没有 span 时 SKIP 而不是判红：老机器上事件流还没产出过，不能因此卡住所有人的校验。
  steps.push({
    id: 'otel',
    label: 'OTel span',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/otel-lint.mjs', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: 'otel-lint 没给出读数' }; }
      if (!j || typeof j.spans !== 'number') return { ok: true, skip: 'otel-lint 没给出读数' };
      if (!j.spans) return { ok: true, skip: '事件流里还没有 span（guard/release/trace handoff 会产出）' };
      const bad = j.violations || [];
      return {
        ok: r.status === 0,
        note: `${j.spans} 个 span / ${j.traces} 条 trace / ${bad.length} 处违规${bad.length ? ` ⏎ ${bad.slice(0, 3).join(' ⏎ ')}` : ''}`.slice(0, 400),
      };
    },
  });

  // 2.8.2 任务归因（N22）：按任务报表的合计必须等于账本 summary 的合计（守恒）。
  //     两边是独立计算路径，少算/漏算一条就会被抓住。
  //     账本不存在（CI 干净检出）时 SKIP：没数据不是红。
  steps.push({
    id: 'attribution',
    label: '任务归因',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/token-by-task.mjs', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: '按任务报表没给出读数' }; }
      if (!j || typeof j.total !== 'number') return { ok: true, skip: '按任务报表没给出读数' };
      if (j.missing) return { ok: true, skip: '本地还没有 token 账本' };
      const tasks = (j.tasks || []).length;
      return {
        ok: r.status === 0 && j.conserved === true,
        note: `${tasks} 个任务 + unattributed（${j.unattributed.sessions} 会话）／合计 ¥${Number(j.total).toFixed(2)}／守恒 ${j.conserved ? '✓' : '✗'}`,
      };
    },
  });

  // 2.8.3 LLM-as-judge（N23）：20 条金标 + 正反双序 + 翻转率 + 自评拦截。
  //     CI 用离线判官桩保证确定性；配了 JUDGE_URL 时跑真判官（同一套判据）。
  //     判据：一致率 ≥80% 且翻转率 ≤10%，否则 FAIL。
  steps.push({
    id: 'judge',
    label: 'LLM-as-judge',
    optional: true,
    run() {
      const args = process.env.JUDGE_URL
        ? ['scripts/judge-reply.mjs', '--judge-url', process.env.JUDGE_URL, '--judge-model', process.env.JUDGE_MODEL || 'judge', '--json']
        : ['scripts/judge-reply.mjs', '--judge-cmd', 'node scripts/fixtures/judge-stub.mjs --mode correct', '--json'];
      const r = sh(NODE, args);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: 'judge 没给出读数' }; }
      if (!j || typeof j.agreement !== 'number') return { ok: true, skip: 'judge 没给出读数' };
      const mode = process.env.JUDGE_URL ? `真判官 ${j.judgeModel || ''}` : '离线桩';
      return {
        ok: r.status === 0 && j.pass === true,
        note: `${j.cases} 例／一致率 ${(j.agreement * 100).toFixed(0)}%（≥${(j.minAgreement * 100).toFixed(0)}%）／翻转 ${(j.flipRate * 100).toFixed(0)}%（≤${(j.maxFlip * 100).toFixed(0)}%）／${mode}`,
      };
    },
  });

  // 2.9 角色边界：清单要有内容（空清单等于装样子），实际强制在 guard 里——只有设了 ROLE 才拦。
  //     不设 ROLE 就只当参考，并在读数里明说"仅参考"，避免把"有清单"误读成"已覆盖"。
  //     2026-12-12 起同时念工具白名单（N19）：只报路径不报工具，会让人以为"可写范围=全部能力"。
  steps.push({
    id: 'role',
    label: '角色边界',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/role-check.mjs', '--matrix', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: '角色清单没给出读数' }; }
      if (!j || !Array.isArray(j.roles)) return { ok: true, skip: '角色清单没给出读数' };
      const head = `${j.roles.length} 个角色：` + j.roles.map((x) => `${x.name} ${x.can} 路径/${x.tools ?? 0} 工具`).join(' / ');
      const enforce = process.env.ROLE ? `强制中（ROLE=${process.env.ROLE}）` : '未设 ROLE，仅参考';
      const issues = j.issues || [];
      return { ok: true, note: `${issues.length ? `⚠ ${issues.length} 处：${issues[0]}；` : ''}${head} ／ ${enforce}`.slice(0, 300) };
    },
  });

  // 2.9.1 文件分工（N17）：事前分工优先于事后抢锁。
  //     只查"有没有交集"——两任务认领同一文件就是分工本身错了，这不需要等运行时撞上。
  steps.push({
    id: 'ownership',
    label: '文件分工',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/ownership.mjs', 'audit', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: '分工表没给出读数' }; }
      if (!j || typeof j.tasks !== 'number') return { ok: true, skip: '分工表没给出读数' };
      if ((j.dups || []).length) return { ok: false, note: `⚠ 交集 ${j.dups.length} 处：${j.dups.join('；')}`.slice(0, 300) };
      return { ok: true, note: `${j.tasks} 个任务认领 ${j.files} 个文件，无交集` };
    },
  });

  // 2.10 宿主看门狗：崩溃留下的协同残渣（孤儿心跳）自动回收。
  //     这里用 --dry-run 只报不删——校验过程不该改机器状态；真回收交给收工后手动/定时跑。
  //     自动拉起宿主进程明确不做：误判"真在跑"的代价是出现两个家会话，比不拉更糟。
  steps.push({
    id: 'watchdog',
    label: '看门狗',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/host-watchdog.mjs', '--dry-run', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: '看门狗没给出读数' }; }
      if (!j || typeof j.heartbeats !== 'number') return { ok: true, skip: '看门狗没给出读数' };
      const head = `台账 ${j.leases} 条租约 / 心跳 ${j.heartbeats} 个 / 孤儿 ${j.orphans} 个`;
      return { ok: true, note: `${j.orphans ? '⚠ ' : ''}${head}（${j.orphans ? '下次真跑会回收' : '协同状态干净'}）`.slice(0, 300) };
    },
  });

  // 2.11 派活闸（N11）：只用今日实测均值估一次 fan-out 的代价，超线就该拦。
  //     这里按 1 个任务问一次，只读数不拦——拦的动作在真派活前手动调（--tasks N）。
  steps.push({
    id: 'fanout',
    label: '派活闸',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/fanout-gate.mjs', '--tasks', '1', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: '派活闸没给出读数' }; }
      if (!j || !j.today) return { ok: true, skip: '派活闸没给出读数' };
      const head = `今日 ${Number(j.today.tokens).toLocaleString()} token / 预算 ${Number(j.budget).toLocaleString()}；派 1 个估 ${Number(j.estimate?.tokens || 0).toLocaleString()}（估算非归因）`;
      return { ok: true, note: `${j.stale ? '⚠ ' : ''}${head}`.slice(0, 300) };
    },
  });

  // 2.12 写侧绕过审计（N12）：豆包不接 hook，机械挡不住它，但绕过会留痕迹。
  //     这里只念不判红——豆包每次改文件都会命中，长期红等于让人习惯红。
  //     要判红的时候单独跑：node scripts/lease-bypass-audit.mjs --hours 2。
  steps.push({
    id: 'bypass',
    label: '绕过审计',
    optional: true,
    run() {
      const r = sh(NODE, ['scripts/lease-bypass-audit.mjs', '--hours', '6', '--json']);
      let j = null;
      try { j = JSON.parse(r.stdout || '{}'); } catch { return { ok: true, skip: '绕过审计没给出读数' }; }
      if (!j || typeof j.changed !== 'number') return { ok: true, skip: '绕过审计没给出读数' };
      const head = `近 ${j.hours}h 改动 ${j.changed} 个：合规 ${j.covered} / 疑似绕过 ${j.bypass}`;
      return { ok: true, note: `${j.bypass ? '⚠ ' : ''}${head}`.slice(0, 300) };
    },
  });
}
