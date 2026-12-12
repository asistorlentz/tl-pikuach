/* T.L Engineering field app – works without signal.
   app shell: network first, cached copy when offline; cloud photos: cache first;
   pend/<id>: photos taken offline, served from the phone until they are uploaded. */
const V='tl-v107',SHELL=['./','index.html','manifest.webmanifest','img/header.jpg','img/logo.png','icon-v2-192.png','icon-v2-512.png'];
self.addEventListener('install',e=>{e.waitUntil(caches.open(V).then(c=>c.addAll(SHELL)).then(()=>self.skipWaiting()))});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==V&&k!=='tl-img'&&k!=='tl-share').map(k=>caches.delete(k)))).then(()=>self.clients.claim()))});
const blob=id=>new Promise(res=>{const r=indexedDB.open('tl-pikuach',1);r.onupgradeneeded=()=>{const d=r.result;for(const s of['docs','outbox','blobs','kv'])if(!d.objectStoreNames.contains(s))d.createObjectStore(s)};
  r.onsuccess=()=>{try{const g=r.result.transaction('blobs','readonly').objectStore('blobs').get(id);g.onsuccess=()=>res(g.result||null);g.onerror=()=>res(null)}catch(_){res(null)}};r.onerror=()=>res(null)});
/* the photo cache keeps the most recent 350 files, so it never fills the phone's storage */
let trimming=null;const trim=c=>trimming||(trimming=c.keys().then(async ks=>{for(let i=0;i<ks.length-350;i++)await c.delete(ks[i])}).catch(()=>{}).finally(()=>{trimming=null}));
self.addEventListener('fetch',e=>{
  const u=new URL(e.request.url);
  if(e.request.method==='POST'&&u.origin===location.origin&&/\/share-target\/?$/.test(u.pathname)){e.respondWith((async()=>{
    try{const fd=await e.request.formData(),c=await caches.open('tl-share');let i=Date.now();
      for(const f of fd.getAll('media'))if(f&&f.size)await c.put(new Request(`./shared/${i++}`),new Response(f,{headers:{'Content-Type':f.type||'application/octet-stream','X-Name':encodeURIComponent(f.name||'')}}))}catch(_){}
    return Response.redirect('./?shared=1',303)})());return}
  if(e.request.method!=='GET')return;
  const m=u.origin===location.origin&&u.pathname.match(/\/pend\/([\w-]+)\.(jpg|png|pdf|mp4|webm)$/);
  if(m){e.respondWith(blob(m[1]).then(b=>b?new Response(b.blob,{headers:{'Content-Type':b.type,'Cache-Control':'no-store'}}):new Response('',{status:404})));return}
  if(/\/storage\/v1\/object\/public\//.test(u.pathname)||/fonts\.(googleapis|gstatic)\.com/.test(u.host)){e.respondWith(caches.open('tl-img').then(async c=>{const hit=await c.match(e.request);if(hit)return hit;
    const r=await fetch(e.request);if(r.ok&&!/[?&]nc=/.test(u.search))c.put(e.request,r.clone()).then(()=>trim(c)).catch(()=>caches.delete('tl-img'));return r}));return}
  if(u.origin===location.origin){e.respondWith(fetch(e.request,{cache:'no-cache'}).then(r=>{if(r.ok){const cp=r.clone();caches.open(V).then(c=>c.put(e.request,cp))}return r}).catch(()=>caches.match(e.request,{ignoreSearch:true}).then(r=>r||caches.match('index.html'))))}
});
