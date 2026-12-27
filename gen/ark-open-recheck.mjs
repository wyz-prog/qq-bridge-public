const key = process.env.VOLC_ARK_API_KEY;
const names = ['doubao-seed-2-1-pro-260915','doubao-seed-2.1-pro','doubao-seed-2-1-pro','doubao-seed-2-1-lite-260915','deepseek-v4-flash'];
for (const model of names) {
  try {
    const r = await fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions',{
      method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
      body:JSON.stringify({model,messages:[{role:'user',content:'hi'}],max_tokens:5})
    });
    const t = await r.text(); let code;
    try { const j=JSON.parse(t); code=(j.error?.code||'OK')+':'+(j.error?.message||'').slice(0,60); } catch { code='parseErr:'+t.slice(0,40); }
    console.log((code.startsWith('OK')?'✅ ':'   ')+model,'|',r.status,code);
  } catch(e) { console.log(model,'| ERR',e.message); }
}
