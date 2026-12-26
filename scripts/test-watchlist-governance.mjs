// 监察组合法退出 + 僵死判定的回归（2026-11-20）
// 纪律：只写 os.tmpdir() 的临时台账，自带清理；不碰真实 state/watchlist.json、不联网、不碰桥。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addItem, setVerdict, retireItem, reopen, removeItem, buildWatchlist, staleAudit, collectDueItems, reviewWatchlist, setSpec } from './watchlist.mjs';
import { classifyItem } from './audit-check-inventory.mjs';

const results = [];
const check = (name, ok) => results.push({ name, pass: !!ok });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'watchlist-gov-'));
const file = path.join(tmp, 'watchlist.json');
const now = Date.parse('2026-11-20T12:00:00Z');
const DAY = 86400000;

try {
  const added = addItem({ title: '退出机制测试项', project: '测试', days: 1, criteria: '看理由和复审日', now, file });
  check('登记成功', added.ok && added.item.status === 'observing');
  const id = added.item.id;

  const noReason = await retireItem(id, '', { now, file });
  check('无理由不许退出', noReason.ok === false);

  const retired = await retireItem(id, '判据失效，场景不存在', { now, file, reviewDays: 30 });
  check('带理由退出成功', retired.ok && retired.item.status === 'retired');
  check('退出留理由+复审日', retired.item.nonAction?.reviewAt === now + 30 * DAY);
  check('退出不计入 verdictAt', retired.item.verdictAt === null);
  check('退出写清不-action备注', String(retired.item.note).startsWith('[不-action]'));

  const dup = await retireItem(id, '再退一次', { now, file });
  check('重复退出被拒（不悄悄覆盖理由）', dup.ok === false);

  const snap = buildWatchlist({ now, file });
  check('面板快照含 retired 计数', snap.summary.retired === 1);
  check('退出不抬高 passRate', snap.summary.passRate === null);
  check('退出排最后', snap.items[snap.items.length - 1].status === 'retired');

  const fresh = classifyItem(retired.item, now);
  check('未到复审日不 stale', !fresh.stale);
  const due = classifyItem(retired.item, now + 31 * DAY);
  check('复审日过了重新进候选', due.stale && due.reasons.some((x) => x.includes('复审')));
  check('面板快照带 stale 字段且与判定同源', snap.items[0].stale === false && Array.isArray(snap.items[0].staleReasons));
  check('复审到期后面板同步标僵死', buildWatchlist({ now: now + 31 * DAY, file }).items[0].stale === true);

  const staleSnap = staleAudit({ now: now + 31 * DAY, file });
  check('stale 审计只读出候选', staleSnap.stale.length === 1 && staleSnap.budget >= 1);

  const back = await reopen(id, { now, file });
  check('reopen 回到观察中', back.ok && back.item.status === 'observing');
  check('reopen 清掉旧复审日', !back.item.nonAction);

  const verdict = await setVerdict(id, 'passed', '真实消息抽查通过', { now, file });
  check('退出后仍可正常结案', verdict.ok && verdict.item.status === 'passed');

  const gone = await removeItem(id, { now, file });
  check('删除路径未破坏', gone.ok);
  check('stale 审计遇空台账不崩', staleAudit({ now, file }).stale.length === 0);

  // ── 采集 + 复查（2026-12-08）：验证「数据够没够、还差什么、写回哪」闭环 ──
  const historyFile = path.join(tmp, 'watch-metrics.jsonl');
  const logFile = path.join(tmp, 'bridge.log');
  fs.writeFileSync(logFile, [
    '10:00 已注入关系记忆（incremental）',
    '10:01 感知种子跳过',
    '10:02 感知种子跳过',
    '10:03 感知种子跳过',
    '10:04 单独一行',
  ].join('\n'), 'utf8');

  const a = addItem({
    title: '采集达标项', project: '测试', now, file,
    criteria: '日志出现目标行',
    collect: { source: 'log-present', path: logFile, pattern: '感知种子跳过' },
    target: { card: '本地数字生命' },
  });
  check('collect/target 落盘', a.ok && a.item.collect?.source === 'log-present' && a.item.target?.card === '本地数字生命');
  check('未采集前 review 是 no-data', reviewWatchlist({ now, file, historyFile }).items[0].state === 'no-data');

  const c1 = collectDueItems({ now, file, historyFile });
  check('采集写入 1 条快照', c1.ok && c1.collected === 1 && fs.existsSync(historyFile));
  const snapLine = JSON.parse(fs.readFileSync(historyFile, 'utf8').trim().split(/\r?\n/)[0]);
  check('快照带值/样本/达标', snapLine.value === 3 && snapLine.samples === 3 && snapLine.met === true);

  const revReady = reviewWatchlist({ now, file, historyFile });
  check('达标判 ready', revReady.items[0].state === 'ready');
  check('ready 带落点', revReady.items[0].action.includes('本地数字生命'));

  const b = addItem({
    title: '未达标项', project: '测试', now, file,
    collect: { source: 'log-present', path: logFile, pattern: '不存在的标记' },
  });
  const cItem = addItem({
    title: '已消失项', project: '测试', now, file,
    collect: { source: 'log-absent', path: logFile, pattern: '复读拦截' },
  });
  const fItem = addItem({
    title: '证据不足项', project: '测试', now, file,
    collect: { source: 'log-present', path: logFile, pattern: '单独一行' },
  });
  const dItem = addItem({ title: '没配采集项', project: '测试', now, file, criteria: '看 state/foo.json 里的数字' });
  collectDueItems({ now, file, historyFile });
  const rev = reviewWatchlist({ now, file, historyFile });
  const stateOf = (x) => rev.items.find((i) => i.id === x.item.id)?.state;
  check('没采到判 not-yet', stateOf(b) === 'not-yet');
  check('log-absent 未出现判 ready', stateOf(cItem) === 'ready');
  check('样本不足判 thin', stateOf(fItem) === 'thin');
  check('没配采集判 no-spec', stateOf(dItem) === 'no-spec');
  check('no-spec 给出可疑采集源', (rev.items.find((i) => i.id === dItem.item.id)?.suggestPaths || []).some((p) => p.includes('state/foo.json')));
  check('review 汇总计数自洽', rev.summary.observing === 5 && rev.summary.ready === 2 && rev.summary['no-spec'] === 1);

  const g = addItem({
    title: '按天采集项', project: '测试', now, file,
    collect: { source: 'file-exists', path: logFile, enoughWhen: 'days', days: 2 },
  });
  collectDueItems({ now, file, historyFile });
  const gRev = reviewWatchlist({ now, file, historyFile }).items.find((i) => i.id === g.item.id);
  check('按天未够判 not-yet', gRev.state === 'not-yet');
  collectDueItems({ now: now + 3 * DAY, file, historyFile });
  const gRev2 = reviewWatchlist({ now: now + 3 * DAY, file, historyFile }).items.find((i) => i.id === g.item.id);
  check('按天够数判 ready', gRev2.state === 'ready' && gRev2.spanDays >= 2);

  // 给已有条目补采集/落点（v1 台账里 9 条全是散文判据，没有入口就只能手改 JSON）
  const h = addItem({ title: '后补采集项', project: '测试', now, file, criteria: '文件在不在' });
  const badSpec = setSpec(h.item.id, { collect: { source: 'log-present' }, now, file });
  check('文件型缺 path 被拒', badSpec.ok === false);
  const okSpec = setSpec(h.item.id, {
    collect: { source: 'file-exists', path: logFile },
    target: { card: '本地数字生命', section: '当前状态' },
    now, file,
  });
  check('spec 补采集成功', okSpec.ok && okSpec.item.collect?.path === logFile && okSpec.item.target?.section === '当前状态');
  check('补完未采集仍是 no-data', reviewWatchlist({ now, file, historyFile }).items.find((i) => i.id === h.item.id).state === 'no-data');
  collectDueItems({ now, file, historyFile });
  const hRev = reviewWatchlist({ now, file, historyFile }).items.find((i) => i.id === h.item.id);
  check('文件已存在判 ready 且带落点', hRev.state === 'ready' && hRev.action.includes('《本地数字生命》'));

  // 三种新检查（2026-12-08 第二批）：多关键词同行 / 正则取数 / 数组字段齐全
  const auditFile = path.join(tmp, 'audit.jsonl');
  fs.writeFileSync(auditFile, [
    JSON.stringify({ event: 'DECIDE', detail: { explored: true } }),
    JSON.stringify({ event: 'DECIDE', detail: { explored: false } }),
    JSON.stringify({ event: 'OTHER' }),
  ].join('\n'), 'utf8');
  const sizeFile = path.join(tmp, 'size.log');
  fs.writeFileSync(sizeFile, '含快照共 15500 字\n含快照共 9771 字\n', 'utf8');
  const seedsFile = path.join(tmp, 'seeds.json');
  fs.writeFileSync(seedsFile, JSON.stringify({ seeds: [{ text: 'a', validUntil: '2027-03-08' }, { text: 'b', validUntil: '2027-03-08' }] }), 'utf8');

  const lm = addItem({
    title: '多关键词项', project: '测试', now, file,
    collect: { source: 'lines-match', path: auditFile, patterns: ['"event":"DECIDE"', '"explored":true'], minSamples: 1 },
  });
  const num = addItem({
    title: '取数项', project: '测试', now, file,
    collect: { source: 'log-number', path: sizeFile, numberPattern: '共 (\\d+) 字', target: 7000, op: '<=' },
  });
  const all = addItem({
    title: '字段齐全项', project: '测试', now, file,
    collect: { source: 'json-all-have', path: seedsFile, jsonPath: 'seeds', field: 'validUntil' },
  });
  const badAll = addItem({
    title: '缺字段配置项', project: '测试', now, file,
    collect: { source: 'json-all-have', path: seedsFile, jsonPath: 'seeds' },
  });
  check('json-all-have 缺 field 被拒', !badAll.item.collect);
  collectDueItems({ now, file, historyFile });
  const rev2 = reviewWatchlist({ now, file, historyFile });
  const st2 = (x) => rev2.items.find((i) => i.id === x.item.id)?.state;
  check('多关键词同行才命中', st2(lm) === 'ready');
  check('正则取最近一次数值并比阈值', st2(num) === 'not-yet');
  check('数组字段全齐判 ready', st2(all) === 'ready');

  const crit = setSpec(lm.item.id, { criteria: '审计里出现 explored=true 的 DECIDE 行', now, file });
  check('spec 可改判据（拆细后不留旧口径）', crit.ok && crit.item.criteria.includes('explored=true'));

} finally {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* 清理失败不影响结论 */ }
}

const pass = results.filter((r) => r.pass).length;
const fail = results.length - pass;
for (const r of results) console.log(`  ${r.pass ? 'PASS' : 'FAIL'} ${r.name}`);
console.log(`test-watchlist-governance：${pass} PASS / ${fail} FAIL`);
process.exitCode = fail === 0 ? 0 : 1;
