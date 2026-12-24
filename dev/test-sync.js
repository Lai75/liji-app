// 同步自检:用真的 storage/sync/ledger/overview 代码模拟两台设备共用一个假云端。跑:node dev/test-sync.js
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let clock = new Date(2026, 11, 25, 10).getTime();
class FakeDate extends Date { constructor(...a){ a.length ? super(...a) : super(clock); } static now(){ return clock; } }
const wait = () => new Promise(r => setTimeout(r, 25));
const reorder = v => JSON.parse(JSON.stringify(v), (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);

function device(cloud, seed = {}, loggedIn = true){
  const ls = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  if(loggedIn) ls.set('shiji-session', JSON.stringify({access_token: 't', expires_at: 9e12}));
  const d = {online: true, pushes: 0, alerts: []};
  const ctx = vm.createContext({console: {...console, warn(){}}, Date: FakeDate, setInterval(){}, setTimeout, clearTimeout, URL, Blob,
    localStorage: {getItem: k => ls.has(k) ? ls.get(k) : null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k)},
    window: {addEventListener(){}}, document: {visibilityState: 'visible', addEventListener(){}, getElementById: () => null},
    confirm: () => true, alert: m => d.alerts.push(m),
    fetch: async (url, o) => {
      await new Promise(r => setTimeout(r, 1));
      if(!d.online) throw new TypeError('offline');
      if(o.method === 'POST'){ d.pushes++; for(const r of JSON.parse(o.body)) cloud[r.key] = {...r, value: reorder(r.value)}; return {ok: true, text: async () => ''}; }
      return {ok: true, text: async () => JSON.stringify(Object.values(cloud))};
    }});
  vm.runInContext(read('storage.js'), ctx); vm.runInContext(read('sync.js'), ctx);
  const led = read('ledger.js'); vm.runInContext(led.slice(0, led.indexOf('function addRecurring()')), ctx);
  const ov = read('overview.js'); vm.runInContext(ov.slice(ov.indexOf('/* ---------------- backup')), ctx);
  vm.runInContext('toast=()=>{}; function setTab(){} function renderOverview(){} function importWorkbenchWishes(){return false}', ctx);
  d.run = code => vm.runInContext(code, ctx);
  d.get = code => JSON.parse(d.run(`JSON.stringify(${code})`));
  d.open = async () => { await d.run('loadAll()'); d.run('if(!session) applyRecurring()'); d.run('syncNow()'); await wait(); };
  d.do = async code => { clock += 1000; d.run(code); await wait(); };
  d.sync = async () => { clock += 1000; await d.run('syncNow()'); await wait(); };
  return d;
}

(async () => {
  const rule = {id: 'rent', type: 'expense', amount: 800, category: '居住', note: '房租', day: 1, start: '2026-11-01', lastPosted: '2026-11', u: 1};
  { // 手机删掉 / 改过自动记的账,几天没开的电脑不能补回来
    const cloud = {}, seed = {'shiji-recurring': [rule], 'shiji-transactions': []};
    const pc = device(cloud, seed), phone = device(cloud, seed);
    await phone.open();
    assert.deepEqual(phone.get('txns.map(t=>t.id)'), ['rec-rent-2026-12'], '同步后应自动补记');
    await phone.do("txns=txns.filter(t=>t.id!=='rec-rent-2026-12'); persistTxns()");
    await pc.open(); await phone.sync();
    assert.equal(pc.get('txns').length, 0, '删掉的定期账被电脑补回来了'); assert.equal(phone.get('txns').length, 0);

    const cloud2 = {}, pc2 = device(cloud2, seed), ph2 = device(cloud2, seed);
    await ph2.open(); await ph2.do('txns[0].amount=750; persistTxns()');
    await pc2.open(); await ph2.sync();
    assert.equal(pc2.get('txns[0].amount'), 750); assert.equal(ph2.get('txns[0].amount'), 750, '改过的定期账被还原');
  }
  { // 断网打开不补记,联网后补;没登录照旧直接补
    const d = device({}, {'shiji-recurring': [rule], 'shiji-transactions': []}); d.online = false;
    await d.open(); assert.equal(d.get('txns').length, 0); d.online = true; await d.sync(); assert.equal(d.get('txns').length, 1);
    const solo = device({}, {'shiji-recurring': [rule], 'shiji-transactions': []}, false); await solo.open(); assert.equal(solo.get('txns').length, 1);
  }
  { // 两台都开着,各记一笔,谁都不能丢;同步稳定后不再反复上传
    const cloud = {}, a = device(cloud), b = device(cloud); await a.open(); await b.open();
    await a.do("txns.unshift({id:'a1',type:'expense',amount:5,category:'餐饮',date:'2026-12-25'}); persistTxns()");
    await b.do("txns.unshift({id:'b1',type:'expense',amount:6,category:'交通',date:'2026-12-25'}); persistTxns()");
    assert.deepEqual(cloud['shiji-transactions'].value.map(t => t.id).sort(), ['a1', 'b1'], '保存时整表覆盖了云端');
    await a.sync(); assert.equal(a.get('txns').length, 2);
    const n = a.pushes + b.pushes; await a.sync(); await b.sync(); await a.sync(); assert.equal(a.pushes + b.pushes, n, '没有改动却在重复上传');
    // 同步途中保存
    b.run("txns.unshift({id:'b2',type:'expense',amount:1,category:'餐饮',date:'2026-12-25'}); persistTxns()"); a.run('syncNow()');
    a.run("txns.unshift({id:'a2',type:'expense',amount:1,category:'餐饮',date:'2026-12-25'}); persistTxns()");
    await wait(); await a.sync(); await b.sync(); await a.sync();
    assert.equal(a.get('txns').length, 4); assert.equal(b.get('txns').length, 4);
    // 断网记的账
    a.online = false; await a.do("txns=txns.filter(t=>t.id!=='b1'); persistTxns()"); a.online = true; await a.sync(); await b.sync();
    assert.ok(!b.get('txns').some(t => t.id === 'b1'), '断网删除没有同步');
  }
  { // 习惯:两台各打一天,都要留;取消打卡也要同步
    const cloud = {}, h = {'shiji-habits': [{id: 'h', name: '运动', color: '#fff', checkins: {'2026-12-20': true}, notes: {}, u: 1}]};
    const a = device(cloud, h), b = device(cloud, h); await a.open(); await b.open();
    a.online = b.online = false;
    await a.do("habits[0].checkins['2026-12-24']=true; persistHabits()"); await b.do("habits[0].checkins['2026-12-25']=true; delete habits[0].checkins['2026-12-20']; persistHabits()");
    a.online = b.online = true; await a.sync(); await b.sync(); await a.sync();
    for(const d of [a, b]) assert.deepEqual(Object.keys(d.get('habits[0].checkins')).sort(), ['2026-12-24', '2026-12-25']);
  }
  { // 备份带计划;旧备份没有计划时不清掉现有的
    const d = device({}, {'shiji-plans': [{id: 'p', month: '2026-12', name: '年货', amount: 300, category: '购物'}]}, false); await d.open();
    d.run('var saved; Blob=function(p){saved=p[0]}; URL={createObjectURL:()=>"",revokeObjectURL(){}}; document.createElement=()=>({click(){}}); exportData()');
    assert.equal(JSON.parse(d.run('saved')).plans.length, 1);
    d.run('plans=[]; persistPlans()'); await d.run('importData({target:{files:[{text:async()=>saved}]}})'); assert.equal(d.get('plans').length, 1); assert.equal(d.alerts.pop(), '导入成功');
    await d.run('(()=>{const o=JSON.parse(saved); delete o.plans; return importData({target:{files:[{text:async()=>JSON.stringify(o)}]}})})()');
    assert.equal(d.get('plans').length, 1); assert.match(d.alerts.pop(), /没有计划开销/);
  }
  console.log('黎记同步自检全部通过');
})().catch(e => { console.error(e); process.exit(1); });
