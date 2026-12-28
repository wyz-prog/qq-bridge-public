#!/usr/bin/env node
// reapply-qoder-salt-patch.mjs — DSH 插件升级后，重新把「每账号独立 installSalt」补丁打回去。
//
// dsh-connect-qoder 升级会覆盖 lib/host-heartbeat-*.js 里的手工 patch。
// 本脚本幂等：检测补丁是否还在，不在则重新注入并按凭证查账号配置的 salt。
// 账号配置里的 installSalt 不受插件升级影响（在 ~/.dsh/，独立文件）。

import fs from 'node:fs';
import path from 'node:path';

const PLUG_DIR = '/home/user/.dsh/profiles/desktop/node_modules/@dmh2002/dsh-connect-qoder/lib';
const MARK = 'this.credentialSalt(credential)';

const hostFile = fs.readdirSync(PLUG_DIR).find((f) => /^host-heartbeat-.*\.js$/.test(f));
if (!hostFile) { console.error('未找到 host-heartbeat-*.js，插件目录结构可能变了'); process.exit(2); }
const p = path.join(PLUG_DIR, hostFile);
let src = fs.readFileSync(p, 'utf8');

if (src.includes(MARK)) {
  console.log('补丁已在位，无需重放（幂等）');
  process.exit(0);
}

const OLD = 'async exchangeJobToken(credential) {\n\t\tconst fingerprint = deriveFingerprint("", credential, this.installSalt);';
const NEEDLE_OK = src.includes(OLD);
if (!NEEDLE_OK) {
  console.error('未找到原始 exchangeJobToken 调用签名——插件版本可能大改，需人工核对 patch 点');
  process.exit(3);
}

const NEW = `/**
	* 按凭证查该账号自己的 installSalt（每账号独立指纹隔离）。
	* 账号配置 ~/.dsh/.qoder-accounts.cn.json 的 accounts[].installSalt 优先；
	* 未配置时回退实例 installSalt，保持原行为向后兼容。只读、实例级缓存。
	*/
	credentialSalt(credential) {
		if (this._saltCache === void 0) this._saltCache = /* @__PURE__ */ new Map();
		if (this._saltCache.has(credential)) return this._saltCache.get(credential);
		let salt = this.installSalt;
		try {
			const home = resolveDshHome();
			const cfgPath = join(home, ".qoder-accounts.cn.json");
			if (existsSync(cfgPath)) {
				const doc = JSON.parse(readFileSync(cfgPath, "utf8"));
				const hit = doc.accounts?.find((a) => a.id === credential || a.pat === credential);
				if (hit && typeof hit.installSalt === "string" && hit.installSalt !== "") salt = hit.installSalt;
			}
		} catch {}
		this._saltCache.set(credential, salt);
		return salt;
	}
	async exchangeJobToken(credential) {
		const fingerprint = deriveFingerprint("", credential, this.credentialSalt(credential));`;

src = src.replace(OLD, NEW);
fs.writeFileSync(p, src, 'utf8');
console.log('补丁已重新打到', hostFile);
