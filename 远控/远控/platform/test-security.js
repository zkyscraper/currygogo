const WebSocket=require('ws');const base='http://127.0.0.1:8687';
(async()=>{
 const bad=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'wrong'})});
 console.log('bad login',bad.status);
 const no=await fetch(base+'/api/bootstrap');console.log('no auth bootstrap',no.status);
 const login=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'member',password:'member123'})});
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const create=await fetch(base+'/api/users',{method:'POST',headers:{Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({username:'x'+Date.now(),password:'abcdef',name:'X'})});
 console.log('member create user',create.status);
 await new Promise((resolve)=>{
  const ws=new WebSocket('ws://127.0.0.1:8687/ws/agent');
  ws.on('open',()=>ws.send(JSON.stringify({type:'register',joinKey:'bad',nodeId:'bad',name:'bad'})));
  ws.on('close',(code)=>{console.log('bad join key close',code);resolve();});
  ws.on('error',()=>{});
  setTimeout(()=>{try{ws.terminate()}catch(e){};resolve();},3000);
 });
})();
