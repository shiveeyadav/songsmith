const http=require('http');let last={};
http.createServer((q,r)=>{let b='';q.on('data',c=>b+=c);q.on('end',()=>{const u=q.url;const f=Object.fromEntries(new URLSearchParams(b));r.setHeader('Content-Type','application/json');
 if(q.method==='POST'&&u==='/checkout/sessions'){last=f;return r.end(JSON.stringify({id:'cs_test1',url:'http://localhost:3966/plans?paid=cs_test1'}));}
 if(u.startsWith('/checkout/sessions/cs_test1'))return r.end(JSON.stringify({status:'complete',customer:'cus_1',metadata:{user:last['metadata[user]'],plan:last['metadata[plan]']},subscription:{id:'sub_1',status:'active',items:{data:[{current_period_end:Math.floor(Date.now()/1000)+30*86400}]}}}));
 if(u==='/billing_portal/configurations'){global.cfg='bpc_1';return r.end(JSON.stringify({id:'bpc_1'}));}
 if(u==='/billing_portal/sessions'){if(!f.configuration){r.statusCode=400;return r.end(JSON.stringify({error:{message:'No configuration provided and your test mode default configuration has not been created.'}}));}return r.end(JSON.stringify({url:'http://localhost:3966/plans'}));}
 r.statusCode=404;r.end('{"error":{"message":"nope"}}');});}).listen(4999);
