// 装配键对账：模块里 `const X = deps.X;` 声明的键，装配调用必须原样传进来。
//
// 为什么要有这个：远端 CI 只看得见库里的东西。历史事故形态是「半截入库」——
// src/mux/mux-handle-tool-events.js 声明的三个新注入键进了库，装配调用
// （src/bridge-stage-01b.js）和 scope（src/app-state.js）只在工作树里改了、没入库。
// 本机跑测试读的是工作树 → 绿；CI 读的是 HEAD → 红，一轮 CI 十几分钟才发现。
// 这条对账只看「文本层面声明 vs 装配」，工作树和 HEAD 都能跑，属于提交前就能判的那类。
import fs from 'node:fs';
import path from 'node:path';
import { grabCallArgs } from './split-shape.mjs';
import { cutFunction } from './bridge-source.mjs';

const KEY_RE = /^[A-Za-z_$][\w$]*$/;

// 模块里声明的注入键（顺序按出现位置，便于报错时对上代码）
export function declaredKeys(moduleSrc) {
  const out = [];
  const re = /^\s*const ([A-Za-z_$][\w$]*) = deps\.\1;/gm;
  let m = re.exec(moduleSrc);
  while (m) {
    out.push(m[1]);
    m = re.exec(moduleSrc);
  }
  return out;
}

// 源码里这个工厂被装配了几次、每次传了哪些键。
// 返回 { calls, keys }；calls 里任何一次不是纯「键: 值」形态就整体判为不可判（naive 拆参会把字符串里的逗号拆坏）。
export function passedKeys(allSrc, factory) {
  const calls = grabCallArgs(allSrc, factory).filter((c) => c.includes(':'));
  if (calls.length === 0) return { calls: 0, keys: [], judgeable: true };
  const items = calls
    .join(',')
    .split(',')
    .map((s) => s.trim().replace(/^\{/, '').trim())
    .filter(Boolean);
  const keys = [];
  for (const it of items) {
    const key = it.split(':')[0].trim();
    if (!KEY_RE.test(key)) return { calls: calls.length, keys: [], judgeable: false };
    keys.push(key);
  }
  return { calls: calls.length, keys, judgeable: true };
}

// files: [{ rel, text }]。返回不一致清单（空 = 全对得上）。
export function checkWiring(files) {
  const all = files.map((f) => f.text).join('\n');
  const out = [];
  for (const f of files) {
    const re = /export function (create[A-Za-z0-9_$]+)\(deps\)/g;
    let m = re.exec(f.text);
    while (m) {
      const factory = m[1];
      // 声明键必须按「函数体」取：同一文件里常常挂着好几个工厂，
      // 拿整个文件抽会把别人的键也算到这个工厂头上（会报一堆假的「多传」）。
      const body = cutFunction(f.text, factory) || '';
      const declared = [...new Set(declaredKeys(body))];
      if (declared.length > 0) {
        const { calls, keys, judgeable } = passedKeys(all, factory);
        if (calls > 0 && judgeable) {
          const passed = new Set(keys);
          const dec = new Set(declared);
          const missing = declared.filter((k) => !passed.has(k));
          const extra = [...passed].filter((k) => !dec.has(k));
          if (missing.length || extra.length) out.push({ file: f.rel, factory, missing, extra });
        }
      }
      m = re.exec(f.text);
    }
  }
  return out;
}

// 读目录：给测试和命令行共用
export function loadSrc(dir) {
  const files = [];
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.js') || ent.name.endsWith('.mjs')) {
        files.push({ rel: path.relative(dir, p).replace(/\\/g, '/'), text: fs.readFileSync(p, 'utf8') });
      }
    }
  };
  walk(dir);
  return files;
}
