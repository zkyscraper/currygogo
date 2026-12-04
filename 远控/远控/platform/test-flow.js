const base='http://127.0.0.1:8687';
(async()=>{
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'admin123'})});
 console.log('login',login.status);
 const cookie=login.headers.get('set-cookie'); console.log('cookie?',!!cookie);
 const h={Cookie:cookie.split(';')[0]};
 const boot=await (await fetch(base+'/api/bootstrap',{headers:h})).json();
 console.log('bootstrap',boot.rooms.length,boot.nodes.length,boot.tasks.length,boot.user.name);
 const post=await fetch(base+'/api/rooms/room_general/messages',{method:'POST',headers:{...h,'Content-Type':'application/json'},body:JSON.stringify({text:'@小模 把角色导出 FBX 并渲染三视图'})});
 const r=await post.json(); console.log('message',post.status,r.task&&r.task.id,r.message&&r.message.id);
 await new Promise(r=>setTimeout(r,6000));
 const tasks=await (await fetch(base+'/api/tasks',{headers:h})).json();
 console.log('tasks',tasks.tasks.length, tasks.tasks.map(t=>({title:t.title,status:t.status,progress:t.progress,artifacts:t.artifacts.length})));
 const task=tasks.tasks[0];
 if(task&&task.artifacts[0]){
   const art=await fetch(base+task.artifacts[0].url,{headers:h});
   const text=await art.text(); console.log('artifact',art.status,text.length,text.includes(task.title));
 }
})();
