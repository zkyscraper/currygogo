const fs=require('fs'),path=require('path');const {chromium}=require('playwright-core');
const exe='C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
(async()=>{
 const b=await chromium.launch({executablePath:exe,headless:true});
 const p=await b.newPage({viewport:{width:1440,height:1000}});
 const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
 await p.goto('http://127.0.0.1:8687/',{waitUntil:'networkidle'});
 await p.screenshot({path:'platform/data/login.png'});
 await p.fill('#loginUser','admin');await p.fill('#loginPass','admin123');await p.click('#loginBtn');
 await p.waitForSelector('#app:not([hidden])',{timeout:10000});await p.waitForTimeout(1200);
 await p.screenshot({path:'platform/data/chat.png'});
 console.log('title',await p.title());
 console.log('rooms',await p.locator('.room-item').count(),'messages',await p.locator('.message').count());
 await p.click('.nav-item[data-view="board"]');await p.waitForTimeout(500);await p.screenshot({path:'platform/data/board.png'});
 await p.click('.nav-item[data-view="nodes"]');await p.waitForTimeout(500);await p.screenshot({path:'platform/data/nodes.png'});
 await p.click('.nav-item[data-view="chat"]');await p.waitForTimeout(400);
 const card=await p.locator('.task-card').first(); if(await card.count()){await card.click();await p.waitForTimeout(600);await p.screenshot({path:'platform/data/drawer.png'});}
 console.log('errors',errs);
 await b.close();
})();
