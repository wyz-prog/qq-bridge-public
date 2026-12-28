// 验证画面指纹：同一张图放大 40 倍 / 重新编码后仍判为同一张，不同图判为不同
import { createCanvas } from '@napi-rs/canvas';
import { imagePHash, hashDistance } from 'file:///D:/qq-bridge/src/image-identity.js';

function drawPattern(size, variant) {
  const c = createCanvas(size, size);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, size, size);
  g.fillStyle = '#111';
  const u = size / 8;
  if (variant === 0) {
    g.fillRect(u, u, u * 2, u * 2);       // 左上块
    g.fillRect(u * 5, u * 4, u * 2, u * 3); // 右下竖条
    g.beginPath(); g.arc(u * 4.5, u * 3, u, 0, Math.PI * 2); g.fill();
  } else {
    g.fillRect(u * 3, u * 3, u * 3, u);   // 中间横条
    g.fillRect(u, u * 6, u * 6, u);       // 底部横条
  }
  return c.toBuffer('image/png');
}

const small = drawPattern(48, 0).toString('base64');
const big = drawPattern(2048, 0).toString('base64');
const other = drawPattern(48, 1).toString('base64');
const smallJpg = drawPattern(48, 0); // 同一张图再走一次编码
const reencoded = (await import('@napi-rs/canvas')).createCanvas(48, 48);
{
  const { loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(smallJpg);
  const g = reencoded.getContext('2d');
  g.drawImage(img, 0, 0);
}
const reBase64 = reencoded.toBuffer('image/jpeg', 85).toString('base64');

const h1 = await imagePHash(small);
const h2 = await imagePHash(big);
const h3 = await imagePHash(other);
const h4 = await imagePHash(reBase64);
console.log('48×48   :', h1);
console.log('2048×   :', h2, '距离', hashDistance(h1, h2));
console.log('JPEG 重编:', h4, '距离', hashDistance(h1, h4));
console.log('另一张图 :', h3, '距离', hashDistance(h1, h3));
console.log('结论：放大≤8 →', hashDistance(h1, h2) <= 8, '；重编码≤8 →', hashDistance(h1, h4) <= 8, '；不同图>8 →', hashDistance(h1, h3) > 8);