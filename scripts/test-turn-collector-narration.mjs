import { createTurnCollector } from "../src/dsh/dsh-client.js";

const ev = (type, data) => ({ type, data });
const msg = (turn, content) => ev("assistant/message", { turn, message: { content } });
const text = (s) => ({ type: "text", text: s });
const call = { type: "tool-call", name: "web_search" };

function run(name, events, expect) {
  const c = createTurnCollector();
  let out = null;
  for (const e of events) out = c.push(e) ?? out;
  const got = out?.text ?? null;
  const ok = got === expect;
  console.log(`${ok ? "PASS" : "FAIL"} ${name} → ${JSON.stringify(got)}${ok ? "" : " 期望 " + JSON.stringify(expect)}`);
  return ok;
}

let all = true;
all &= run("纯文本回合", [
  ev("turn/start", { turn: 1 }),
  msg(1, [text("在呢，怎么了")]),
  ev("turn/end", { turn: 1, reason: { kind: "completed" } }),
], "在呢，怎么了");

all &= run("叙述+工具调用 不计入正文", [
  ev("turn/start", { turn: 2 }),
  msg(2, [text("我看看啊"), call]),
  msg(2, [text("查到了，明天有雨")]),
  ev("turn/end", { turn: 2, reason: { kind: "completed" } }),
], "查到了，明天有雨");

all &= run("只有叙述时退回叙述（不发空）", [
  ev("turn/start", { turn: 3 }),
  msg(3, [text("我查一下"), call]),
  ev("turn/end", { turn: 3, reason: { kind: "completed" } }),
], "我查一下");

all &= run("多段正文拼接", [
  ev("turn/start", { turn: 4 }),
  msg(4, [text("第一段")]),
  msg(4, [text("第二段")]),
  ev("turn/end", { turn: 4, reason: { kind: "completed" } }),
], "第一段第二段");

all &= run("中断回合仍带文本（由调用方判 reason）", [
  ev("turn/start", { turn: 5 }),
  msg(5, [text("说到一半")]),
  ev("turn/end", { turn: 5, reason: { kind: "interrupted" } }),
], "说到一半");

// 2026-12-28：尾部纯函数搬到了 dsh-client-turn.js，dsh-client.js 只做再导出。
// 这里锁住「两条 import 路径指向同一个函数」，否则搬完再导出容易变成两份实现。
const split = await import("../src/dsh/dsh-client-turn.js");
const viaClient = await import("../src/dsh/dsh-client.js");
for (const name of ["unwrap", "createTurnCollector", "blocksToText"]) {
  const ok = typeof split[name] === "function" && split[name] === viaClient[name];
  console.log(`${ok ? "PASS" : "FAIL"} 再导出同一函数 ${name}`);
  all &&= ok;
}
const unwrapOk =
  split.unwrap({ result: { ok: true, value: 42 } }, "t") === 42 &&
  (() => {
    try {
      split.unwrap({ result: { ok: false, error: { code: "E", message: "m" } } }, "t");
      return false;
    } catch (e) {
      return e.message === "t failed: E: m";
    }
  })();
console.log(`${unwrapOk ? "PASS" : "FAIL"} unwrap 结果槽/业务错误`);
all &&= unwrapOk;

console.log(all ? "\nALL PASS" : "\nHAS FAILURE");
process.exit(all ? 0 : 1);
