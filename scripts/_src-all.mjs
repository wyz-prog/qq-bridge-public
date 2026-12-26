// 把 src/*.js 全部内容拼成一份，供「生产接线静态核对」使用。
//
// 背景：2026-12 起 bridge.js 持续拆模块（console-routes-* / social-* / memory-* / message-segments …），
// 测试里 readFileSync('src/bridge.js') 再 includes('某个函数名') 的核对会成批断掉——
// 但接线本身还在，只是搬了家。断掉的是核对，不是生产代码。
//
// 接线核对的原意是「生产代码里存在这行接线」，所以扫全 src 才符合原意，
// 也不会随下一次拆分再断。要精确定位到某文件时，另用 anchor 机制（path::符号），不要在这里加特例。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { listSrcFiles } from './lib/src-files.mjs';

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

export function readAllSrc() {
  return listSrcFiles(SRC)
    .filter((p) => p.endsWith('.js'))
    .map((p) => fs.readFileSync(p, 'utf8'))
    .join('\n');
}
