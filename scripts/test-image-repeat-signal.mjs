// 同图复读的风险信号：重复图片描述计数（按画面指纹聚类，不靠字面）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { repeatedImageView } from '../src/viewed-image-memory-lib.js';
import { imagePHash } from '../src/image-identity.js';

let pass = 0;
let fail = 0;
const ok = (n, c, e = '') => { if (c) { pass += 1; console.log(`✓ ${n}`); } else { fail += 1; console.log(`✗ ${n} ${e}`); } };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'imgrep-'));
const file = path.join(dir, 'viewed.jsonl');
const write = (rows) => fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

// 造两张「同一张图」的指纹：同一画面放大一点点，dHash 距离很小
const baseBuf = Buffer.alloc(64 * 64 * 3);
for (let i = 0; i < baseBuf.length; i += 1) baseBuf[i] = (i * 37) % 256;
const phA = imagePHash(baseBuf, 64, 64);

const now = Date.now();
write([
  { id: 'v1', ts: now - 30000, key: 'private:o', img: 'aaa', ph: phA, theme: '表情包·简笔画小人' },
  { id: 'v2', ts: now - 20000, key: 'private:o', img: 'bbb', ph: phA, theme: '表情包·简笔画小人' },
  { id: 'v3', ts: now - 10000, key: 'private:o', img: 'ccc', ph: phA, theme: '表情包·简笔画小人' },
  { id: 'v4', ts: now - 5000, key: 'private:o', img: 'ddd', ph: '0123456789abcdef', theme: '另一张' }
]);

const rep = repeatedImageView({ key: 'private:o', file });
ok('同一张图讲 3 次被认出', !!rep && rep.count === 3, JSON.stringify(rep));
ok('不同图不混进来', !!rep && rep.count !== 4);
ok('主题带得出来（写提示用）', !!rep && String(rep.theme).includes('表情包'));

// 只看最近窗口：把同图记录推到 7 小时前 → 不算
write([
  { id: 'o1', ts: now - 7 * 3600 * 1000, key: 'private:o', img: 'aaa', ph: phA },
  { id: 'o2', ts: now - 7 * 3600 * 1000, key: 'private:o', img: 'bbb', ph: phA }
]);
ok('超出 6 小时窗口不算', repeatedImageView({ key: 'private:o', file }) === null);

// 只出现一次不算
write([{ id: 's1', ts: now, key: 'private:o', img: 'aaa', ph: phA }]);
ok('只讲一次不算', repeatedImageView({ key: 'private:o', file }) === null);

// key 隔离：别人的图不算她自己的复读
write([
  { id: 'k1', ts: now, key: 'group:1', img: 'aaa', ph: phA },
  { id: 'k2', ts: now, key: 'group:1', img: 'bbb', ph: phA }
]);
ok('按会话隔离', repeatedImageView({ key: 'private:o', file }) === null);

// 老记录（没有 img/ph）不能凭空凑成一堆
write([
  { id: 'old1', ts: now, key: 'private:o', hash: 'h1', theme: 'a' },
  { id: 'old2', ts: now, key: 'private:o', hash: 'h2', theme: 'b' },
  { id: 'old3', ts: now, key: 'private:o', hash: 'h3', theme: 'c' }
]);
ok('无身份的旧记录不算同图', repeatedImageView({ key: 'private:o', file }) === null);

// 文件不存在不炸
ok('缺文件返回 null', repeatedImageView({ key: 'private:o', file: path.join(dir, 'nope.jsonl') }) === null);

// 真实账本跑一遍（今天确实反复描述过那张小图）
try {
  const real = repeatedImageView({ key: 'private:<qq-id>' });
  console.log('   真实账本命中：', real ? `同图 ${real.count} 遍` : '(无，可能还没记到第 2 次)');
  ok('真实账本可读', true);
} catch (e) {
  ok('真实账本可读', false, e.message);
}

fs.rmSync(dir, { recursive: true, force: true });
console.log(`\n同图复读信号：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);