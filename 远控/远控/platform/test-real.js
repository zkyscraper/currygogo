const base='http://127.0.0.1:8687';
(async()=>{
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'admin123'})});
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const h={Cookie:cookie,'Content-Type':'application/json'};
 const nodes=await (await fetch(base+'/api/nodes',{headers:h})).json();
 console.log('nodes',nodes.nodes.map(n=>[n.id,n.name,n.status]));
 const r=await fetch(base+'/api/tasks',{method:'POST',headers:h,body:JSON.stringify({title:'真实节点：生成执行摘要',description:'验证 command agent 与 demo-runner',roomId:'room_general',targetNodeId:'node-real-01',requiredCapabilities:['blender'],priority:'high'})});
 console.log('create',r.status);
 await new Promise(x=>setTimeout(x,6000));
 const tasks=await (await fetch(base+'/api/tasks',{headers:h})).json();
 console.log(tasks.tasks.slice(0,3).map(t=>({title:t.title,status:t.status,assignee:t.assigneeName,artifacts:t.artifacts.map(a=>a.name)})));
})();
