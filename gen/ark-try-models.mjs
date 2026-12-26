import fs from 'fs';
const img = 'D:/qq-bridge/state/agents/media-cache/3dcee3cffa9ccb5d351f8c670a469096.jpg';
const b64 = fs.readFileSync(img).toString('base64');
const models = ['doubao-seed-2-1-pro-260628','doubao-seed-2-1-lite-260915','doubao-seed-2-1-turbo-260628','doubao-seed-2-0-pro-260215','doubao-seed-2-0-lite-260428','doubao-seed-1.8','doubao-smart-router-250928'];
const key = process.env.VOLC_ARK_API_KEY;
for (const model of models) {
  const t0 = Date.now();
  try {
    const res = await fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + key },
      body: JSON.stringify({ model, messages: [{ role:'user', content:[
        {type:'image_url', image_url:{url:'data:image/jpeg;base64,'+b64}},
        {type:'text', text:'这张图里是什么？一句话描述。'}
      ]}], max_tokens: 120 })
    });
    const text = await res.text();
    let out;
    try { const j=JSON.parse(text); out = j.choices?.[0]?.message?.content || j.error?.code+':'+j.error?.message?.slice(0,60); }
    catch { out = text.slice(0,80); }
    console.log(model, '| HTTP='+res.status+' '+((Date.now()-t0)/1000).toFixed(1)+'s |', out);
  } catch(e) { console.log(model, '| ERR', e.message); }
}
