import fs from 'fs';
const img = 'D:/qq-bridge/state/agents/media-cache/3dcee3cffa9ccb5d351f8c670a469096.jpg';
const b64 = fs.readFileSync(img).toString('base64');
const key = process.env.VOLC_ARK_API_KEY;
const t0 = Date.now();
const res = await fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
  body: JSON.stringify({
    model: 'doubao-seed-2-1-lite-260915',
    messages: [{ role: 'user', content: [
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + b64 } },
      { type: 'text', text: '这张图里是什么？详细描述画面主体、颜色、场景。' }
    ]}],
    max_tokens: 300
  })
});
const text = await res.text();
console.log('HTTP=' + res.status + ' 耗时=' + ((Date.now()-t0)/1000).toFixed(1) + 's');
try {
  const j = JSON.parse(text);
  const c = j.choices?.[0]?.message?.content;
  console.log('回答:', typeof c === 'string' ? c : JSON.stringify(c).slice(0, 600));
  console.log('usage:', JSON.stringify(j.usage||{}));
} catch { console.log('原始:', text.slice(0, 400)); }
