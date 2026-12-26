#!/usr/bin/env node
// 模型名窗口后缀补丁（幂等）
//
// 为什么有这个脚本：DSH 的模型选择器只显示 LlmModelInfo.name，没有第二个字段挂「上下文大小」。
// 静态供应商的名字写在 cordis.patch.yml（audit-model-names.mjs 管），但动态插件（Qoder/loomy/Router/
// 华为/灵犀/免费模型）的名字由插件代码自己拼，只带倍率不带窗口。11-20 手工补过一遍，
// 插件一升级（node_modules 被覆盖）就「上下文大小又没了」。所以收成脚本：升级后跑一次即可。
//
// 用法：node scripts/patch-model-window-names.mjs [--dry]
// 每处补丁带 marker，已补过自动跳过；结构变了（原串找不到）会报「需人工看」而不是乱改。
import fs from "node:fs";

const NM = "/home/user/.dsh/profiles/desktop/node_modules";
const dry = process.argv.includes("--dry");

const targets = [
  {
    name: "Qoder 模型名",
    file: `${NM}/@dmh2002/dsh-connect-qoder/lib/index.js`,
    marker: "winLabel",
    // 2026-12-16：上游把 modelDisplayName 改成 (info, now)，倍数改为 displayMultiplierOf(info, now)。
    old: 'function modelDisplayName(info, now = /* @__PURE__ */ new Date()) {\n\treturn `${info.displayName} · x${displayMultiplierOf(info, now).toFixed(2)}`;\n}',
    next: `function modelDisplayName(info, now = /* @__PURE__ */ new Date()) {
	// 本地补：名字里带上上下文窗口（2026-12-16 跟随上游：倍数改由 displayMultiplierOf(info, now) 决定）。
	const win = Number(info.contextWindow ?? info.maxInputTokens);
	const winLabel = Number.isFinite(win) && win > 0
		? (win >= 1e6 ? \`\${Math.round(win / 1e5) / 10}M\` : \`\${Math.round(win / 1000)}K\`).replace(".0M", "M")
		: "";
	return \`\${info.displayName} · \${winLabel ? \`\${winLabel} · \` : ""}x\${displayMultiplierOf(info, now).toFixed(2)}\`;
}`,
  },
  {
    name: "Router 组合名",
    file: `${NM}/dsh-router-core/lib/index.js`,
    marker: "winLabel",
    old: `			const w = router.comboContextWindow(c);
			return {
				id: c.name,
				...w !== void 0 ? { contextWindow: w } : {}
			};`,
    next: `			const w = router.comboContextWindow(c);
			// 本地补：组合名后带上窗口（如「loomy-glm · 1M」），选择器只显示 name。
			const winLabel = w !== void 0 && w > 0 ? (w >= 1e6 ? \`\${Math.round(w / 1e5) / 10}M\` : \`\${Math.round(w / 1000)}K\`).replace(".0M", "M") : "";
			return {
				id: c.name,
				...winLabel ? { name: \`\${c.name} · \${winLabel}\` } : {},
				...w !== void 0 ? { contextWindow: w } : {}
			};`,
  },
  {
    name: "免费模型 EAC 名字",
    file: `${NM}/dsh-our-free-model/src/catalog.js`,
    marker: "windowSuffix",
    old: "  return `${EAC_TAG} ${pretty}`\n}",
    next: `  // 本地补：窗口拼进名字（2026-11-20，选择器只显示 name）。
  return \`\${EAC_TAG} \${pretty}\${windowSuffix(eacCapabilitiesFor(base).contextWindow)}\`
}
function windowSuffix(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return ''
  return ' · ' + (n >= 1e6 ? \`\${Math.round(n / 1e5) / 10}\`.replace(/\\.0$/, '') + 'M' : \`\${Math.round(n / 1000)}K\`)
}`,
  },
  {
    name: "免费模型 Kilo 名字",
    file: `${NM}/dsh-our-free-model/src/catalog.js`,
    marker: "kiloWindow",
    old: "  return `${KILO_TAG} ${pretty}`\n}",
    next: `  // 本地补：窗口拼进名字（2026-11-20），数据缺失时不补。
  const kiloWindow = Number(row?.context_length ?? row?.top_provider?.context_length)
  return \`\${KILO_TAG} \${pretty}\${Number.isFinite(kiloWindow) && kiloWindow > 0 ? ' · ' + (kiloWindow >= 1e6 ? \`\${Math.round(kiloWindow / 1e5) / 10}\`.replace(/\\.0$/, '') + 'M' : \`\${Math.round(kiloWindow / 1000)}K\`) : ''}\`
}`,
  },
  {
    name: "免费模型 Kilo 缓存复活名字",
    file: `${NM}/dsh-our-free-model/src/catalog.js`,
    marker: "kiloReviveWin",
    old: "    name: typeof row.name === 'string' && row.name !== '' ? row.name : kiloDisplayName({ id: row.id }),",
    next: `    // 本地补：旧缓存里存的 name 可能没带窗口（补丁前的缓存），按 contextWindow 补一次。
    name: (() => {
      const kiloReviveWin = Number(row.contextWindow)
      const kiloReviveName = typeof row.name === 'string' && row.name !== '' ? row.name : kiloDisplayName({ id: row.id })
      const kiloReviveHas = / · \\d/.test(kiloReviveName)
      return kiloReviveHas || !Number.isFinite(kiloReviveWin) || kiloReviveWin <= 0
        ? kiloReviveName
        : kiloReviveName + ' · ' + (kiloReviveWin >= 1e6 ? \`\${Math.round(kiloReviveWin / 1e5) / 10}\`.replace(/\\.0$/, '') + 'M' : \`\${Math.round(kiloReviveWin / 1000)}K\`)
    })(),`,
  },
  {
    name: "灵犀 模型名",
    file: `${NM}/dsh-connect-lingxi/lib/index.js`,
    marker: "catalogWin",
    old: 'function catalogName(model) {\n\treturn model.multiplier === "" ? model.name : `${model.name} · ${model.multiplier}`;\n}',
    next: `function catalogName(model) {
	// 本地补：窗口拼进名字（2026-11-20，选择器只显示 name）。
	const catalogWin = Number(model.contextWindow);
	const winLabel = Number.isFinite(catalogWin) && catalogWin > 0
		? (catalogWin >= 1e6 ? \`\${Math.round(catalogWin / 1e5) / 10}\`.replace(/\\.0$/, "") + "M" : \`\${Math.round(catalogWin / 1000)}K\`)
		: "";
	const base = model.multiplier === "" ? model.name : \`\${model.name} · \${model.multiplier}\`;
	return winLabel ? \`\${base} · \${winLabel}\` : base;
}`,
  },
  {
    name: "华为(codearts/officeace) 模型名",
    file: `${NM}/dsh-huawei-connect/lib/adapter.mjs`,
    marker: "huaweiWin",
    old: "    name: model.name || model.id,",
    next: `    // 本地补：窗口拼进名字（2026-11-20，选择器只显示 name）。
    name: (model.name || model.id) + (() => {
      const huaweiWin = Number(contextWindow)
      return Number.isFinite(huaweiWin) && huaweiWin > 0
        ? ' · ' + (huaweiWin >= 1e6 ? \`\${Math.round(huaweiWin / 1e5) / 10}\`.replace(/\\.0$/, '') + 'M' : \`\${Math.round(huaweiWin / 1000)}K\`)
        : ''
    })(),`,
  },
];

let changed = 0;
for (const t of targets) {
  if (!fs.existsSync(t.file)) {
    console.log(`[skip] ${t.name}：文件不存在 ${t.file}`);
    continue;
  }
  const text = fs.readFileSync(t.file, "utf8");
  if (text.includes(t.marker)) {
    console.log(`[ok]   ${t.name}：已补过`);
    continue;
  }
  const times = text.split(t.old).length - 1;
  if (times !== 1) {
    console.log(`[warn] ${t.name}：原串出现 ${times} 次（应为 1），结构可能变了，需人工看`);
    continue;
  }
  if (dry) {
    console.log(`[dry]  ${t.name}：将替换`);
    continue;
  }
  fs.writeFileSync(t.file, text.replace(t.old, t.next), "utf8");
  changed++;
  console.log(`[fix]  ${t.name}：已补窗口后缀`);
}
// ── 官方档覆盖段守卫 ──────────────────────────────────────────────
// 风险：profile 里的 modelOverrides 段是按插件 id 合并进内置插件的；升级若改了 id，
// 这段会变成「多挂一个插件」→ 启动报配置错误。守卫每次拉起前核对内置 dsh-base 的
// cordis.patch.yml 是否仍声明该 id：不在就把整段自动注释（DSH 干净启动），id 回来了再还原。
const YML = "/home/user/.dsh/profiles/desktop/cordis.patch.yml";
const ASAR = "D:/DSH-Desktop/resources/app.asar";
const BASE_YML_PATH = ["dsh", "node_modules", "@deepseek-ai", "dsh-base", "cordis.patch.yml"];
const GUARD_BEGIN = "# [mw-official:begin]";
const GUARD_END = "# [mw-official:end]";
// 规范块体：id 与 name 不再写死——升级改了 id 或包名时，按内置条目自动改写。
function officialBlock(id, nameRaw) {
  return `# 官方账号两档显示名带窗口（2026-11-20）：选择器只渲染 model.name。
# 走插件自带 modelOverrides（配置层，升级不丢；只覆盖 name，窗口/能力仍继承官方列表）。
- id: ${id}
  name: ${nameRaw}
  config:
    modelOverrides:
      deepseek-flash:
        name: DeepSeek-V4.1-Flash · 1M
      deepseek-v4-pro:
        name: DeepSeek-V4-Pro · 1M
`;
}

// 只读 asar 头部 + 单个小文件，不整包读 200MB
function readAsarEntry(parts) {
  let fd;
  try {
    fd = fs.openSync(ASAR, "r");
    const head = Buffer.alloc(8);
    fs.readSync(fd, head, 0, 8, 0);
    const headerSize = head.readUInt32LE(4);
    const headerBuf = Buffer.alloc(headerSize);
    fs.readSync(fd, headerBuf, 0, headerSize, 8);
    const jsonLen = headerBuf.readUInt32LE(4);
    const header = JSON.parse(headerBuf.subarray(8, 8 + jsonLen).toString("utf8"));
    let node = header;
    for (const p of parts) node = node?.files?.[p];
    if (!node || node.files) return null;
    const buf = Buffer.alloc(Number(node.size));
    fs.readSync(fd, buf, 0, buf.length, 8 + headerSize + Number(node.offset));
    return buf.toString("utf8");
  } catch {
    return null; // 读不到 = 不知道，保持现状，不乱改
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch {} }
  }
}

// 在内置 dsh-base 配置里按特征找账号插件：id 和包名都可能被升级改掉，不认死值。
function findAccountPlugin(baseYml) {
  const loose = [];
  for (const b of baseYml.split(/\r?\n(?=\s*-\s*id:)/)) {
    const id = b.match(/^\s*-\s*id:\s*(\S+)/)?.[1];
    const nameRaw = b.match(/\n\s*name:\s*(.+)/)?.[1]?.trim();
    if (!id || !nameRaw) continue;
    const pkg = nameRaw.replace(/^['"]|['"]$/g, "");
    const hit = { id, nameRaw, pkg };
    if (/dsh-llm-deepseek-account$/.test(pkg)) return hit; // 精确：官方账号 LLM 插件
    if (/deepseek/i.test(pkg) && /account/i.test(pkg) && /llm/i.test(pkg)) loose.push(hit);
  }
  return loose[0] ?? null;
}

function blockIdFromRegion(region) {
  const m = region.match(/^(?:# )?- id: (\S+)/m);
  return m ? m[1] : "llm-deepseek-account";
}

function guardOfficialBlock() {
  if (!fs.existsSync(YML)) return console.log("[warn] 官方档覆盖段：profile 配置不存在");
  const text = fs.readFileSync(YML, "utf8");
  const begin = text.indexOf(GUARD_BEGIN);
  const end = text.indexOf(GUARD_END);
  if (begin < 0 || end < begin) return console.log("[warn] 官方档覆盖段：找不到标记，跳过守卫");
  const blockStart = text.indexOf("\n", begin) + 1;
  const region = text.slice(blockStart, end);
  const baseYml = readAsarEntry(BASE_YML_PATH);
  if (baseYml === null) return console.log("[skip] 官方档覆盖段：读不到内置 asar，保持现状");

  const found = findAccountPlugin(baseYml);
  let reason = "";
  if (!found) {
    reason = "内置账号插件条目已不存在";
  } else {
    const js = readAsarEntry(["dsh", "node_modules", ...found.pkg.split("/"), "lib", "index.js"]);
    if (js === null || !js.includes("modelOverrides")) reason = `无法确认 ${found.pkg} 仍支持 modelOverrides`;
  }
  const id = found ? found.id : blockIdFromRegion(region);
  const active = officialBlock(id, found ? found.nameRaw : "'@deepseek-ai/dsh-llm-deepseek-account'");
  const wanted = reason ? active.split("\n").map((l) => (l ? "# " + l : l)).join("\n") : active;
  if (region.replace(/\r\n/g, "\n") === wanted) {
    return console.log(`[ok]   官方档覆盖段：${reason ? `已注释（${reason}）` : `生效中（id=${id}）`}`);
  }
  if (dry) return console.log(`[dry]  官方档覆盖段：${reason ? "将注释" : `将启用（id=${id}）`}`);
  fs.writeFileSync(YML, text.slice(0, blockStart) + wanted + text.slice(end), "utf8");
  console.log(`[fix]  官方档覆盖段：${reason ? `已注释（${reason}）` : `已按当前 id 重写（id=${id}）`}`);
}
guardOfficialBlock();

console.log(changed ? `完成：改了 ${changed} 处；重启 DSH 生效` : "无需改动");
