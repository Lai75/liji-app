// 同步自检:用真的 storage/sync/ledger/overview 代码模拟两台设备共用一个假云端。跑:node dev/test-sync.js
const fs = require('fs'), vm = require('vm'), assert = require('assert'), path = require('path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let clock = new Date(2026, 11, 25, 10).getTime();
class FakeDate extends Date { constructor(...a){ a.length ? super(...a) : super(clock); } static now(){ return clock; } }
const wait = () => new Promise(r => setTimeout(r, 150));
const reorder = v => JSON.parse(JSON.stringify(v), (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);

const sess = id => ({access_token: id, expires_at: 9e12, user: {id}});
function device(cloud, seed = {}, loggedIn = true){ // seed 也可以直接给上一次的 ls = 同一个浏览器重新载入
  const ls = seed instanceof Map ? seed : new Map(Object.entries(seed).map(([k, v]) => [k, JSON.stringify(v)]));
  if(loggedIn) ls.set('shiji-session', JSON.stringify(sess('A')));
  const d = {ls, online: true, pushes: 0, alerts: [], asked: 0, yes: true, reloads: 0};
  const ctx = vm.createContext({console: {...console, warn(){}}, Date: FakeDate, setInterval(){}, setTimeout, clearTimeout, URL, Blob,
    localStorage: {getItem: k => ls.has(k) ? ls.get(k) : null, setItem: (k, v) => ls.set(k, String(v)), removeItem: k => ls.delete(k), key: i => [...ls.keys()][i], get length(){ return ls.size; }},
    location: {reload(){ d.reloads++; }},
    window: {addEventListener(){}}, document: {visibilityState: 'visible', addEventListener(){}, getElementById: () => null},
    confirm: () => { d.asked++; return d.yes; }, alert: m => d.alerts.push(m),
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
  { // 自动记的账要记到定期账的账户;金额认得逗号
    const d = device({}, {'shiji-recurring': [{...rule, accountId: 'mbb'}], 'shiji-transactions': []}, false); await d.open();
    assert.equal(d.get('txns[0].accountId'), 'mbb');
    assert.deepEqual(d.get("['1,200','RM 1,200.50','35','',null].map(parseAmount)"), [1200, 1200.5, 35, null, null]);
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
  { // 换账号:上一个人的资料不能进新账号,也不能写回上一个账号
    const A = {}, B = {'shiji-budget': {key: 'shiji-budget', value: 77, updated_at: new Date(clock).toISOString()}}, tx = id => `txns.unshift({id:'${id}',type:'expense',amount:5,category:'餐饮',date:'2026-12-25'}); persistTxns()`;
    const a = device(A); await a.open(); await a.do(tx('a1')); await a.do("budget=500; saveKey('shiji-budget',budget); saveKey('shiji-budget-excluded-cats',['人情'])");
    assert.deepEqual(A['shiji-budget-excluded-cats'].value, ['人情']);
    a.ls.set('shiji-theme', 'dark'); a.ls.set('station-notes', '[{"id":"n"}]');
    const other = device(A, a.ls, false); await other.open(); // 同一个浏览器的另一页
    a.run('saveSession(null)'); assert.equal(a.run(`claim(${JSON.stringify(sess('B'))})`), false); assert.equal(a.asked, 0, '都上传了就不用问'); assert.equal(a.reloads, 1);
    assert.deepEqual([...a.ls.keys()].sort(), ['shiji-owner', 'shiji-session', 'shiji-theme']);
    await other.do(tx('late')); await a.do(tx('late2')); // 还没重新载入的旧页面再存也没用
    assert.ok(other.reloads); assert.ok(!a.ls.has('shiji-transactions')); assert.equal(A['shiji-transactions'].value.length, 1);
    const b = device(B, a.ls, false); await b.open(); assert.equal(b.get('txns').length, 0); assert.equal(b.get('budget'), 77); assert.equal(B['shiji-transactions'], undefined, 'A 的账进了 B');
    // 有没上传的改动:取消就什么都不动
    b.online = false; await b.do(tx('b1')); b.run('saveSession(null)'); b.yes = false;
    assert.equal(b.run(`claim(${JSON.stringify(sess('A'))})`), false); assert.equal(b.asked, 1); assert.equal(b.reloads, 0); assert.equal(b.get('session'), null); assert.match(b.ls.get('shiji-transactions'), /b1/);
    // 同一个账号重新登录,没上传的照样留着
    b.online = true; assert.equal(b.run(`claim(${JSON.stringify(sess('B'))})`), true); b.run(`saveSession(${JSON.stringify(sess('B'))})`); await b.sync(); assert.equal(B['shiji-transactions'].value[0].id, 'b1');
    // 换回 A,资料从云端回来
    b.run('saveSession(null)'); b.run(`claim(${JSON.stringify(sess('A'))})`); const back = device(A, b.ls, false); await back.open(); assert.equal(back.get('txns[0].id'), 'a1'); assert.equal(back.get('budget'), 500);
    // 没登录时记的,第一次登录归这个账号
    const C = {}, c = device(C, {}, false); await c.open(); await c.do(tx('c1')); assert.equal(c.run(`claim(${JSON.stringify(sess('C'))})`), true); c.run(`saveSession(${JSON.stringify(sess('C'))})`); await c.sync(); assert.equal(C['shiji-transactions'].value[0].id, 'c1');
  }
  console.log('黎记同步自检全部通过');
})().catch(e => { console.error(e); process.exit(1); });
