/* ================= 想买 + 比价 ================= */
// 想买的东西和它每次看到的价格放在一起;买到了自动记一笔「购物」支出(原来工作台的想买清单搬到这里)
let wishView = 'todo'; // todo | bought
const PRI_ORDER = {high:0, medium:1, low:2};
const PRI_NEXT = {high:'medium', medium:'low', low:'high'};
const priOf = id => PRIORITIES.find(p=>p.id===(id||'medium')) || PRIORITIES[1];
function latestPrice(item){
  const ps = (item.prices||[]).slice().sort((a,b)=> a.date<b.date?-1:1);
  return ps.length ? ps[ps.length-1].amount : null;
}
function renderPriceCompare(){
  const el = document.getElementById('view-pricecompare');
  const todo = priceItems.filter(x=>!x.bought), bought = priceItems.filter(x=>x.bought);
  const list = wishView==='bought'
    ? bought.slice().sort((a,b)=> (b.boughtAt||'').localeCompare(a.boughtAt||''))
    : todo.slice().sort((a,b)=> (PRI_ORDER[a.priority||'medium']-PRI_ORDER[b.priority||'medium']) || b.createdAt-a.createdAt);
  const todoSum = todo.reduce((s,x)=> s+(latestPrice(x)||0), 0);

  el.innerHTML = `
    <h1 class="serif">想买</h1>
    <div class="sub">想买的东西记在这里，看到价格就记一笔；买到了会自动记一笔「购物」支出</div>

    <div class="box">
      <div class="row note-row">
        <span style="color:var(--habit);">＋</span>
        <input type="text" id="priceItemName" placeholder="想买什么" />
        <button class="add-btn" id="addPriceItemBtn">添加</button>
      </div>
    </div>

    <div class="filtertabs" id="wishTabs">
      <button data-f="todo" class="${wishView==='todo'?'active':''}">待购 ${todo.length}</button>
      <button data-f="bought" class="${wishView==='bought'?'active':''}">已买 ${bought.length}</button>
      ${wishView==='todo' && todoSum ? `<span class="mono" style="margin-left:auto;font-size:12px;color:var(--muted);">合计 RM ${fmtMoney(todoSum)}</span>` : ''}
    </div>

    <div id="priceItemList">
      ${list.length===0 ? `<div class="empty">${wishView==='bought'?'还没有买到的东西':'还没有想买的，先加一个吧'}</div>` : list.map(priceItemHtml).join('')}
    </div>

    <datalist id="pcPlatformOptions">
      <option value="Shopee"></option>
      <option value="Lazada"></option>
      <option value="TikTok Shop"></option>
      <option value="官网"></option>
      <option value="实体店"></option>
    </datalist>
  `;

  el.querySelector('#addPriceItemBtn').addEventListener('click', addPriceItem);
  onEnter(el.querySelector('#priceItemName'), addPriceItem);
  el.querySelectorAll('#wishTabs button[data-f]').forEach(b=>b.addEventListener('click',()=>{ wishView = b.dataset.f; renderPriceCompare(); }));

  el.querySelector('#priceItemList').addEventListener('input', e=>{
    if(e.target.classList.contains('priceAmountInput')) e.target.value = e.target.value.replace(/[^0-9.]/g,'');
  });
  el.querySelector('#priceItemList').addEventListener('click', e=>{
    const box = e.target.closest('.price-group');
    if(!box) return;
    const item = priceItems.find(x=>x.id===box.dataset.id);
    if(!item) return;

    if(e.target.closest('[data-act=delItem]')){
      if(editingPriceId && (item.prices||[]).some(p=>p.id===editingPriceId)) editingPriceId = null;
      removeWithUndo(()=>priceItems, item.id, persistPriceItems, renderPriceCompare, '这个比价记录');
      return;
    }
    if(e.target.closest('[data-act=cyclePri]')){
      item.priority = PRI_NEXT[item.priority||'medium'];
      persistPriceItems(); renderPriceCompare();
      return;
    }
    if(e.target.closest('[data-act=editLink]')){
      const link = prompt('购买链接（留空就是删掉）', item.link||'');
      if(link===null) return;
      item.link = link.trim();
      persistPriceItems(); renderPriceCompare();
      return;
    }
    if(e.target.closest('[data-act=buy]')){
      openBuyModal(item);
      return;
    }
    if(e.target.closest('[data-act=unbuy]')){
      toast(unbuy(item) ? '已移回待购，那笔购物支出也删掉了' : '已移回待购');
      return;
    }
    if(e.target.closest('[data-act=renameItem]')){
      const name = (prompt('改个名字', item.name) || '').trim();
      if(!name) return;
      item.name = name;
      persistPriceItems(); renderPriceCompare();
      return;
    }
    const delPriceBtn = e.target.closest('[data-act=delPrice]');
    if(delPriceBtn){
      const idx = item.prices.findIndex(p=>p.id===delPriceBtn.dataset.pid);
      if(idx<0) return;
      if(editingPriceId===delPriceBtn.dataset.pid) editingPriceId = null;
      const [rec] = item.prices.splice(idx,1);
      persistPriceItems(); renderPriceCompare();
      toast('这条价格已删除', ()=>{ item.prices.splice(idx,0,rec); persistPriceItems(); renderPriceCompare(); });
      return;
    }
    if(e.target.closest('[data-act=addPrice]')){
      const amt = parseFloat(box.querySelector('.priceAmountInput').value);
      if(!amt || amt<=0) return;
      const date = box.querySelector('.priceDateInput').value || todayStr();
      const sale = box.querySelector('.priceSaleChk').checked;
      const platform = box.querySelector('.pricePlatformInput').value.trim();
      (item.prices = item.prices||[]).push({id:uid(), date, amount:amt, sale, platform});
      persistPriceItems(); renderPriceCompare();
      return;
    }
    if(e.target.closest('[data-act=savePrice]')){
      const amt = parseFloat(box.querySelector('.priceAmountInput').value);
      if(!amt || amt<=0) return;
      const date = box.querySelector('.priceDateInput').value || todayStr();
      const sale = box.querySelector('.priceSaleChk').checked;
      const platform = box.querySelector('.pricePlatformInput').value.trim();
      const p = item.prices.find(x=>x.id===editingPriceId);
      if(p){ p.amount = amt; p.date = date; p.sale = sale; p.platform = platform; }
      editingPriceId = null;
      persistPriceItems(); renderPriceCompare();
      return;
    }
    if(e.target.closest('[data-act=cancelPriceEdit]')){
      editingPriceId = null; renderPriceCompare();
      return;
    }
    const row = e.target.closest('.price-row');
    if(row){ editingPriceId = row.dataset.pid; renderPriceCompare(); }
  });
}

// 买到了:填金额、选账户,记一笔「购物」支出
function openBuyModal(item){
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <form class="modal-box">
      <h3 class="serif">买到「${escapeHtml(item.name)}」</h3>
      <div class="modal-field row"><span>花了 RM</span><input type="text" inputmode="decimal" id="buyAmt" value="${latestPrice(item) ?? ''}"></div>
      ${accounts.length?`<div class="modal-field row"><span>账户</span><select id="buyAcc" style="border:1px solid var(--line);border-radius:8px;padding:6px 8px;background:var(--soft);">${accountOptions()}</select></div>`:''}
      <div class="modal-actions row"><button type="button" id="buyCancel">取消</button><button class="add-btn">记账</button></div>
    </form>`;
  document.body.appendChild(overlay);
  requestAnimationFrame(()=>overlay.classList.add('show'));
  const close = () => { overlay.classList.remove('show'); setTimeout(()=>overlay.remove(), 200); };
  overlay.addEventListener('click', e=>{ if(e.target===overlay) close(); });
  overlay.querySelector('#buyCancel').addEventListener('click', close);
  let done = false; // 连点两下也只记一笔
  overlay.querySelector('form').addEventListener('submit', e=>{
    e.preventDefault();
    if(done) return;
    const amount = parseAmount(overlay.querySelector('#buyAmt').value);
    if(!amount || amount<=0){ toast('金额不对'); return; }
    const it = priceItems.find(x=>x.id===item.id); // 开着小窗时可能同步过,重新取
    done = true; close();
    if(!it || it.bought) return;
    const txn = {id:uid(), type:'expense', amount, category:'购物', note:it.name, date:todayStr(), accountId:overlay.querySelector('#buyAcc')?.value||undefined};
    txns.unshift(txn);
    it.bought = true; it.boughtAt = todayStr(); it.txnId = txn.id;
    persistTxns(); persistPriceItems(); renderPriceCompare();
    toast(`买到了，已记账 RM ${fmtMoney(amount)}`, ()=>unbuy(it));
  });
  setTimeout(()=>overlay.querySelector('#buyAmt').select(), 260);
}

function addPriceItem(){
  const input = document.getElementById('priceItemName');
  const name = input.value.trim();
  if(!name) return;
  priceItems.unshift({id:uid(), name, prices:[], priority:'medium', createdAt:Date.now()});
  wishView = 'todo';
  persistPriceItems();
  renderPriceCompare();
}

// 移回待购:顺手删掉买的时候自动记的那笔支出(用户手动删过就算了)。返回是否删了支出
function unbuy(item){
  const i = item.txnId ? txns.findIndex(t=>t.id===item.txnId) : -1;
  if(i>=0){ txns.splice(i,1); persistTxns(); }
  item.bought = false; delete item.boughtAt; delete item.txnId;
  persistPriceItems(); renderPriceCompare();
  return i>=0;
}

// 工作台(workbench)原来的想买清单存在云端 station-wishes,同步后导进来一次。
// id 固定为 'w-'+原 id:已导过(含删掉后的墓碑)就跳过,多台设备各导一次也会按 id 合并,不会重复
function importWorkbenchWishes(list){
  if(!Array.isArray(list)) return false;
  let raw = [];
  try{ raw = JSON.parse(localStorage.getItem('shiji-price-items')) || []; }catch(e){}
  const seen = new Set(raw.map(r=>r.id));
  const add = list.filter(w=>w && w.name && !seen.has('w-'+w.id)).map(w=>({
    id:'w-'+w.id, name:w.name, priority:PRI_ORDER[w.priority]!==undefined ? w.priority : 'medium', link:w.link||'',
    bought:!!w.bought, ...(w.bought ? {boughtAt:w.boughtAt||todayStr()} : {}), createdAt:Date.now(),
    prices: w.price!=null && +w.price>0 ? [{id:uid(), date:w.boughtAt||todayStr(), amount:+w.price, sale:false, platform:''}] : [],
  }));
  if(!add.length) return false;
  priceItems = raw.filter(r=>!r.del).concat(add);
  persistPriceItems();
  return true;
}

function priceItemHtml(item){
  const prices = (item.prices||[]).slice().sort((a,b)=> a.date<b.date?-1:1);
  const first = prices[0], last = prices[prices.length-1];
  const diff = (first && last && first!==last) ? last.amount-first.amount : 0;
  const diffPct = (diff && first.amount>0) ? Math.round(diff/first.amount*100) : 0;
  const editingPrice = (item.prices||[]).find(p=>p.id===editingPriceId);
  const pri = priOf(item.priority);
  const safeLink = /^https?:\/\//i.test(item.link||'') ? item.link : '';
  return `
  <div class="box price-group" data-id="${item.id}">
    <div class="row" style="justify-content:space-between;">
      <div class="row" style="gap:8px;min-width:0;">
        ${item.bought ? '' : `<button data-act="cyclePri" title="点击切换优先级" style="font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid ${pri.color};color:${pri.color};">${pri.label}</button>`}
        <div style="font-weight:600;font-size:13.5px;cursor:pointer;${item.bought?'color:var(--muted);':''}" data-act="renameItem" title="点击改名">${escapeHtml(item.name)}</div>
        ${safeLink ? `<a href="${escapeHtml(safeLink)}" target="_blank" rel="noopener" title="打开购买链接" style="font-size:12px;text-decoration:none;">🔗</a>` : ''}
        <button data-act="editLink" title="${item.link?'改':'加'}购买链接" style="color:var(--faint);font-size:11px;">${item.link?'改链接':'+链接'}</button>
      </div>
      <div class="row" style="gap:10px;flex-shrink:0;">
        ${diff!==0?`<span class="mono" style="font-size:12px;color:${diff>0?'var(--expense)':'var(--income)'};">${diff>0?'↑':'↓'}${Math.abs(diffPct)}%</span>`:''}
        <button data-act="delItem" title="删除" style="color:var(--faint);font-size:12px;">🗑</button>
      </div>
    </div>
    <div class="row" style="justify-content:space-between;margin:6px 0 2px;">
      <span style="font-size:11.5px;color:var(--muted);">${item.bought ? `${item.boughtAt||''} 买到了` : ''}</span>
      ${item.bought
        ? `<button data-act="unbuy" style="font-size:11.5px;color:var(--muted);">移回待购</button>`
        : `<button class="add-btn" data-act="buy" style="padding:4px 10px;font-size:11.5px;">✓ 买到了</button>`}
    </div>
    ${prices.length===0 ? `<div class="empty" style="padding:8px 0;font-size:12px;">还没记过价格</div>` : prices.map(p=>`
    <div class="row price-row" data-pid="${p.id}" style="justify-content:space-between;font-size:12.5px;padding:4px 0;color:var(--ink-soft);cursor:pointer;" title="点击编辑这条">
      <span class="mono">${p.date}</span>
      <span class="row" style="gap:6px;">
        ${p.platform?`<span style="font-size:10.5px;color:var(--muted);">${escapeHtml(p.platform)}</span>`:''}
        ${p.sale?`<span style="font-size:10.5px;color:var(--habit);">🏷️打折</span>`:''}
        <span class="mono">RM ${fmtMoney(p.amount)}</span>
        <button data-act="delPrice" data-pid="${p.id}" title="删除这条" style="color:var(--faint);font-size:11px;">✕</button>
      </span>
    </div>`).join('')}
    <div class="row pc-row" style="margin-top:8px;">
      <span class="mono" style="color:var(--habit);">RM</span>
      <input type="text" class="mono price priceAmountInput" inputmode="decimal" placeholder="价格" value="${editingPrice?editingPrice.amount:''}" />
      <input type="date" class="priceDateInput" value="${editingPrice?editingPrice.date:todayStr()}" />
    </div>
    <div class="row" style="margin-top:8px;">
      <input type="text" class="pricePlatformInput" list="pcPlatformOptions" placeholder="在哪看到的（Shopee、Lazada…）" value="${editingPrice?.platform?escapeHtml(editingPrice.platform):''}" style="flex:1;" />
    </div>
    <div class="row" style="margin-top:8px;justify-content:space-between;">
      <label style="display:flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);cursor:pointer;">
        <input type="checkbox" class="priceSaleChk" ${editingPrice?.sale?'checked':''}> 打折价
      </label>
      <div class="row" style="gap:8px;">
        ${editingPrice?`<button data-act="cancelPriceEdit" style="font-size:11px;color:var(--muted);">取消</button>`:''}
        <button class="add-btn" data-act="${editingPrice?'savePrice':'addPrice'}" style="padding:6px 12px;font-size:12px;">${editingPrice?'保存修改':'记一次'}</button>
      </div>
    </div>
  </div>`;
}
