const base='http://127.0.0.1:8687';
const login=async(p)=>{const r=await fetch(base+'/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:p})});return {s:r.status,c:r.headers.get('set-cookie')}};
(async()=>{
 let a=await login('admin123'); console.log('old login',a.s);
 let r=await fetch(base+'/api/me/password',{method:'POST',headers:{Cookie:a.c.split(';')[0],'Content-Type':'application/json'},body:JSON.stringify({currentPassword:'admin123',newPassword:'Admin12345'})}); console.log('change1',r.status);
 let b=await login('Admin12345'); console.log('new login',b.s);
 let r2=await fetch(base+'/api/me/password',{method:'POST',headers:{Cookie:b.c.split(';')[0],'Content-Type':'application/json'},body:JSON.stringify({currentPassword:'Admin12345',newPassword:'admin123'})}); console.log('change back',r2.status);
})();
