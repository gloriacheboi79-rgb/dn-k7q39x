const C="dayone-app-v2";const FILES=["./","index.html","manifest.webmanifest","icon-192.png","icon-512.png","apple-touch-icon.png"];
self.addEventListener("install",e=>{e.waitUntil(caches.open(C).then(c=>c.addAll(FILES)).then(()=>self.skipWaiting()))});
self.addEventListener("activate",e=>{e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C).map(x=>caches.delete(x)))).then(()=>self.clients.claim()))});
self.addEventListener("fetch",e=>{const r=e.request;if(r.method!=="GET"||new URL(r.url).origin!==location.origin)return;
e.respondWith(fetch(r).then(res=>{const cp=res.clone();caches.open(C).then(c=>c.put(r,cp));return res}).catch(()=>caches.match(r).then(m=>m||caches.match("index.html"))))});
self.addEventListener("push",e=>{let d={};try{d=e.data?e.data.json():{}}catch(x){d={title:"DAY ONE",body:e.data?e.data.text():""}}
const p=[self.registration.showNotification(d.title||"DAY ONE",{body:d.body||"",tag:d.tag||undefined,data:{url:d.url||"./"},icon:"icon-192.png",badge:"icon-192.png"})];
try{if(typeof d.badge==="number"&&self.navigator&&self.navigator.setAppBadge)p.push((d.badge?self.navigator.setAppBadge(d.badge):self.navigator.clearAppBadge()).catch(()=>{}))}catch(x){}
e.waitUntil(Promise.all(p))});
self.addEventListener("notificationclick",e=>{e.notification.close();const u=(e.notification.data&&e.notification.data.url)||"./";
e.waitUntil(self.clients.matchAll({type:"window",includeUncontrolled:true}).then(cs=>{for(const c of cs){c.postMessage({go:u});if("focus" in c)return c.focus()}return self.clients.openWindow(u)}))});
