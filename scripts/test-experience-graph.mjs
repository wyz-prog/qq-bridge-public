#!/usr/bin/env node
// 经验图纯逻辑测试（ADR-0046）：不联网、不碰真库，用临时 SQLite 跑。
//
// 要证的三件事：①实体名归一后同一个东西只有一个 key；②重跑同一条经验是幂等的；
// ③1 跳扩展能沿着"共享实体"把别的条目带出来，且不会把自己的条目带回来。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openGraph, ingestItem, neighbors, expand, graphStats, parseTriples, entityKey, canonicalPath, planMerges, planKeyMigrations, mergeEntity, isHandleName } from '../src/experience/experience-graph.js';

let pass = 0;
let fail = 0;
const ok = (cond, name, extra = '') => {
  if (cond) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name} ${extra}`); }
};

// ① 实体名归一
ok(entityKey('  WAL  ') === 'wal', '实体名去空白并小写', entityKey('  WAL  '));
ok(entityKey('「emotion.db」') === 'emotion.db', '去掉引号', entityKey('「emotion.db」'));
ok(entityKey('/srv/\qq-bridge\\src\\bridge.js。') === 'src/bridge.js', '去掉末尾句读后再归一', entityKey('/srv/\qq-bridge\\src\\bridge.js。'));

// ①b 专名判据（2026-13，ADR-0053 补）：kind 不可靠，靠名字判
ok(isHandleName('/api/socialv2/send') && isHandleName('send-message') && isHandleName('kb_search'), '端点/工具名/函数名算专名');
ok(isHandleName('src/bridge.js') && isHandleName('roles/小鲸鱼.md'), '路径算专名（中文文件名的合法路径也要过）');
ok(!isHandleName('answered 布尔') && !isHandleName('复读闸门') && !isHandleName('pid 瞬时失效'), '带空白或中文的词不算专名');

// ② 抽取解析：三种字段写法都认，缺端点的丢掉
const t1 = parseTriples('{"triples":[{"from":"WAL","to":"emotion.db","rel":"影响","kind":"file"},{"from":"","to":"x"},{"from":"a","to":"a"}]}');
ok(t1.length === 1 && t1[0].from === 'wal' && t1[0].to === 'emotion.db', '解析 LLM 输出，丢掉空端点和自环', JSON.stringify(t1));
const t2 = parseTriples('前文 {"triples":[{"subject":"A","object":"B","relation":"r"}]} 后文');
ok(t2.length === 1 && t2[0].from === 'a' && t2[0].rel === 'r', 'subject/object/relation 写法也认');
ok(parseTriples('不是 JSON').length === 0, '不是 JSON 就返回空，不抛');
// 质量闸（2026-12-13 实测第一次抽取全是整句当端点）：
const junk = parseTriples(JSON.stringify({ triples: [
  { from: '转绘不是换皮，敢按原片呼吸才算数', to: '换皮', rel: '不是' },
  { from: '分镜节奏', to: '真功夫', rel: '是' },
  { from: 'emotion.db-wal', to: 'emotion.db', rel: '膨胀超过', kind: 'file' }
] }));
ok(junk.length === 1 && junk[0].from === 'emotion.db-wal', '整句端点、黑名单关系词都被丢掉，只留下真边', JSON.stringify(junk));

// ③ 临时图
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exp-graph-'));
const dbPath = path.join(dir, 'graph.db');
let db = openGraph(dbPath);

const itemA = { id: 'a1' };
const itemB = { id: 'b1' };
const itemC = { id: 'c1' };

ingestItem(db, itemA, [{ from: 'wal', to: 'emotion.db', rel: '膨胀', kind: 'file' }], { at: 1000 });
ingestItem(db, itemB, [{ from: 'emotion.db', to: 'sqlite', rel: '是', kind: 'tool' }], { at: 1001 });
ingestItem(db, itemC, [{ from: 'bridge.js', to: 'arch-gate', rel: '受限于' }], { at: 1002 });

let s = graphStats(db);
ok(s.entities === 5 && s.edges === 3 && s.items === 3, '规模：5 实体（emotion.db 被复用）/ 3 边 / 3 条经验', JSON.stringify(s));

// ④ 幂等：同一条重跑不涨边
ingestItem(db, itemA, [{ from: 'wal', to: 'emotion.db', rel: '膨胀', kind: 'file' }], { at: 2000 });
s = graphStats(db);
ok(s.edges === 3 && s.items === 3, '同一条重跑：边数不涨（幂等）', JSON.stringify(s));

// ⑤ 1 跳扩展
const exA = expand(db, 'a1');
ok(exA.length === 1 && exA[0].id === 'b1', 'a1 通过 emotion.db 连到 b1，且不带回自己', JSON.stringify(exA));
const exC = expand(db, 'c1');
ok(exC.length === 0, 'c1 孤立，扩展为空', JSON.stringify(exC));

// ⑥ 没有实体的条目不假装有
ok(expand(db, 'nonexistent').length === 0, '不存在的条目返回空');
ok(ingestItem(db, { id: 'd1' }, []).ok === false, '抽不出边就不写，不拿 tags 凑数');

// ⑦ 邻域能给回实体本身
const nb = neighbors(db, ['wal']);
ok(nb.entities.length === 1 && nb.entities[0].key === 'wal', '邻域带实体元信息', JSON.stringify(nb.entities));

db.close();

// ⑧ 重开一次库：表结构在，数据在（别把"建表"写成"每次都清空"）
db = openGraph(dbPath);
s = graphStats(db);
ok(s.edges === 3 && s.items === 3, '重开库数据还在', JSON.stringify(s));
db.close();

// ⑨ 实体消歧（ADR-0047）：同一个文件的四种写法必须落到一个 key
ok(entityKey('/srv/\qq-bridge\\src\\bridge.js') === 'src/bridge.js', '反斜杠+盘符归一', entityKey('/srv/\qq-bridge\\src\\bridge.js'));
ok(entityKey('D:/qq-bridge/src/bridge.js') === 'src/bridge.js', '正斜杠+盘符归一', entityKey('D:/qq-bridge/src/bridge.js'));
ok(entityKey('./src/bridge.js') === 'src/bridge.js', './ 前缀归一', entityKey('./src/bridge.js'));
ok(entityKey('src//bridge.js') === 'src/bridge.js', '重复斜杠归一', entityKey('src//bridge.js'));
ok(entityKey('src/Bridge.JS') === 'src/bridge.js', '大小写归一', entityKey('src/Bridge.JS'));
ok(entityKey('重启抖动') === '重启抖动', '普通概念不动路径规则', entityKey('重启抖动'));
ok(canonicalPath('C:/Users/x/config.json') === 'C:/Users/x/config.json', '仓库外的绝对路径不剥盘符', canonicalPath('C:/Users/x/config.json'));

const dedupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-dedup-'));
const ddb = openGraph(path.join(dedupDir, 'g.db'));
ingestItem(ddb, { id: 'x1' }, [{ from: 'd:/qq-bridge/src/bridge.js', to: 'wal', rel: '改', kind: 'file' }], { at: 1 });
ingestItem(ddb, { id: 'x2' }, [{ from: 'bridge.js', to: 'wal', rel: '改', kind: 'file' }], { at: 2 });
// 旧数据里带盘符的 key 是绕过 entityKey 写进来的，这里手工造一个验证改名
ddb.prepare('INSERT OR IGNORE INTO entity (key, name, kind, first_seen, last_seen, mentions) VALUES (?,?,?,?,?,1)')
  .run('d:/qq-bridge/src/bridge.js', 'd:/qq-bridge/src/bridge.js', 'file', 3, 3);
const renamePlan = planKeyMigrations(ddb);
ok(renamePlan.some((r) => r.from === 'd:/qq-bridge/src/bridge.js' && r.to === 'src/bridge.js'), '旧节点能识别出改名', JSON.stringify(renamePlan));
for (const r of renamePlan) ok(mergeEntity(ddb, r.from, r.to).ok, `改名执行 ${r.from}→${r.to}`);
const mergePlan = planMerges(ddb);
ok(mergePlan.merges.some((m) => m.from === 'bridge.js' && m.to === 'src/bridge.js'), '别名 bridge.js 并入 src/bridge.js', JSON.stringify(mergePlan));
for (const m of mergePlan.merges) ok(mergeEntity(ddb, m.from, m.to).ok, `合并执行 ${m.from}→${m.to}`);
const keysAfter = ddb.prepare('SELECT key FROM entity').all().map((r) => r.key);
ok(keysAfter.includes('src/bridge.js') && !keysAfter.includes('bridge.js') && !keysAfter.includes('d:/qq-bridge/src/bridge.js'), '合并后只剩一个节点', JSON.stringify(keysAfter));
ok(graphStats(ddb).edges === 2, '两条来源的边都留着（不同条目各算一票）', JSON.stringify(graphStats(ddb)));

// 同名文件在两个目录：不许瞎并
const ambDir = fs.mkdtempSync(path.join(os.tmpdir(), 'graph-amb-'));
const adb = openGraph(path.join(ambDir, 'g.db'));
ingestItem(adb, { id: 'y1' }, [{ from: 'src/a.js', to: 'x', rel: '改', kind: 'file' }]);
ingestItem(adb, { id: 'y2' }, [{ from: 'tests/a.js', to: 'x', rel: '改', kind: 'file' }]);
ingestItem(adb, { id: 'y3' }, [{ from: 'a.js', to: 'x', rel: '改', kind: 'file' }]);
const amb = planMerges(adb);
ok(amb.merges.length === 0 && amb.ambiguous.some((a) => a.base === 'a.js'), '同名不同目录不合并，报歧义', JSON.stringify(amb));
adb.close(); ddb.close();
try { fs.rmSync(dedupDir, { recursive: true, force: true }); fs.rmSync(ambDir, { recursive: true, force: true }); } catch { /* 清不掉不影响结论 */ }
try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* 临时库清不掉不影响结论 */ }

console.log(`\n${fail ? '✗' : '✓'} 经验图 ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);