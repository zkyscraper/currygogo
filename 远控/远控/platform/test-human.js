const base='http://127.0.0.1:8687';
async function login(u,p){const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:u,password:p})});return r.headers.get('set-cookie').split(';')[0]}
(async()=>{
 let cookie=await login('admin','admin123');let h={Cookie:cookie,'Content-Type':'application/json'};
 let r=await fetch(base+'/api/tasks',{method:'POST',headers:h,body:JSON.stringify({title:'人工任务：确认交付清单',description:'分配给协作成员',roomId:'room_general',assigneeType:'human',assigneeId:'user_member',dueAt:new Date(Date.now()+86400000).toISOString()})});
 let j=await r.json();console.log('human task',r.status,j.task.status,j.task.assigneeName,j.task.dueAt);
 let mid=j.task.id;
 let mcookie=await login('member','member123');let mh={Cookie:mcookie,'Content-Type':'application/json'};
 let u=await fetch(base+'/api/tasks/'+mid,{method:'PATCH',headers:mh,body:JSON.stringify({status:'done'})});
 console.log('member done',u.status,(await u.json()).task.status);
 let n=await fetch(base+'/api/users',{method:'POST',headers:h,body:JSON.stringify({username:'qa_user',password:'qa123456',name:'QA 成员',role:'member'})});
 console.log('create user',n.status,(await n.json()).user?.name);
})();
