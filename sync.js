/* ---------------- cloud sync (Supabase) ---------------- */
const SB_URL = 'https://xmiqcomltvkbodbqaycg.supabase.co';
const SB_KEY = 'sb_publishable_r6MiUsRs3CsmPggYhEqY0g_bh95lo5I';
const SYNC_KEYS = ['shiji-tasks','shiji-transactions','shiji-habits','shiji-gadgets','shiji-accounts','shiji-custom-cats','shiji-budget','shiji-category-budgets','shiji-journal','shiji-recurring','shiji-price-items','shiji-plans','shiji-budget-excluded-cats'];
let session = JSON.parse(localStorage.getItem('shiji-session')||'null');
let syncMeta = JSON.parse(localStorage.getItem('shiji-sync-meta')||'{}'); // key -> 本地值的时间戳(ms)
let dirty = new Set(JSON.parse(localStorage.getItem('shiji-dirty')||'[]')); // 尚未推到云端的 key
let syncing = false;
let lastSyncAt = null;
let lastSyncError = null;

function saveSession(s){
  if(s && !s.expires_at) s.expires_at = Math.floor(Date.now()/1000) + (s.expires_in||3600);
  session = s;
  s ? localStorage.setItem('shiji-session',JSON.stringify(s)) : localStorage.removeItem('shiji-session');
}
/* 本机资料属于哪个账号。黎记和工作台共用登录和这个标记,两边这段代码要一致:
   换了账号就先清掉上一个人的资料再重新载入,不然会合并进新账号 */
const OWNER = 'shiji-owner';
let pageOwner = localStorage.getItem(OWNER); // 这一页内存里的资料是谁的
// 别的页面已经换了账号:这页内存里还是上一个人的,不能再存、再推,重新载入
function stale(){
  if(localStorage.getItem(OWNER) === pageOwner) return false;
  location.reload(); return true;
}
// 登录、同步前都要过这一关;返回 false = 不要继续(取消了,或正在重新载入)
function claim(s){
  const id = s?.user?.id, own = localStorage.getItem(OWNER);
  if(!id || own === id) return true;
  if(own){
    const unsynced = (localStorage.getItem('shiji-dirty') || '[]') !== '[]' || localStorage.getItem('station-dirty');
    if(unsynced && !confirm('这台设备上有另一个账号的资料，而且还有改动没上传。继续登录会清掉这些改动，确定继续？')){ saveSession(null); return false; }
    const keys = Array.from({length: localStorage.length}, (_, i) => localStorage.key(i));
    keys.filter(k => /^(shiji|station)-/.test(k) && k !== 'shiji-theme').forEach(k => localStorage.removeItem(k));
    localStorage.setItem(OWNER, id); saveSession(s);
    location.reload(); return false;
  }
  localStorage.setItem(OWNER, id); pageOwner = id; // 第一次登录:没登录时记的资料归这个账号
  return true;
}
function saveSyncState(){ localStorage.setItem('shiji-sync-meta',JSON.stringify(syncMeta)); localStorage.setItem('shiji-dirty',JSON.stringify([...dirty])); }

async function sbAuth(path, body){
  const r = await fetch(`${SB_URL}/auth/v1/${path}`,{method:'POST',headers:{apikey:SB_KEY,'Content-Type':'application/json'},body:JSON.stringify(body)});
  const d = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.msg||d.error_description||d.message||('HTTP '+r.status));
  return d;
}
async function ensureSession(){
  if(!session || !claim(session)) return null;
  if(Date.now() < (session.expires_at-60)*1000) return session;
  try{
    saveSession(await sbAuth('token?grant_type=refresh_token',{refresh_token:session.refresh_token}));
    return session;
  }catch(e){
    if(/refresh/i.test(e.message)) saveSession(null); // refresh token 失效 → 视为已退出
    return null; // 网络错误则保留 session,本次跳过同步
  }
}
async function sbRest(path, opts={}){
  const s = await ensureSession();
  if(!s) throw new Error('未登录');
  const r = await fetch(`${SB_URL}/rest/v1/${path}`,{...opts,headers:{apikey:SB_KEY,Authorization:'Bearer '+s.access_token,'Content-Type':'application/json',...(opts.headers||{})}});
  if(!r.ok) throw new Error('HTTP '+r.status);
  const text = await r.text();
  return text ? JSON.parse(text) : null; // insert/upsert 默认不带 return=representation,201 也可能没有 body,不能只看 204
}
async function pushKey(key){
  if(stale()) throw new Error('账号已切换');
  const raw = localStorage.getItem(key);
  if(raw===null) return;
  syncMeta[key] = syncMeta[key] || Date.now();
  await sbRest('kv?on_conflict=user_id,key',{method:'POST',headers:{Prefer:'resolution=merge-duplicates'},
    body:JSON.stringify([{key, value:JSON.parse(raw), updated_at:new Date(syncMeta[key]).toISOString()}])});
}
/* 行级合并:存盘时集中给变过的记录盖 u(updatedAt)、给消失的 id 记墓碑(del),
   业务代码完全不用管;同步时按 id/日期逐条比 u,大的赢,墓碑同样参与所以删除也能同步。 */
const REC_KEYS = ['shiji-tasks','shiji-transactions','shiji-habits','shiji-gadgets','shiji-accounts','shiji-recurring','shiji-price-items','shiji-plans'];
const TOMB_TTL = 90*86400000; // 墓碑留 90 天,防止老设备把删掉的记录同步回来
const stripU = r => JSON.stringify({...r, u:0});
const alive = r => !(r && r.del) || Date.now()-(r.u||0) < TOMB_TTL;
/* 习惯打卡要按日期合并:手机打了昨天、电脑打了今天,两边都要留。
   cu 记每个日期最后改动的时间('checkins|2026-12-25' -> ms),取消打卡也算一次改动 */
const DAY_FIELDS = ['checkins','notes'];
function stampDays(r, o, now){
  const cu = {...(o.cu||{}), ...(r.cu||{})};
  for(const f of DAY_FIELDS){
    const a = o[f]||{}, b = r[f]||{};
    for(const d of new Set([...Object.keys(a),...Object.keys(b)])) if(JSON.stringify(a[d])!==JSON.stringify(b[d])) cu[f+'|'+d] = now;
  }
  for(const k in cu) if(now-cu[k] >= TOMB_TTL) delete cu[k];
  if(Object.keys(cu).length) r.cu = cu;
}
function mergeDays(win, lose){
  if(win.del || lose.del || !(win.cu || lose.cu)) return win;
  const out = {...win, cu:{...(win.cu||{})}};
  for(const [k,t] of Object.entries(lose.cu||{})){
    if(t <= (out.cu[k]||0)) continue;
    const i = k.indexOf('|'), f = k.slice(0,i), d = k.slice(i+1);
    out[f] = {...(out[f]||{})};
    if(lose[f] && d in lose[f]) out[f][d] = lose[f][d]; else delete out[f][d];
    out.cu[k] = t;
  }
  return out;
}
function stampRecords(key, value){
  const now = Date.now();
  let prev; try{ prev = JSON.parse(localStorage.getItem(key)); }catch(e){ prev = null; }
  if(REC_KEYS.includes(key)){
    const old = new Map((prev||[]).map(r=>[r.id,r]));
    for(const r of value){
      const o = old.get(r.id); old.delete(r.id);
      if(key==='shiji-habits' && o && !o.del) stampDays(r, o, now);
      r.u = o && stripU(o)===stripU(r) ? (o.u||now) : now;
    }
    const tombs = [...old.values()].map(r=> r.del ? r : {id:r.id, del:1, u:now}).filter(r=> now-(r.u||0) < TOMB_TTL);
    return [...value, ...tombs];
  }
  if(key==='shiji-journal'){
    const old = {...(prev||{})};
    const out = {};
    for(const [d,e] of Object.entries(value)){
      const o = old[d]; delete old[d];
      e.u = o && stripU(o)===stripU(e) ? (o.u||now) : now;
      out[d] = e;
    }
    for(const [d,o] of Object.entries(old)){
      const t = o && o.del ? o : {del:1, u:now};
      if(now-(t.u||0) < TOMB_TTL) out[d] = t;
    }
    return out;
  }
  return value;
}
// ponytail: 合并结果的排序以「key 级时间戳较新的一侧」为底,另一侧独有的追加在尾部;两台同时拖拽排序时后同步的赢
function mergeById(localArr, cloudArr, cloudNewer){
  const [base, other] = cloudNewer ? [cloudArr, localArr] : [localArr, cloudArr];
  const rest = new Map(other.map(r=>[r.id,r]));
  const out = base.map(r=>{
    const o = rest.get(r.id); rest.delete(r.id);
    return !o ? r : (o.u||0)>(r.u||0) ? mergeDays(o, r) : mergeDays(r, o);
  });
  return [...out, ...rest.values()].filter(alive); // 过期墓碑两边一起清,不然本机清了又被云端带回来
}
function mergeByDate(local, cloud){
  const out = {...local};
  for(const [d,e] of Object.entries(cloud)) if(!out[d] || (e.u||0)>(out[d].u||0)) out[d] = e;
  return Object.fromEntries(Object.entries(out).filter(([,e])=>alive(e)));
}
// 比内容不比字段顺序:云端存回来的 JSON 字段会重新排序,直接比字符串会以为一直有变化
const canon = v => JSON.stringify(v, (k,x)=> x && typeof x==='object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a],[b])=>a<b?-1:1)) : x);
let syncAgain = false;
async function syncNow(){
  if(!session || stale()) return false;
  if(syncing){ syncAgain = true; return true; } // 已有一次在跑:跑完再补一次,把这期间的改动带上
  syncing = true;
  try{
    do{ syncAgain = false; await syncOnce(); }while(syncAgain && session);
    return true;
  }catch(e){ console.warn('同步失败', e.message); lastSyncError = e.message; return false; }
  finally{ syncing = false; }
}
async function syncOnce(){
  const rows = await sbRest('kv?select=key,value,updated_at');
  if(stale()) throw new Error('账号已切换');
  const cloud = Object.fromEntries(rows.map(r=>[r.key,r]));
  let pulled = false;
  const toPush = [];
  // 先一口气合并完并载入内存,中间不能 await:不然这时保存会拿旧内存当准,把刚拉到的记录当成「被删了」
  for(const key of SYNC_KEYS){
    const c = cloud[key];
    const cloudAt = c ? Date.parse(c.updated_at) : 0;
    const localAt = syncMeta[key] || 0;
    const raw = localStorage.getItem(key);
    const isRec = REC_KEYS.includes(key) && c && Array.isArray(c.value);
    const isJournal = key==='shiji-journal' && c && c.value && !Array.isArray(c.value);
    if(raw!==null && (isRec || isJournal)){
      const local = JSON.parse(raw);
      const merged = isRec ? mergeById(local, c.value, cloudAt>localAt) : mergeByDate(local, c.value);
      const mergedStr = canon(merged);
      if(mergedStr !== canon(local)){ localStorage.setItem(key, JSON.stringify(merged)); pulled = true; }
      if(mergedStr !== canon(c.value)){ syncMeta[key] = Date.now(); toPush.push(key); }
      else{ syncMeta[key] = Math.max(localAt, cloudAt); dirty.delete(key); }
    }else if(c && cloudAt > localAt){ // 非记录型 key(budget/customCats)仍按 key 级后写覆盖
      localStorage.setItem(key, JSON.stringify(c.value));
      syncMeta[key] = cloudAt; dirty.delete(key); pulled = true;
    }else if(raw!==null && (!c || localAt > cloudAt || dirty.has(key))) toPush.push(key);
  }
  if(importWorkbenchWishes(cloud['station-wishes']?.value)) pulled = true; // 工作台想买清单搬家,只导一次
  if(pulled) await loadAll();
  const posted = applyRecurring(); // 看过云端才补定期账单,别的设备删过、改过的不会被补回来
  if(pulled || posted) setTab(activeTab);
  for(const key of toPush){
    dirty.delete(key);
    try{ await pushKey(key); }catch(e){ dirty.add(key); saveSyncState(); throw e; }
  }
  saveSyncState();
  lastSyncAt = new Date();
  if(activeTab==='overview' && !pulled && !posted) renderOverview();
}
// 补定期账单:登录了就交给同步(先拉云端再补),没登录直接补
function catchUpRecurring(){ session ? syncNow() : applyRecurring(); }
// 同一个浏览器开了两个页面:另一页存了就重新载入,免得这页拿旧数据覆盖
window.addEventListener('storage', e=>{ if(stale()) return; if(SYNC_KEYS.includes(e.key)) loadAll().then(()=>setTab(activeTab)); });
window.addEventListener('online', ()=>syncNow());
setInterval(()=>{ if(document.visibilityState==='visible') syncNow(); }, 60000); // 页面开着也每分钟拉一次
