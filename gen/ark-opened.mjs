import fs from 'fs';
const d = JSON.parse(fs.readFileSync('/home/user/AppData/Local/Temp/ark-models.json','utf8'));
const key = process.env.VOLC_ARK_API_KEY;
const models = (d.data||[]).filter(m=>/doubao|deepseek|qwen|kimi|glm/i.test(m.id||'') && !/embedding|seedance|seedream|3d|audio|translation/i.test(m.id||''));
console.log('候选数:', models.length);
for (const m of models.slice(0,15)) {
  const r = await fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions',{
    method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
    body:JSON.stringify({model:m.id,messages:[{role:'user',content:'hi'}],max_tokens:5})
  });
  const t = await r.text();
  let code=''; try{const j=JSON.parse(t);code=j.error?.code||'OK'}catch{code='parseErr'}
  console.log((code==='OK'?'✅ ':'   ')+m.id,'|',r.status,code);
}
