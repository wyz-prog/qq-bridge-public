#!/usr/bin/env node
// 改 profile 配置后的重启前自检（只读）：确认 cordis.patch.yml 结构没被写坏、注入块还在。
// 用法：node scripts/check-profile-yaml.mjs [--file=<profile>/cordis.patch.yml] [--expect=工程红线]
//
// 为什么这么写：
//   · js-yaml 5.5 没有 Type 构造器，没法注册 !!js 自定义标签，所以先剥掉 `!!js ` 前缀再解析，
//     只验结构（缩进/层级/块标量边界），不验 js 表达式本身。
//   · 只打印计数与布尔，不打印配置值正文。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const opts = Object.fromEntries(
    args.map((a) => {
        const m = a.match(/^--([^=]+)=(.*)$/);
        return m ? [m[1], m[2]] : [a.replace(/^--/, ''), true];
    })
);
// 默认路径按本机用户目录推，不写死绝对路径（写死会在别的机器上失效，也会把用户名随镜像公开）
const PROFILE_DIR = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'profiles', 'desktop');
const file = opts.file || path.join(PROFILE_DIR, 'cordis.patch.yml');
const expect = typeof opts.expect === 'string' ? opts.expect : null;

const require = createRequire(path.join(PROFILE_DIR, 'noop.js'));
let yaml;
try {
    yaml = require('js-yaml');
} catch {
    console.log('[check] 跳过：profile 里没有 js-yaml，无法解析');
    process.exit(2);
}

const raw = fs.readFileSync(file, 'utf8');
let doc;
try {
    doc = yaml.load(raw.replace(/!!js\s+/g, ''), { schema: yaml.DEFAULT_SCHEMA });
} catch (e) {
    console.log('[check] YAML 结构解析失败 ->', e.message.split('\n')[0]);
    process.exit(1);
}

const hits = [];
(function walk(node) {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === 'object') {
        if (node.id === 'system-prompt' && node.config && typeof node.config.personaSuffix === 'string') {
            hits.push(node.config.personaSuffix);
        }
        for (const k of Object.keys(node)) walk(node[k]);
    }
})(doc);

console.log('[check] 结构解析 OK；system-prompt 命中', hits.length, '条');
for (const s of hits) {
    console.log('[check] personaSuffix 字符', s.length, '行', s.split('\n').filter((x) => x.trim()).length,
        expect ? `含「${expect}」=${s.includes(expect)}` : '');
}
if (expect && hits.length && !hits.some((s) => s.includes(expect))) {
    console.log('[check] FAIL：期望的注入块不在 personaSuffix 里');
    process.exit(1);
}
process.exit(0);
