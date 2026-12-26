#!/usr/bin/env node
/**
 * episode 库单测（2026-12-14）：把"不依赖真实流量"的几条硬约束钉住。
 *   1) 写入前脱敏：token 形态 / 11 位手机号 / ≥28 位长串
 *   2) 同 key 同文本 10 分钟去重
 *   3) 坏行容错：一行坏 JSON 不能把整库读成空
 *   4) --doctor：坏行摘出并备份，好行保留
 *   5) --reindex：旧粒度 sentences 可重算、正文不动
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { appendEpisode, loadEpisodes, searchEpisodes, episodeStats, shadowStats, pruneEpisodes, lockIsReclaimable } from './memory-episode-store.mjs';

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); } else { fail += 1; console.log(`  ✗ ${name}${extra ? ` — ${extra}` : ''}`); }
};

const dir = path.resolve('tmp', `ep-unit-${Date.now()}`);
const file = path.join(dir, 'episodes.jsonl');
fs.rmSync(dir, { recursive: true, force: true });

// 1) 脱敏
const r1 = appendEpisode(dir, { text: '他说 token=abcdef123456 别外传，电话 13900001111，同时 config.json 的 key 在 62787。', source: 't', key: 'k1' });
const t1 = r1.row.text;
ok('token 取值被打码', /token=\*\*\*/.test(t1), t1.slice(0, 60));
ok('手机号被打码', t1.includes('1**********'));
ok('正文里没有原始 token 串', !t1.includes('abcdef123456'));

// 2) 去重
const r2 = appendEpisode(dir, { text: '他说 token=abcdef123456 别外传，电话 13900001111，同时 config.json 的 key 在 62787。', source: 't', key: 'k1' });
ok('同 key 同文本第二次被去重', r2.dedup === true);
const r3 = appendEpisode(dir, { text: '同一句话但换个会话', source: 't', key: 'k2' });
ok('换 key 不误杀', r3.row && r3.row.n > 0);

// 3) 坏行容错
fs.appendFileSync(file, '{坏行不是JSON\n', 'utf8');
const rows = loadEpisodes(dir);
ok('坏行不吞好行', rows.length === 2, `读到 ${rows.length} 条`);
const st = episodeStats(dir);
ok('stats 报出坏行数', st.corrupt === 1, `corrupt=${st.corrupt}`);
const hits = searchEpisodes(dir, '62787 端口', { top: 2 });
ok('有坏行时检索仍可用', hits.length > 0);

// 4) --doctor
const doc = spawnSync(process.execPath, ['scripts/memory-episode-store.mjs', '--doctor', `--dir=${dir}`], { encoding: 'utf8' });
ok('doctor 退出码 0', doc.status === 0, doc.stderr?.slice(0, 80));
ok('doctor 后库只剩好行', loadEpisodes(dir).length === 2 && episodeStats(dir).corrupt === 0);
const backups = fs.readdirSync(dir).filter((f) => f.includes('.corrupt-'));
ok('坏行原文有备份', backups.length === 1);

// 5) reindex
const f2 = path.join(dir, 'episodes.jsonl');
const lines = fs.readFileSync(f2, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
lines[0].sentences = [lines[0].text];
lines[0].n = 1;
fs.writeFileSync(f2, lines.map((l) => JSON.stringify(l)).join('\n') + '\n', 'utf8');
const before = lines[0].text;
const ri = spawnSync(process.execPath, ['scripts/memory-episode-store.mjs', '--reindex', `--dir=${dir}`], { encoding: 'utf8' });
const after = loadEpisodes(dir)[0];
ok('reindex 退出码 0', ri.status === 0, ri.stderr?.slice(0, 80));
ok('reindex 重算了句子', Array.isArray(after.sentences) && after.sentences.length >= 1);
ok('reindex 没动正文', after.text === before);

// 5.5) 解析缓存（2026-12-23）：同一份文件重复读走缓存，但**任何写入都必须立刻可见**
const cdir = path.resolve('tmp', `ep-cache-${Date.now()}`);
fs.rmSync(cdir, { recursive: true, force: true });
appendEpisode(cdir, { text: '缓存用例一：先记下 62787 这个端口别外传', source: 't', key: 'cc1' });
const c1 = loadEpisodes(cdir);
const c2 = loadEpisodes(cdir);
ok('未变更时重复读命中缓存（同一份数组）', c1 === c2);
const ap = appendEpisode(cdir, { text: '缓存用例二：换个说法 62788 也不行', source: 't', key: 'cc2' });
// 热缓存下追加必须当场就进缓存（这条专门钉住「增量分支读写 hit.rows/hit.size 字段名对得上」）：
// 若字段名对不上，这里会抛 TypeError 或者 c1 还是 1 条，不用等到下一轮检索才发现。
ok('热缓存下 append 不抛错且当场入缓存', !!ap.row && c1.length === 2, `c1=${c1.length}`);
ok('追加后缓存立刻失效', loadEpisodes(cdir).length === 2, `读到 ${loadEpisodes(cdir).length} 条`);
ok('追加内容能被检索到', searchEpisodes(cdir, '62788 端口', { top: 1 }).length === 1);
// 增量缓存的护栏：不是本进程 append、而是文件被外部写入（别的进程/别的脚本），长度对不上就必须整份重读
fs.appendFileSync(path.join(cdir, 'episodes.jsonl'), JSON.stringify({ id: 'ext1', at: Date.now(), source: 'ext', key: 'x', text: '外部进程写入的一条：端口 62789 别外传', sentences: ['外部进程写入的一条：端口 62789 别外传'], n: 1 }) + '\n', 'utf8');
ok('外部追加也会被看见（尺寸对不上就重读）', loadEpisodes(cdir).length === 3, `读到 ${loadEpisodes(cdir).length} 条`);
// 审查 a39af342 那个场景的回归：缓存已热 → 别的进程先追加一条 → 本进程再 append。
// 正确行为是「本进程那次 append 不吞掉别人的行」，而不是把磁盘 size 记进缓存却少一行。
appendEpisode(cdir, { text: '本进程随后又追加一条：62790 也一样', source: 't', key: 'cc3' });
ok('热缓存+外部先行追加后，本进程 append 不吞行', loadEpisodes(cdir).length === 4, `读到 ${loadEpisodes(cdir).length} 条`);
pruneEpisodes(cdir);
ok('全量重写后仍读到同样的行', loadEpisodes(cdir).length === 4);
// 冷路径（刚 prune 过、缓存已失效）再 append：这条走的是「没有缓存项就不 stat」的分支，
// 审查可选改进 1/1 改的就是这里，必须仍然把新行读得回来。
appendEpisode(cdir, { text: '冷缓存下再追加一条：62791 也不能丢', source: 't', key: 'cc4' });
ok('冷缓存下 append 不丢行', loadEpisodes(cdir).length === 5, `读到 ${loadEpisodes(cdir).length} 条`);

// 过期锁回收（2026-12-23 夜）：另一个进程被强杀后留下的 lock 必须能被后来者清掉，
// 否则整条记忆线会永久卡在「有进程正在重写库」。用 utimes 把 lock 的 mtime 推到 TTL 之外来造死锁。
const staleDir = path.resolve('tmp', `ep-stale-${Date.now()}`);
fs.rmSync(staleDir, { recursive: true, force: true });
fs.mkdirSync(staleDir, { recursive: true });
fs.writeFileSync(path.join(staleDir, 'episodes.lock'), '99999', 'utf8');
const past = (Date.now() - 60000) / 1000;
fs.utimesSync(path.join(staleDir, 'episodes.lock'), past, past);
appendEpisode(staleDir, { text: '死锁被回收后写入的一条：62792', source: 't', key: 'cs1' });
ok('过期锁被回收后仍能写入', loadEpisodes(staleDir).length === 1 && !fs.existsSync(path.join(staleDir, 'episodes.lock')));
fs.rmSync(staleDir, { recursive: true, force: true });

// 回收判据本体（2026-12-23 夜）：mtime 只能说明「写下去多久了」，不能说明「人还在不在」。
// 大库 prune 全量重写超过 10s 是完全可能的，只按 mtime 回收会把活锁清掉，两个写者同时写 → 丢行。
const claimDir = path.resolve('tmp', `ep-claim-${Date.now()}`);
fs.rmSync(claimDir, { recursive: true, force: true });
fs.mkdirSync(claimDir, { recursive: true });
const claimLock = path.join(claimDir, 'episodes.lock');
const backdate = (sec) => { const t = (Date.now() - sec * 1000) / 1000; fs.utimesSync(claimLock, t, t); };
fs.writeFileSync(claimLock, String(process.pid), 'utf8');
backdate(30);
ok('活着的持锁进程（mtime 已过 TTL）不许回收', lockIsReclaimable(claimLock) === false);
// 找一个「确定不存在」的 pid：固定写 999999 在个别机器上可能恰好被真实进程占用（审查可选改进 1）。
const deadPid = (() => {
  for (let p = 900000; p < 900200; p += 1) {
    try { process.kill(p, 0); } catch (e) { if (e && e.code === 'ESRCH') return p; }
  }
  return null;
})();
fs.writeFileSync(claimLock, String(deadPid ?? 900199), 'utf8');
backdate(30);
ok('持锁进程已退出（mtime 过 TTL）可以回收', deadPid !== null && lockIsReclaimable(claimLock) === true, `deadPid=${deadPid}`);
fs.writeFileSync(claimLock, String(process.pid), 'utf8');
backdate(700);
ok('超过硬线（10 分钟）即使 pid 活着也强制回收，防 pid 复用卡死', lockIsReclaimable(claimLock) === true);
fs.writeFileSync(claimLock, '不是数字', 'utf8');
backdate(30);
ok('锁内容非法时按可回收处理（宁清不错卡）', lockIsReclaimable(claimLock) === true);
fs.writeFileSync(claimLock, String(process.pid), 'utf8');
ok('刚写下的锁（mtime 在 TTL 内）永远先当活的', lockIsReclaimable(claimLock) === false);
ok('锁文件已不存在时不报可回收', lockIsReclaimable(path.join(claimDir, 'nope.lock')) === false);
fs.rmSync(claimDir, { recursive: true, force: true });

// 6) 跨进程：4 个进程并发追加 + 2 个进程同时全量重写（prune），一条不能丢、一行不能残
// 2026-12-23 夜：这一段的失败率原先约 1/6（写锁饿死），单跑一次有三成多的概率蒙混过去。
// 现在同一场景连跑 3 轮（每轮新目录、子进程全新），把「偶尔」压成「基本必然暴露」；
// 3 轮而不是 5 轮是给单测留时间预算——本地每次提交都要跑，跑太久就会被绕过。
const runNode = (args) => new Promise((res) => {
  const ch = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  ch.stdout.on('data', (d) => { out += d; });
  ch.stderr.on('data', (d) => { out += d; });
  ch.on('close', (code) => res({ code, out }));
});
const storePath = path.resolve('scripts', 'memory-episode-store.mjs');
const PER = 40;
const CONC_ROUNDS = 3;
const storeUrl = pathToFileURL(storePath).href;
for (let round = 1; round <= CONC_ROUNDS; round += 1) {
  const concDir = path.resolve('tmp', `ep-concur-${Date.now()}-${round}`);
  fs.rmSync(concDir, { recursive: true, force: true });
  fs.mkdirSync(concDir, { recursive: true });
  const addScript = `import {appendEpisode} from ${JSON.stringify(storeUrl)};const d=${JSON.stringify(concDir)};for(let i=0;i<${PER};i++){appendEpisode(d,{text:'并发测试 '+(process.pid%1000)+'-'+i+' 端口 62787',source:'c',key:'p'+process.pid+'-'+i});}`;
  const pruneScript = `import {pruneEpisodes} from ${JSON.stringify(storeUrl)};pruneEpisodes(${JSON.stringify(concDir)});`;
  const adders = [1, 2, 3, 4].map(() => runNode(['--input-type=module', '-e', addScript]));
  const pruners = [1, 2].map(() => runNode(['--input-type=module', '-e', pruneScript]));
  const all = await Promise.all([...adders, ...pruners]);
  ok(`第${round}轮：并发追加子进程全成功`, all.slice(0, 4).every((r) => r.code === 0), all.map((r) => r.code).join(','));
  const finalRows = loadEpisodes(concDir);
  // episodeStats 每次都会全量读+解析一遍，断言条件和失败详情各调一次等于跑两遍（审查可选改进 2）
  const concStats = episodeStats(concDir);
  ok(`第${round}轮：并发追加不丢行（160 条全在）`, finalRows.length === PER * 4, `读到 ${finalRows.length} 条`);
  ok(`第${round}轮：并发重写后没有残行`, concStats.corrupt === 0, `corrupt=${concStats.corrupt}`);
  fs.rmSync(concDir, { recursive: true, force: true });
}

// 7) 影子真流量统计：只数带 epShadow 的行，与离线 26 题对照分开
const sdir = path.resolve('tmp', `ep-shadow-${Date.now()}`);
fs.rmSync(sdir, { recursive: true, force: true });
fs.mkdirSync(sdir, { recursive: true });
fs.writeFileSync(path.join(sdir, 'inject-stats.jsonl'), [
  JSON.stringify({ at: 1, key: 'a', epShadow: { id: 'x1', score: 0.22 } }),
  JSON.stringify({ at: 2, key: 'a' }),
  JSON.stringify({ at: 3, key: 'a', epShadow: null })
].join('\n') + '\n', 'utf8');
const ss = shadowStats(sdir);
ok('影子只数带字段的行', ss.withField === 2 && ss.lines === 3, JSON.stringify(ss));
ok('影子命中率与最强分', ss.hit === 1 && ss.hitRate === 50 && ss.maxScore === 0.22, JSON.stringify(ss));
fs.rmSync(sdir, { recursive: true, force: true });

// 8) 容量与 TTL：上限截断留最新、90 天过期真删
const capDir = path.resolve('tmp', `ep-cap-${Date.now()}`);
fs.rmSync(capDir, { recursive: true, force: true });
fs.mkdirSync(capDir, { recursive: true });
const capFile = path.join(capDir, 'episodes.jsonl');
const cap = Array.from({ length: 3005 }, (_, i) => ({ id: `c${i}`, at: Date.now() - i * 1000, source: 't', key: `kc${i}`, text: `容量测试 ${i}`, sentences: ['容量测试'], n: 1 }));
fs.writeFileSync(capFile, cap.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
const pr = pruneEpisodes(capDir);
ok('超 3000 条按上限裁到 3000', pr.after === 3000, `after=${pr.after}`);
ok('裁剪保留最新（最老 c3004 不在库）', !loadEpisodes(capDir).some((r) => r.id === 'c3004'));
ok('被裁的行进了归档文件而非物理销毁', pr.archived === 5 && fs.readFileSync(path.join(capDir, 'episodes-archive.jsonl'), 'utf8').includes('c3004'), `archived=${pr.archived}`);
fs.rmSync(capDir, { recursive: true, force: true });

const ttlDir = path.resolve('tmp', `ep-ttl-${Date.now()}`);
fs.rmSync(ttlDir, { recursive: true, force: true });
fs.mkdirSync(ttlDir, { recursive: true });
const old = Array.from({ length: 3 }, (_, i) => ({ id: `o${i}`, at: Date.now() - 100 * 86400000, source: 't', key: `ko${i}`, text: `过期 ${i}`, sentences: ['过期'], n: 1 }));
const fresh = Array.from({ length: 2 }, (_, i) => ({ id: `f${i}`, at: Date.now() - i * 1000, source: 't', key: `kf${i}`, text: `新鲜 ${i}`, sentences: ['新鲜'], n: 1 }));
fs.writeFileSync(path.join(ttlDir, 'episodes.jsonl'), [...old, ...fresh].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
const pt = pruneEpisodes(ttlDir);
ok('TTL 90 天过期移出主库（3 条进归档）', pt.after === 2 && pt.archived === 3 && loadEpisodes(ttlDir).every((r) => r.id.startsWith('f')), `after=${pt.after} archived=${pt.archived}`);
fs.rmSync(ttlDir, { recursive: true, force: true });

// 9) 相似度上界 / 噪音句清洗 / before 挡自命中（2026-12-18 抽检发现的三件事）
const clDir = path.resolve('tmp', `ep-clean-${Date.now()}`);
fs.rmSync(clDir, { recursive: true, force: true });
fs.mkdirSync(clDir, { recursive: true });
const nowT = Date.now();
const clRows = [
  { id: 'n1', at: nowT - 3600e3, source: 't', key: 'k1', text: '占位符', sentences: ['[动画表情]', '[QQ表情:偷笑][QQ表情:偷笑]'], n: 2 },
  { id: 'v1', at: nowT - 3600e3, source: 't', key: 'k1', text: '语音', sentences: ['（语音·女声·青年·偏高｜调侃带笑）「锅边给你留着呢」', '（语音·女声·青年·偏高｜急躁'] , n: 2 },
  { id: 'd1', at: nowT, source: 't', key: 'k1', text: '刚说的', sentences: ['锅边给你留着呢'], n: 1 }
];
fs.writeFileSync(path.join(clDir, 'episodes.jsonl'), clRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
const h1 = searchEpisodes(clDir, '锅边给你留着呢', { top: 3, minScore: 0.05 })[0];
ok('相似度不超过 1（重复 2 字块不再虚高）', !h1 || h1.score <= 1, `score=${h1 && h1.score}`);
const h2 = searchEpisodes(clDir, '锅边给你留着呢', { top: 3, minScore: 0.05, before: nowT - 60e3 });
ok('before 挡掉刚入库那条（防把对方刚说的话复述回去）', h2.every((x) => x.id !== 'd1'), JSON.stringify(h2.map((x) => x.id)));
ok('语音前缀被剥成正文', h2.some((x) => x.sentence === '锅边给你留着呢'), JSON.stringify(h2.map((x) => x.sentence)));
ok('纯表情占位符与 TTS 残片不出候选', !h2.some((x) => /动画表情|QQ表情|语音·|语速/.test(x.sentence)), JSON.stringify(h2.map((x) => x.sentence)));

// 10) 异常栈文本 / 超短碎片（2026-12-20 抽检：25 条真注入里 14 条是同一句报错，另有 5 字碎片）
const eDir = path.resolve('tmp', `ep-err-${Date.now()}`);
fs.rmSync(eDir, { recursive: true, force: true });
fs.mkdirSync(eDir, { recursive: true });
const eNow = Date.now();
const eRows = [
  { id: 'e1', at: eNow - 3600e3, source: 't', key: 'k1', text: 'err', sentences: ['硬件项目暂时没处理成功：RuntimeError: 豆包长时间没有开始回复，可能图片没有发送成功'], n: 1 },
  { id: 'e2', at: eNow - 3600e3, source: 't', key: 'k1', text: 'tb', sentences: ['失败：ECONNREFUSED 127.0.0.1:3100 桥接连不上，要不要重启一下看看'], n: 1 },
  { id: 'e3', at: eNow - 3600e3, source: 't', key: 'k1', text: 'short', sentences: ['我不确定啊'], n: 1 },
  { id: 'e4', at: eNow - 3600e3, source: 't', key: 'k1', text: 'ok', sentences: ['锅边给你留着呢，凉了就不香了'], n: 1 }
];
fs.writeFileSync(path.join(eDir, 'episodes.jsonl'), eRows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
const h3 = searchEpisodes(eDir, '锅边给你留着呢，凉了就不香了，你几点回来', { top: 6, minScore: 0.05 });
ok('异常栈/报错文本不出候选', !h3.some((x) => /RuntimeError|ECONNREFUSED/.test(x.sentence)), JSON.stringify(h3.map((x) => x.sentence)));
ok('5 字以下碎片不出候选', !h3.some((x) => x.id === 'e3'), JSON.stringify(h3.map((x) => x.id)));
ok('正常长句仍能命中', h3.some((x) => x.id === 'e4'), JSON.stringify(h3.map((x) => x.id)));
fs.rmSync(eDir, { recursive: true, force: true });
fs.rmSync(clDir, { recursive: true, force: true });

console.log(`\n${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
