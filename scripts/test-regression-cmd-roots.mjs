#!/usr/bin/env node
// test-regression-cmd-roots.mjs —— 回归路径解析的「多基准根」护栏（2026-12-02）
//
// 守的是：案例的 regression 字段写 `scripts/xxx.mjs` 时，基准根可能不是本案例库的根
// （kb 侧案例库里的老案例，指的其实是桥接 scripts/）。审计器只按本库根拼 → 16 条误判「文件不存在」，
// 收工自证跟着判红，而脚本好好在那儿。
//
// verify: node test-regression-cmd-roots.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseRegression, tokenizeArgs } from "./lib/regression-cmd.mjs";

let pass = 0, fail = 0;
const ok = (cond, name, extra) => {
  const more = extra ? " — " + extra : "";
  if (cond) { pass += 1; console.log("  PASS " + name + more); }
  else { fail += 1; console.error("  FAIL " + name + more); }
};

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "regcmd-"));
const mainRoot = path.join(TMP, "main");
const altRoot = path.join(TMP, "alt");
fs.mkdirSync(path.join(mainRoot, "scripts"), { recursive: true });
fs.mkdirSync(path.join(altRoot, "scripts"), { recursive: true });
fs.writeFileSync(path.join(mainRoot, "scripts", "in-main.mjs"), "x", "utf8");
fs.writeFileSync(path.join(altRoot, "scripts", "in-alt.mjs"), "x", "utf8");

console.log("## 相对路径：主根命中");
const a = parseRegression("scripts/in-main.mjs", mainRoot, [altRoot]);
ok(a.file === path.join(mainRoot, "scripts", "in-main.mjs"), "用主根拼", a.file);
ok(a.args.length === 0, "无参数");

console.log("");
console.log("## 相对路径：主根没有、备根有 → 用备根（2026-12-02 修的就是这条）");
const b = parseRegression("scripts/in-alt.mjs", mainRoot, [altRoot]);
ok(b.file === path.join(altRoot, "scripts", "in-alt.mjs"), "落到备根", b.file);

console.log("");
console.log("## 两个根都没有 → 仍按主根拼（照旧报缺失，不静默改口径）");
const c = parseRegression("scripts/not-there.mjs", mainRoot, [altRoot]);
ok(c.file === path.join(mainRoot, "scripts", "not-there.mjs"), "返回主根拼法", c.file);
ok(!fs.existsSync(c.file), "该路径确实不存在（审计会照旧报 MISSING_FILE）");

console.log("");
console.log("## node 前缀 + 参数：备根命中，参数照样透传");
const d = parseRegression("node scripts/in-alt.mjs --check --json", mainRoot, [altRoot]);
ok(d.file === path.join(altRoot, "scripts", "in-alt.mjs"), "文件落到备根", d.file);
ok(d.args.join(",") === "--check,--json", "参数原样透传", d.args.join(","));

console.log("");
console.log("## 绝对路径不受影响");
const abs = path.join(altRoot, "scripts", "in-alt.mjs");
const e = parseRegression(abs, mainRoot, [altRoot]);
ok(e.file === path.resolve(abs), "绝对路径原样", e.file);

console.log("");
console.log("## 不给备根时行为不变（老调用方不能受影响）");
const f = parseRegression("scripts/in-alt.mjs", mainRoot);
ok(f.file === path.join(mainRoot, "scripts", "in-alt.mjs"), "只用主根", f.file);

console.log("");
console.log("## ~ 展开（2026-12-11：kb 案例写 ~/.workbuddy/kb/test-*.mjs，旧解析器拼到库根下全判 MISSING_FILE）");
const homeKbFile = path.join(os.homedir(), ".workbuddy", "kb", "test-kb-manifest.mjs");
if (fs.existsSync(homeKbFile)) {
  const g = parseRegression("~/.workbuddy/kb/test-kb-manifest.mjs", mainRoot, [altRoot]);
  ok(g.file === homeKbFile, "~ 展开到 homedir", g.file);
} else {
  console.log("  SKIP 本机无 " + homeKbFile);
}

console.log("");
console.log("## tokenizer 没被改坏");
ok(tokenizeArgs("node a.mjs --x \"y z\"").length === 4, "分词仍对（引号里的空格不拆）", String(tokenizeArgs("node a.mjs --x \"y z\"").length));

console.log("");
console.log("结果：" + pass + " 通过，" + fail + " 失败");
fs.rmSync(TMP, { recursive: true, force: true });
if (fail > 0) process.exit(1);