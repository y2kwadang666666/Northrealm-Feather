import http from 'node:http';

async function askModel(model, msg) {
  return new Promise((res) => {
    const body = JSON.stringify({ model, messages:[{role:'user',content:msg}], stream:false, options:{temperature:0,num_ctx:8192} });
    const req = http.request({hostname:'127.0.0.1',port:11434,path:'/api/chat',method:'POST',headers:{'Content-Type':'application/json','Content-Length':Buffer.byteLength(body)}}, r => {
      let d=''; r.on('data',c=>d+=c); r.on('end',()=>{try{res(JSON.parse(d))}catch(e){res({raw:d.slice(0,200)})}});
    });
    req.write(body); req.end();
  });
}

(async () => {
  const modelQ8 = 'SparkLLM/Spark-X2.6-4B:q8_0';

  // Test C: same as A but with review format
  const t1 = await askModel(modelQ8,
    'Your task: review this code for bugs. Do NOT reimplement. Report real issues only.\n\nfunction countItems(items, filter) {\n  let count = 0;\n  for (let i = 0; i < items.length; i++) {\n    if (!filter || filter(items[i])) count++;\n  }\n  return count;\n}\n\nIs this function correct? Any bugs?');
  console.log('=== REV (review) ===');
  console.log(t1.message?.content || '(null)');
  console.log('tool_calls:', t1.message?.tool_calls?.map(tc=>tc.function?.name).join(',') || '(none)');
  console.log('eval:', t1.eval_count, '| time:', (t1.total_duration/1e9).toFixed(1), 's');

  // Test D: 1.7B vs 4B review pair
  console.log('\n=== 1.7B DEV+4B REV ===');
  const devQ8 = 'SparkLLM/Spark-X2.6-1.7B:q8_0';
  const d1 = await askModel(devQ8,
    'Create function countItems(items, filter) returning count of items matching filter. Brevity.');
  console.log('1.7B:', d1.message?.content || '(null)');
  const r1 = await askModel(modelQ8,
    'Review this function (no rewrite). Correct? Any bugs?\n\n' + (d1.message?.content||'').slice(0,300));
  console.log('4B review:', r1.message?.content || '(null)');
})();