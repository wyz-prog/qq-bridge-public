#!/usr/bin/env node
// test-lib-sink-proposals.mjs —— 回归提案草案生成器的护栏（2026-12-02）
//
// 守五件事：
//   ① 草案的「待绑条数」必须跟闸门体检（auditSink）**同一个口径** —— 不然草案说 58、面板说 42，人没法用；
//   ② 候选池按项目代码根取；代码根是文件时往上找 scripts/；池不是桥接 scripts/ 时要标「机制绑不上」；
//   ③ 打分要剔掉通用 2-gram（df 太大）与池外词（df=0），不然草案全是噪音；
//   ④ 弱候选（最高分低于阈值）必须显式标出来；
//   ⑤ **只出草案、不写库**：跑完 .regression-suggest.json 必须原样不动。
//
// 全程在临时目录里跑，不碰真库。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listCandidates, projectRootOf, poolFor, candidatesFor, makeScorer, buildDraft, draftMarkdown } from "./lib-sink-proposals.mjs";
import { auditSink } from "./lib-sink-cases.mjs";

let pass = 0, fail = 0;
const ok = (cond, name, extra) => {
  const more = extra ? " — " + extra : "";
  if (cond) { pass += 1; console.log("  PASS " + name + more); }
  else { fail += 1; console.error("  FAIL " + name + more); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "lib-sink-prop-"));
const BT = String.fromCharCode(96);
const BS = String.fromCharCode(92);

console.log("## 候选池只认 test-* 脚本");
const poolDir = path.join(TMP, "pool");
fs.mkdirSync(poolDir, { recursive: true });
for (const f of ["test-a.mjs", "test-b.js", "test-c.cjs", "helper.mjs", "notes.md", "test-.mjs"]) {
  fs.writeFileSync(path.join(poolDir, f), "x", "utf8");
}
const names = listCandidates(poolDir);
ok(names.length === 3, "只收 test-*.mjs/js/cjs", names.join(","));
ok(names.indexOf("helper.mjs") < 0 && names.indexOf("test-.mjs") < 0, "非测试文件与空壳名不收");
ok(listCandidates(path.join(TMP, "no-such-dir")).length === 0, "目录不存在时给空池，不抛错");

console.log("");
console.log("## 代码根从项目卡读");
const cardDir = path.join(TMP, "cardproj");
fs.mkdirSync(cardDir, { recursive: true });
fs.writeFileSync(path.join(cardDir, "项目卡.md"), "- **代码**：" + BT + "C:/x/y" + BT + "\n", "utf8");
ok(projectRootOf(cardDir) === "C:/x/y", "读出代码根", projectRootOf(cardDir));
const cardDir2 = path.join(TMP, "cardproj2");
fs.mkdirSync(cardDir2, { recursive: true });
fs.writeFileSync(path.join(cardDir2, "项目卡.md"), "- **代码**：" + BT + "C:" + BS + "x" + BS + "y" + BT + "\n", "utf8");
ok(projectRootOf(cardDir2) === "C:/x/y", "反斜杠归一化成 /", projectRootOf(cardDir2));
ok(projectRootOf(path.join(TMP, "nope")) === "", "没有卡时给空串，不抛错");

console.log("");
console.log("## 候选池按代码根取");
const rootNoScripts = path.join(TMP, "projA");
fs.mkdirSync(rootNoScripts, { recursive: true });
fs.writeFileSync(path.join(rootNoScripts, "test-x.mjs"), "锚点腐化 修复经验 回归测试\n", "utf8");
const pA = poolFor(rootNoScripts);
ok(pA.dir === rootNoScripts && pA.mode === "root", "没有 scripts/ 时用代码根本身", pA.dir);
ok(pA.bindable === false, "不在桥接 scripts/ 下 → 标成机制绑不上");
const rootWithScripts = path.join(TMP, "projB");
fs.mkdirSync(path.join(rootWithScripts, "scripts"), { recursive: true });
const pB = poolFor(rootWithScripts);
ok(pB.mode === "scripts" && pB.dir === path.join(rootWithScripts, "scripts"), "有 scripts/ 时用 scripts/", pB.dir);
ok(pB.bindable === false, "别人的 scripts/ 也不是机制认的那个池");
const fileRoot = path.join(rootWithScripts, "config.json");
fs.writeFileSync(fileRoot, "{}", "utf8");
const pC = poolFor(fileRoot);
ok(pC.dir === path.join(rootWithScripts, "scripts"), "代码根是文件时往上找 scripts/", pC.dir);
const pD = poolFor("");
ok(pD.bindable === true && pD.dir.slice(-7) === "scripts", "卡里没写代码根 → 退回桥接 scripts/", pD.dir);

console.log("");
console.log("## 打分要剔通用词与池外词");
const scorer = makeScorer();
const files = [];
const df = new Map();
for (let i = 0; i < 10; i++) {
  files.push({ name: "test-" + i + ".mjs", tokens: new Set(scorer.bigrams("测试通用词 文件" + i)) });
}
files.push({ name: "test-special.mjs", tokens: new Set(scorer.bigrams("锚点腐化")) });
for (const f of files) for (const t of f.tokens) df.set(t, (df.get(t) || 0) + 1);
const query = "测试通用词 锚点腐化";
const withDf = candidatesFor(query, files, scorer.bigrams, scorer.coverage, 3, df);
ok(withDf.length === 1 && withDf[0].file === "test-special.mjs", "通用词剔掉后只剩真匹配", JSON.stringify(withDf));
ok(withDf[0] && withDf[0].score === 1, "覆盖分满分", withDf[0] ? String(withDf[0].score) : "无");
const noDf = candidatesFor(query, files, scorer.bigrams, scorer.coverage, 3, null);
ok(noDf.length > 1, "不剔词时人人有分（说明剔词是必要的）", noDf.length + " 个");

console.log("");
console.log("## 草案跟闸门体检同一口径");
const kbRoot = path.join(TMP, "kb");
const projDir = path.join(kbRoot, "00-测试项目");
fs.mkdirSync(path.join(projDir, "案例库"), { recursive: true });
fs.writeFileSync(path.join(projDir, "项目卡.md"), "- **代码**：" + BT + rootNoScripts + BT + "\n", "utf8");
fs.writeFileSync(path.join(projDir, "经验.md"), [
  "## 2026-12-02 · 草案口径要跟闸门体检一样",
  "",
  "- **症状**：面板说待绑 42 条，草案说 58 条，两边不是一个数",
  "- **根因**：草案拿项目候选池判绑定，面板拿桥接 scripts 池判绑定，同一条目两套口径",
  "- **解法**：绑定判定只认闸门体检那一个池，候选池只用来猜脚本，不参与判定",
  "- **复发条件**：任何拿候选池去判绑定的地方都会重现",
  "",
].join("\n"), "utf8");
fs.writeFileSync(path.join(projDir, "案例库", "index.json"), JSON.stringify({ cases: [] }), "utf8");
const suggestFile = path.join(projDir, "案例库", ".regression-suggest.json");

const a1 = await auditSink(projDir);
ok(a1.unbound === 1 && a1.bound === 0, "临时项目有一条待绑", "unbound=" + a1.unbound);
const entryId = a1.unboundList[0].id;

const draft1 = await buildDraft({ root: kbRoot });
ok(draft1.projects.length === 1, "找到 1 个项目", String(draft1.projects.length));
const p1 = draft1.projects[0];
ok(p1.count === a1.unbound, "草案条数 == 闸门体检 unbound", p1.count + " vs " + a1.unbound);
ok(p1.items[0].id === entryId, "提案 id 与闸门体检一致", p1.items[0].id);
ok(path.resolve(p1.poolDir) === path.resolve(rootNoScripts), "候选池取自项目代码根", p1.poolDir);
ok(p1.bindable === false, "池不是桥接 scripts/ → 标成机制绑不上");
ok(!fs.existsSync(suggestFile), "跑完没有生成 .regression-suggest.json（只出草案）");

console.log("");
console.log("## 提案脚本在项目代码根下存在 → 跨根绑上（2026-12-02 新机制）");
const proposal = JSON.stringify([{ id: entryId, status: "propose", primary: "test-x.mjs" }]);
fs.writeFileSync(suggestFile, proposal, "utf8");
const a2 = await auditSink(projDir);
ok(a2.bound === 1 && a2.unbound === 0, "跨根绑上了（脚本在项目代码根里）", "bound=" + a2.bound);
ok(a2.boundList[0] && a2.boundList[0].script.indexOf("test-x.mjs") >= 0, "绑的是那个脚本", a2.boundList[0] ? a2.boundList[0].script : "");
const draft2 = await buildDraft({ root: kbRoot });
ok(draft2.projects.length === 0, "绑上后不再出现在待绑清单", String(draft2.projects.length));
ok(fs.readFileSync(suggestFile, "utf8") === proposal, "已有提案文件原样不动（不写库）");

console.log("");
console.log("## 跨根也找不到 → 仍判 script-missing");
const badProposal = JSON.stringify([{ id: entryId, status: "propose", primary: "test-nope.mjs" }]);
fs.writeFileSync(suggestFile, badProposal, "utf8");
const a3 = await auditSink(projDir);
ok(a3.unbound === 1 && a3.bound === 0, "绑不上还是绑不上", "unbound=" + a3.unbound);
ok(a3.unboundList[0] && a3.unboundList[0].reason === "script-missing", "理由还是 script-missing", a3.unboundList[0] ? a3.unboundList[0].reason : "");

console.log("");
console.log("## 草案文案");
const md = draftMarkdown(draft1);
ok(md.indexOf("回归提案草案") >= 0, "有标题");
ok(md.indexOf("逐条人核") >= 0, "写明必须人核");
ok(md.indexOf("不写") >= 0, "写明不写库");
ok(md.indexOf("00-测试项目") >= 0, "列了项目名");
ok(md.indexOf("机制") >= 0, "标了机制绑不上");

const fake = {
  at: "2026-12-02T00:00:00.000Z",
  total: 1,
  projects: [{
    project: "P", codeRoot: "x", poolDir: "d", poolMode: "root", poolNote: "",
    poolCount: 3, bindable: false, suggestFile: "f", count: 1,
    items: [{ id: "i1", title: "t", reason: "no-proposal", existing: null, ownHasScript: false,
      candidates: [{ file: "test-x.mjs", score: 0.1 }] }],
  }],
};
const md2 = draftMarkdown(fake);
ok(md2.indexOf("弱候选") >= 0, "低分标成弱候选");
const fake2 = JSON.parse(JSON.stringify(fake));
fake2.projects[0].items[0].ownHasScript = true;
const md3 = draftMarkdown(fake2);
ok(md3.indexOf("真实存在") >= 0, "区分「脚本不存在」与「机制绑不上」");

console.log("");
console.log("结果：" + pass + " 通过，" + fail + " 失败");
fs.rmSync(TMP, { recursive: true, force: true });
if (fail > 0) process.exit(1);