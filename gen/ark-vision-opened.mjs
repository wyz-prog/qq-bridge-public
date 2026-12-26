const key = process.env.VOLC_ARK_API_KEY;
const models = ['doubao-seed-1.6-vision','doubao-seed-1.6-vision-250815','doubao-seed-2-1-lite-260915','doubao-seed-2-0-mini-260215','doubao-seed-1.8','doubao-seed-2-1-pro-260915'];
for (const model of models) {
  try {
    const r = await fetch('https://ark.cn-beijing.volces.com/api/v3/chat/completions',{
      method:'POST',headers:{'Content-Type':'application/json','Authorization':'Bearer '+key},
      body:JSON.stringify({model,messages:[{role:'user',content:'hi'}],max_tokens:5})
    });
    const t = await r.text();
    let code=''; try{const j=JSON.parse(t);code=(j.error?.code||'OK')+':'+(j.error?.message||'').slice(0,50)}catch{code='parseErr'}
    console.log((code.startsWith('OK')?'✅ ':'   ')+model,'|',r.status,code);
  } catch(e){console.log(model,'| ERR',e.message);}
}
