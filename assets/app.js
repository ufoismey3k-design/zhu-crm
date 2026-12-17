/* Zhu CRM front-end — black & gold */
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  let me = null;
  let contacts = [];
  let catFilter = '';
  let scope = 'all';
  let currentContact = null;
  let network = null;
  let page = 1, pageSize = 50;
  // calendar state
  let calYear = new Date().getFullYear(), calMonth = new Date().getMonth(); // month 0-11
  let calSelected = new Date().toISOString().slice(0, 10);
  let calEvents = [];

  // ---------- preferences (localStorage, instant apply) ----------
  const PREFS_KEY = 'zhu_crm_prefs';
  const prefs = Object.assign({ pageSize: 50, sort: 'card', density: 'comfy', scope: 'all', avatar: 'round' },
    (() => { try { return JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') || {}; } catch { return {}; } })());
  function savePrefs() { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); }
  function applyPrefs() {
    pageSize = +prefs.pageSize || 50;
    scope = ['all','shared','mine','starred'].includes(prefs.scope) ? prefs.scope : 'all';
    document.body.classList.toggle('dense', prefs.density === 'dense');
    document.body.classList.toggle('avatar-square', prefs.avatar === 'square');
    const ps = $('#pageSize'); if (ps) ps.value = String(pageSize);
    $$('.scope').forEach(b => b.classList.toggle('active', b.dataset.scope === scope));
  }

  const QUICK_TAGS = ['家人', '客户', '同事', '朋友', '供应商', '重点', '待跟进', '医疗', '跨境电商'];
  const PHONE_TYPES = [['CELL','手机'],['WORK','工作'],['HOME','住宅'],['FAX','传真'],['OTHER','其他']];
  const EMAIL_TYPES = [['INTERNET','邮箱'],['WORK','工作'],['HOME','个人']];
  const ADR_TYPES = [['HOME','住宅'],['WORK','单位'],['OTHER','其他']];
  const IM_TYPES = [['QQ','QQ'],['WECHAT','微信'],['SKYPE','Skype'],['HANGOUTS','环聊'],['WINDOWSLIVE','Windows Live'],['YAHOO','雅虎'],['AIM','AIM'],['ICQ','ICQ'],['JABBER','Jabber']];
  const REL_TYPES = [['SISTER','姐妹'],['BROTHER','兄弟'],['SPOUSE','配偶'],['FATHER','父亲'],['MOTHER','母亲'],['CHILD','子女'],['FRIEND','朋友'],['MANAGER','经理'],['ASSISTANT','助理'],['CONTACT','客户'],['RELATED','其他']];
  const opts = (pairs, cur) => pairs.map(([v, l]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${l}</option>`).join('');
  const typeLabel = (pairs, v) => (pairs.find(x => x[0] === String(v || '').toUpperCase())?.[1]) || v || '';

  const api = async (path, opts = {}) => {
    const r = await fetch('api/' + path, { credentials: 'same-origin', ...opts });
    const ct = r.headers.get('content-type') || '';
    const data = ct.includes('json') ? await r.json() : {};
    if (r.status === 401 && !path.startsWith('auth')) { location.reload(); throw new Error('unauthorized'); }
    return { ok: r.ok, data };
  };
  const post = (path, body) => api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const del = (path, body) => api(path, { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const toast = (msg) => { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); setTimeout(() => t.classList.remove('show'), 2200); };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const initial = (name) => (name || '?').trim().charAt(0);
  const photoUrl = (uid, v = '') => `api/photo.php?action=raw&uid=${encodeURIComponent(uid)}${v ? '&v=' + v : ''}`;

  // ---------- unsaved-changes guard ----------
  // dirty  = current drawer has edits not yet written to the address book
  // synced = a save succeeded during this drawer session (=> "已同步" on leave)
  let dirty = false;
  let synced = false;
  const markDirty = () => { dirty = true; synced = false; };
  const clearDirty = () => { dirty = false; };
  function hardCloseDrawer() { $('#drawerMask').hidden = true; $('#drawer').hidden = true; }

  // Called by every "leave" action (close drawer / cancel edit). Pure viewing never prompts.
  function attemptLeave(doLeave) {
    if (!dirty) {
      if (synced) { toast('已同步 ✓'); synced = false; }
      doLeave();
      return;
    }
    showLeaveConfirm(doLeave);
  }

  function showLeaveConfirm(doLeave) {
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>有未保存的修改</h3>
      <p class="muted" style="line-height:1.7;margin-bottom:4px">你改动了这位联系人的资料，还没写进通讯录。<br>要保存更新后再离开吗？</p>
      <div class="modal-actions">
        <button class="btn-sm" id="lvCancel">继续编辑</button>
        <button class="btn-sm" id="lvDiscard">放弃修改</button>
        <button class="btn-gold" id="lvSave" style="width:auto">保存并离开</button>
      </div>`;
    $('#modalMask').hidden = false;
    $('#lvCancel').onclick = () => { $('#modalMask').hidden = true; };
    $('#lvDiscard').onclick = () => { $('#modalMask').hidden = true; clearDirty(); synced = false; doLeave(); };
    $('#lvSave').onclick = async () => {
      const ok = await saveCurrent();
      if (ok) { $('#modalMask').hidden = true; toast('已同步 ✓'); doLeave(); }
    };
  }

  async function saveCurrent() {
    if ($('#editForm')) return submitEdit(currentContact);
    if ($('#metaNotes')) return submitMeta(currentContact);
    return true;
  }

  // Close the top modal; guard unsaved edits in the expanded editor
  function closeModalWithGuard() {
    const isEdit = $('#modalBox')?.classList.contains('modal-edit');
    const doClose = () => { $('#modalMask').hidden = true; $('#modalBox').className = 'modal'; };
    if (isEdit) attemptLeave(doClose);
    else doClose();
  }

  // Browser-level backstop (refresh / close tab). Native text only; drawer leaves use attemptLeave.
  window.addEventListener('beforeunload', (e) => {
    if (dirty) { e.preventDefault(); e.returnValue = ''; }
  });

  // ---------- login ----------
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('#loginErr'); err.textContent = '';
    const username = $('#loginUser').value, password = $('#loginPass').value;
    const { ok, data } = await post('auth.php?action=login', { username, password });
    if (ok) { $('#loginView').hidden = true; $('#appView').hidden = false; boot(); }
    else err.textContent = data.error || '登录失败';
  });
  $('#logoutBtn').addEventListener('click', async () => { await api('auth.php?action=logout'); location.reload(); });

  async function boot() {
    const { ok, data } = await api('auth.php?action=me');
    if (!ok) { $('#appView').hidden = true; $('#loginView').hidden = false; return; }
    me = data; $('#userName').textContent = me.displayname;
    applyPrefs();
    bindTabs(); bindContacts(); bindCalendarControls(); await loadContacts();
    // PWA start_url / deep link: ?tab=calendar etc.
    const startTab = new URLSearchParams(location.search).get('tab');
    if (startTab) switchTab(startTab);
  }

  function switchTab(name) {
    const t = $$('.tab').find(x => x.dataset.tab === name);
    if (!t) return;
    $$('.tab').forEach(x => x.classList.remove('active'));
    $$('.tab-panel').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    $('#tab-' + name).classList.add('active');
    if (name === 'graph') loadGraph();
    if (name === 'deals') loadDeals();
    if (name === 'timeline') loadTimeline();
    if (name === 'calendar') loadCalendar();
  }

  function bindTabs() {
    $$('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
  }

  // ---------- contacts ----------
  function bindContacts() {
    $('#scopeSwitch').addEventListener('click', e => {
      const b = e.target.closest('.scope'); if (!b) return;
      $$('.scope').forEach(x => x.classList.remove('active')); b.classList.add('active');
      scope = b.dataset.scope; prefs.scope = scope; savePrefs(); page = 1; loadContacts();
    });
    let timer;
    $('#searchInput').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { page = 1; loadContacts(); }, 250); });
    $('#catBar').addEventListener('click', e => {
      const c = e.target.closest('.cat-chip'); if (!c) return;
      catFilter = (catFilter === c.dataset.cat) ? '' : c.dataset.cat;
      page = 1; loadContacts();
    });
    $('#pageSize').addEventListener('change', e => { pageSize = +e.target.value; prefs.pageSize = pageSize; savePrefs(); page = 1; loadContacts(); });
    $('#prevPage').addEventListener('click', () => { if (page > 1) { page--; loadContacts(); } });
    $('#nextPage').addEventListener('click', () => { page++; loadContacts(); });
  }

  async function loadContacts() {
    const q = $('#searchInput').value.trim();
    const { ok, data } = await api(`contacts.php?action=list&q=${encodeURIComponent(q)}&cat=${encodeURIComponent(catFilter)}&scope=${scope}&sort=${prefs.sort}&page=${page}&pageSize=${pageSize}`);
    if (!ok) return;
    contacts = data.contacts;                 // only the current page — tiny payload
    const total = data.total;
    const pages = data.pages || Math.max(1, Math.ceil(total / pageSize));
    // category bar with quick tags pinned (counts reflect ALL matches, not just this page)
    const cats = Object.entries(data.categories).slice(0, 20);
    $('#catBar').innerHTML =
      `<span class="cat-label">快捷</span>` +
      QUICK_TAGS.map(t => `<button class="cat-chip quick ${catFilter === t ? 'active' : ''}" data-cat="${esc(t)}">${esc(t)}</button>`).join('') +
      (cats.length ? `<span class="cat-label">已有</span>` + cats.map(([n, c]) => `<button class="cat-chip ${catFilter === n ? 'active' : ''}" data-cat="${esc(n)}">${esc(n)} ${c}</button>`).join('') : '');

    if (page > pages) { page = pages; return loadContacts(); } // clamp & refetch
    const start = (page - 1) * pageSize;
    const shown = contacts;
    $('#resultCount').textContent = `${total} 位 · 第 ${page}/${pages} 页`;
    $('#pageInfo').textContent = `${total ? start + 1 : 0}–${Math.min(start + pageSize, total)} / ${total}`;
    $('#prevPage').disabled = page <= 1;
    $('#nextPage').disabled = page >= pages;

    const grid = $('#contactGrid');
    if (!total) { grid.innerHTML = '<div class="empty">没有匹配的联系人</div>'; return; }
    grid.innerHTML = shown.map(c => {
      const tel = c.tel[0]?.number || '';
      const vis = c.visibility === 'shared' ? '<span class="badge shared">公</span>' : '';
      const star = c.starred ? '<span class="badge star">★</span>' : '';
      return `<div class="contact-card" data-id="${c.id}" data-uid="${esc(c.uid)}">
        <div class="cc-badges">${star}${vis}</div>
        <div class="cc-head"><div class="cc-avatar">${esc(initial(c.name))}</div><div style="min-width:0"><div class="cc-name">${esc(c.name)}</div><div class="cc-org">${esc(c.org || c.title || '')}</div></div></div>
        <div class="cc-tel">${esc(tel)}</div>
        ${c.categories.length ? `<div class="cc-tags">${c.categories.slice(0, 3).map(t => `<span class="cc-tag">${esc(t)}</span>`).join('')}</div>` : ''}
      </div>`;
    }).join('');
    $$('.contact-card').forEach(el => el.addEventListener('click', () => openContact(+el.dataset.id)));
    $$('#catBar .cat-chip').forEach(x => x.classList.toggle('active', x.dataset.cat === catFilter));
  }

  // ---------- drawer / detail ----------
  function openDrawer() { $('#drawerMask').hidden = false; $('#drawer').hidden = false; }
  function closeDrawer() { attemptLeave(hardCloseDrawer); }
  // reset per-contact guard state whenever a new detail is shown
  function resetGuard() { dirty = false; synced = false; }
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#drawerMask').addEventListener('click', closeDrawer);

  async function openContact(id, refresh = false) {
    const { ok, data } = await api(`contacts.php?action=get&id=${id}`);
    if (!ok) return;
    currentContact = data.contact;
    if (!refresh) resetGuard();
    renderDetail(false);
  }

  // viewMode = false -> display, true -> edit form
  function renderDetail(edit) {
    const c = currentContact;
    const tels = c.tel.map(t => `<div class="d-info-row"><span class="ic">☎</span><span>${esc(t.number)} <span class="muted">· ${esc(t.type)}</span></span></div>`).join('');
    const emails = c.email.map(e => `<div class="d-info-row"><span class="ic">✉</span><span>${esc(e)}</span></div>`).join('');
    // vCard fields (sync to phone) — assembled once for view mode
    const vcardBlock = `
      <div class="d-sec vcard-sec">
        <h3>◈ 手机通讯录资料 <span class="sync-tag">↕ 同步手机</span></h3>
        ${(c.org || c.title) ? `<div class="d-info-row"><span class="ic">▦</span><span>${esc([c.org, c.title].filter(Boolean).join(' · '))}</span></div>` : ''}
        ${tels || '<div class="muted">无电话</div>'}
        ${emails}
        ${(c.addresses || []).map(a => {
          const parts = [a.street, a.city, a.region, a.postal, a.country].filter(Boolean).join(' ');
          return parts ? `<div class="d-info-row"><span class="ic">⌖</span><span>${esc(parts)} <span class="muted">· ${esc(typeLabel(ADR_TYPES, a.type))}</span></span></div>` : '';
        }).join('')}
        ${(c.ims || []).map(im => `<div class="d-info-row"><span class="ic">◈</span><span>${esc(typeLabel(IM_TYPES, im.type))}: ${esc(im.value)}</span></div>`).join('')}
        ${c.bday ? `<div class="d-info-row"><span class="ic">◷</span><span>生日 ${esc(c.bday)}</span></div>` : ''}
        ${(c.related || []).map(r => `<div class="d-info-row"><span class="ic">⚭</span><span>${esc(typeLabel(REL_TYPES, r.type))} · ${esc(r.name)}</span></div>`).join('')}
        ${c.url ? `<div class="d-info-row"><span class="ic">↗</span><span>${esc(c.url)}</span></div>` : ''}
        ${c.note ? `<div class="d-info-row"><span class="ic">▤</span><span style="white-space:pre-wrap">${esc(c.note)}</span></div>` : ''}
        ${(!c.org && !c.title && !c.tel.length && !c.email.length && !(c.addresses||[]).length && !c.bday && !c.note) ? '<div class="muted">暂无资料，点「编辑资料」补充</div>' : ''}
      </div>`;
    const logs = c.interactions.map(i => `<div class="log-item"><span class="log-kind">${esc(i.kind)}</span>${esc(i.content)}<div class="log-meta">${esc(i.author)} · ${esc(i.happened_at)} <a href="#" class="log-del" data-id="${i.id}" style="color:var(--red);float:right">删除</a></div></div>`).join('') || '<div class="muted">还没有交流记录</div>';
    const deals = c.deals.map(d => `<div class="log-item"><b>${esc(d.title)}</b> <span class="muted">· ${esc(d.kind)}</span>${d.amount ? ` <span style="color:var(--gold2)">¥${d.amount}</span>` : ''}<div class="log-meta">${esc(d.author)} · ${esc(d.created_at)}</div></div>`).join('') || '<div class="muted">暂无</div>';

    const hero = `
      <div class="d-hero">
        <img class="d-photo" id="dPhoto" src="${photoUrl(c.uid, Date.now())}" alt="" onerror="this.style.display='none'">
        <div class="d-avatar" id="dAvatar">${esc(initial(c.name))}</div>
        <div class="d-name">${esc(c.name)}</div>
        ${c.org || c.title ? `<div class="d-org">${esc([c.org, c.title].filter(Boolean).join(' · '))}</div>` : ''}
        <div class="d-hero-actions">
          <button class="btn-sm" id="editBtn">${edit ? '✕ 取消编辑' : '✎ 编辑资料'}</button>
          ${!edit ? `<button class="btn-sm" id="expandBtn">⤢ 放大</button>` : ''}
          <button class="btn-sm" id="avatarBtn">◈ 头像</button>
        </div>
      </div>`;

    if (edit) {
      $('#drawerBody').innerHTML = hero + editFormHtml(c);
      openDrawer();
      bindEditForm();
    } else {
      $('#drawerBody').innerHTML = hero + vcardBlock + `
        <div class="crm-divider"><span>ZHU CRM · 协作信息</span></div>
        <div class="d-sec">
          <h3>◈ 分组标签</h3>
          <div class="tag-edit" id="tagEdit">${c.categories.map(t => `<span class="t" data-tag="${esc(t)}">${esc(t)}</span>`).join('')}</div>
          <div class="quick-tags">${QUICK_TAGS.slice(0, 6).map(t => `<button class="qtag" data-qtag="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>
          <div class="tag-add"><input id="tagInput" placeholder="自定义标签，回车添加"><button class="btn-sm" id="tagAddBtn">添加</button></div>
        </div>
        <div class="d-sec">
          <h3>◈ 归属与可见</h3>
          <div class="vis-row">
            <button class="vis-btn ${c.visibility === 'private' ? 'on' : ''}" data-v="private">私客 · 仅自己</button>
            <button class="vis-btn ${c.visibility === 'shared' ? 'on' : ''}" data-v="shared">公客 · 家人可见</button>
            <button class="vis-btn ${c.starred ? 'on' : ''}" data-v="star">★ 星标</button>
          </div>
          <div id="metaNotes">
            ${(c.note_blocks || [{label:'',text:''}]).map((b, i) => metaBlockHtml(b, i)).join('')}
          </div>
          <div class="meta-actions">
            <button class="btn-sm" id="addMetaBlock">+ 加一栏</button>
            <button class="btn-sm btn-gold-solid" id="saveMeta">保存私人备忘</button>
          </div>
        </div>
        <div class="d-sec">
          <h3>◈ 交流记录</h3>
          ${logs}
          <div class="add-log"><select id="logKind"><option value="note">备注</option><option value="call">电话</option><option value="wechat">微信</option><option value="meeting">会面</option><option value="visit">拜访</option><option value="email">邮件</option></select></div>
          <div class="date-form">
            <select id="logYear"></select><span>年</span><select id="logMonth"></select><span>月</span><select id="logDay"></select><span>日</span>
            <button type="button" class="time-btn" id="logTimeBtn" title="点击用时钟选时间">🕐 <b id="logTimeVal">09:00</b></button>
          </div>
          <div class="tag-add" style="margin-top:8px"><input id="logContent" placeholder="记录这次交流…"><button class="btn-sm" id="addLogBtn">记一笔</button></div>
        </div>
        <div class="d-sec"><h3>◈ 相关资产</h3>${deals}</div>
        <div class="d-sec">
          <h3>◈ 文件与附件 <span class="muted" style="font-size:11px;font-weight:400">合同 / 报销单 / 保证书 / 图片</span></h3>
          <div id="attachList"><div class="muted">载入中…</div></div>
          <div class="attach-add">
            <select id="attachKind"><option>合同</option><option>报销单</option><option>保证书</option><option>图片</option><option>证件</option><option selected>其他</option></select>
            <input id="attachNote" placeholder="备注（可选）">
            <label class="btn-sm upload-label">＋ 添加文件<input type="file" id="attachInput" multiple hidden></label>
          </div>
        </div>`;
      openDrawer();
      initDateSelects();
      bindDrawer();
    }
  }

  // Full vCard edit form — shared by drawer edit mode and the expanded modal
  function editFormHtml(c) {
    return `<form id="editForm">
      <div class="d-sec">
        <h3>◈ 姓名</h3>
        <label class="ef"><span>显示姓名</span><input name="fn" value="${esc(c.name)}"></label>
        <div class="ef-row">
          <label class="ef"><span>姓</span><input name="lastName" value="${esc(c.lastName || '')}"></label>
          <label class="ef"><span>名</span><input name="firstName" value="${esc(c.firstName || '')}"></label>
        </div>
        <div class="ef-row">
          <label class="ef"><span>姓名拼音(姓)</span><input name="phoneticLast" value="${esc(c.phoneticLast || '')}"></label>
          <label class="ef"><span>姓名拼音(名)</span><input name="phoneticFirst" value="${esc(c.phoneticFirst || '')}"></label>
        </div>
        <label class="ef"><span>昵称</span><input name="nickname" value="${esc(c.nickname || '')}"></label>
      </div>
      <div class="d-sec">
        <h3>◈ 电话 <button type="button" class="mini-add" data-add="phones">+ 加电话</button></h3>
        <div id="phonesBox">${(c.phones || c.tel.map(t => ({number:t.number,type:t.type,pref:t.pref})) || []).map((p,i) => phoneRow(p,i)).join('')}</div>
      </div>
      <div class="d-sec">
        <h3>◈ 邮件 <button type="button" class="mini-add" data-add="emails">+ 加邮件</button></h3>
        <div id="emailsBox">${(c.emails || []).map((e,i) => emailRow(e,i)).join('')}</div>
      </div>
      <div class="d-sec">
        <h3>◈ 公司与职位</h3>
        <label class="ef"><span>公司</span><input name="org" value="${esc(c.org || '')}"></label>
        <label class="ef"><span>职位</span><input name="title" value="${esc(c.title || '')}"></label>
      </div>
      <div class="d-sec">
        <h3>◈ 地址 <button type="button" class="mini-add" data-add="addresses">+ 加地址</button></h3>
        <div id="addressesBox">${(c.addresses || []).map((a,i) => addressRow(a,i)).join('')}</div>
      </div>
      <div class="d-sec">
        <h3>◈ 即时消息 <button type="button" class="mini-add" data-add="ims">+ 加账号</button></h3>
        <div id="imsBox">${(c.ims || []).map((im,i) => imRow(im,i)).join('')}</div>
      </div>
      <div class="d-sec">
        <h3>◈ 关联人 <button type="button" class="mini-add" data-add="related">+ 加关联</button></h3>
        <div id="relatedBox">${(c.related || []).map((r,i) => relatedRow(r,i)).join('')}</div>
      </div>
      <div class="d-sec">
        <h3>◈ 其他</h3>
        <label class="ef"><span>生日 (YYYY-MM-DD)</span><input name="bday" value="${esc(c.bday || '')}" placeholder="1990-05-15"></label>
        <label class="ef"><span>网站</span><input name="url" value="${esc(c.url || '')}" placeholder="https://"></label>
        <label class="ef"><span>备注</span><textarea class="note-area" name="vnote" placeholder="跟手机通讯录的备注同步">${esc(c.note || '')}</textarea></label>
      </div>
      <div class="d-sec" style="position:sticky;bottom:0;background:var(--bg2)">
        <button type="submit" class="btn-gold" style="width:100%">保存到通讯录并同步手机</button>
      </div>
    </form>`;
  }

  // private memo block (label + text), used in view mode
  function metaBlockHtml(b, i) {
    return `<div class="meta-block" data-i="${i}">
      <div class="mb-head"><input class="mb-label" value="${esc(b.label || '')}" placeholder="栏目标题，如：偏好 / 禁忌 / 重要事项"><button type="button" class="mb-del" title="删除此栏">×</button></div>
      <textarea class="mb-text" placeholder="内容…">${esc(b.text || '')}</textarea>
    </div>`;
  }

  // field row builders
  function phoneRow(p, i) {
    return `<div class="rep-row" data-kind="phones"><select class="r-type">${opts(PHONE_TYPES, p.type)}</select><input class="r-val" value="${esc(p.number)}" placeholder="号码"><button type="button" class="r-del">×</button></div>`;
  }
  function emailRow(e, i) {
    return `<div class="rep-row" data-kind="emails"><select class="r-type">${opts(EMAIL_TYPES, e.type)}</select><input class="r-val" value="${esc(e.address)}" placeholder="邮箱"><button type="button" class="r-del">×</button></div>`;
  }
  function addressRow(a, i) {
    return `<div class="rep-block" data-kind="addresses">
      <div class="rep-head"><select class="r-type">${opts(ADR_TYPES, a.type)}</select><button type="button" class="r-del">×</button></div>
      <input class="a-street" value="${esc(a.street || '')}" placeholder="街道/详细地址">
      <div class="ef-row"><input class="a-city" value="${esc(a.city || '')}" placeholder="城市"><input class="a-region" value="${esc(a.region || '')}" placeholder="省/区"></div>
      <div class="ef-row"><input class="a-postal" value="${esc(a.postal || '')}" placeholder="邮编"><input class="a-country" value="${esc(a.country || '')}" placeholder="国家"></div>
    </div>`;
  }
  function imRow(im, i) {
    return `<div class="rep-row" data-kind="ims"><select class="r-type">${opts(IM_TYPES, im.type)}</select><input class="r-val" value="${esc(im.value)}" placeholder="账号"><button type="button" class="r-del">×</button></div>`;
  }
  function relatedRow(r, i) {
    return `<div class="rep-row" data-kind="related"><select class="r-type">${opts(REL_TYPES, r.type)}</select><input class="r-val rel-name" autocomplete="off" value="${esc(r.name)}" placeholder="输入姓名自动匹配…"><button type="button" class="r-del">×</button></div>`;
  }

  let logTime = '09:00';
  function initDateSelects() {
    const now = new Date();
    const fill = (sel, from, to, cur, pad = false) => {
      if (!sel) return;
      let h = '';
      for (let i = from; i <= to; i++) { const v = pad ? String(i).padStart(2, '0') : i; h += `<option value="${v}" ${i === cur ? 'selected' : ''}>${v}</option>`; }
      sel.innerHTML = h;
    };
    fill($('#logYear'), now.getFullYear() - 2, now.getFullYear() + 1, now.getFullYear());
    fill($('#logMonth'), 1, 12, now.getMonth() + 1);
    fill($('#logDay'), 1, 31, now.getDate());
    logTime = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    const tv = $('#logTimeVal'); if (tv) tv.textContent = logTime;
    if ($('#logTimeBtn')) $('#logTimeBtn').onclick = () => openTimePicker(logTime, (hh, mm) => {
      logTime = `${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}`;
      $('#logTimeVal').textContent = logTime;
    });
  }
  function selectedDateTime() {
    return `${$('#logYear').value}-${String($('#logMonth').value).padStart(2, '0')}-${String($('#logDay').value).padStart(2, '0')} ${logTime}:00`;
  }

  function bindEditForm() {
    const c = currentContact;
    // "取消编辑" — discard edits (with guard) by reloading the pristine contact
    if ($('#editBtn')) $('#editBtn').onclick = () => attemptLeave(() => openContact(c.id, true));
    // add/remove repeatable rows
    $$('.mini-add').forEach(b => b.onclick = () => {
      const kind = b.dataset.add;
      const map = { phones: () => phoneRow({number:'',type:'CELL'}), emails: () => emailRow({address:'',type:'INTERNET'}), addresses: () => addressRow({type:'HOME'}), ims: () => imRow({value:'',type:'QQ'}), related: () => relatedRow({name:'',type:'SISTER'}) };
      $('#' + kind + 'Box').insertAdjacentHTML('beforeend', map[kind]());
      bindRowDeletes();
      markDirty();
    });
    function bindRowDeletes() {
      $$('.rep-row .r-del, .rep-block .r-del').forEach(x => x.onclick = () => { x.closest('.rep-row, .rep-block').remove(); markDirty(); });
    }
    bindRowDeletes();
    if ($('#avatarBtn')) $('#avatarBtn').onclick = () => openAvatarPicker(c);
    $('#editForm').onsubmit = async (e) => { e.preventDefault(); await submitEdit(c); };
    // any field edit marks the drawer dirty
    $('#editForm').addEventListener('input', markDirty);
    $('#editForm').addEventListener('change', markDirty);
    bindRelatedAutocomplete();
  }

  // Autocomplete for "关联人" name inputs — searches the whole address book (tiny payload).
  function bindRelatedAutocomplete() {
    const box = $('#relatedBox');
    if (!box) return;
    let timer = null;
    let seq = 0;
    const closeLists = () => $$('.rel-suggest', box).forEach(x => x.remove());

    box.addEventListener('input', (e) => {
      const input = e.target.closest('.rel-name');
      if (!input) return;
      clearTimeout(timer);
      const val = input.value.trim();
      // remove any existing suggestion attached to this input
      let list = input.parentElement.querySelector('.rel-suggest');
      if (list) list.remove();
      if (val.length < 1) return;
      const mySeq = ++seq;
      timer = setTimeout(async () => {
        const { ok, data } = await api(`contacts.php?action=qs&q=${encodeURIComponent(val)}`);
        if (!ok || mySeq !== seq || !input.isConnected) return;
        const items = (data.items || []).filter(x => x.uid !== (currentContact?.uid || ''));
        if (!items.length) return;
        list = document.createElement('div');
        list.className = 'rel-suggest';
        list.innerHTML = items.map((it, i) =>
          `<div class="rel-opt" data-i="${i}"><b>${esc(it.name)}</b>${it.org ? `<span>${esc(it.org)}</span>` : ''}${it.tel ? `<span class="ro-tel">${esc(it.tel)}</span>` : ''}</div>`
        ).join('');
        input.parentElement.appendChild(list);
        list.querySelectorAll('.rel-opt').forEach(opt => {
          opt.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            input.value = items[+opt.dataset.i].name;
            markDirty();
            list.remove();
          });
        });
      }, 220);
    });

    // close suggestions when clicking elsewhere in the drawer
    box.addEventListener('focusout', (e) => {
      setTimeout(() => { if (!box.contains(document.activeElement)) closeLists(); }, 150);
    });
  }

  // Collect the full edit form and write to the address book (shared by submit button + leave guard)
  async function submitEdit(c) {
    const f = $('#editForm');
    if (!f) return false;
    const val = (n) => f.elements[n]?.value || '';
    const collect = (kind, fn) => $$(('#' + kind + 'Box') ? '#' + kind + 'Box > *' : '#none').length
      ? $$('#' + kind + 'Box > *').map(fn).filter(Boolean) : [];
    const payload = {
      id: c.id, uid: c.uid,
      expected_etag: c.etag || '', force: !!submitEdit._force,
      fn: val('fn'), lastName: val('lastName'), firstName: val('firstName'),
      phoneticLast: val('phoneticLast'), phoneticFirst: val('phoneticFirst'),
      nickname: val('nickname'), org: val('org'), title: val('title'),
      bday: val('bday'), url: val('url'), note: val('vnote'),
      categories: c.categories,
      phones: collect('phones', row => { const n = row.querySelector('.r-val').value.trim(); return n ? { number: n, type: row.querySelector('.r-type').value } : null; }),
      emails: collect('emails', row => { const n = row.querySelector('.r-val').value.trim(); return n ? { address: n, type: row.querySelector('.r-type').value } : null; }),
      addresses: collect('addresses', row => {
        const g = cls => row.querySelector('.' + cls)?.value || '';
        const o = { type: row.querySelector('.r-type').value, street: g('a-street'), city: g('a-city'), region: g('a-region'), postal: g('a-postal'), country: g('a-country') };
        return Object.values(o).slice(1).some(Boolean) ? o : null;
      }),
      ims: collect('ims', row => { const n = row.querySelector('.r-val').value.trim(); return n ? { value: n, type: row.querySelector('.r-type').value } : null; }),
      related: collect('related', row => { const n = row.querySelector('.r-val').value.trim(); return n ? { name: n, type: row.querySelector('.r-type').value } : null; }),
    };
    const r = await post('save.php', payload);
    if (r.data && r.data.conflict) {
      if (!submitEdit._conflictShown) {
        submitEdit._conflictShown = true;
        const s = r.data.server || {};
        const fmtTel = (s.tel || []).map(t => t.number).join('、') || '无';
        $('#modalBox').className = 'modal';
        $('#modalBox').innerHTML = `
          <h3>⚠ 出现冲突</h3>
          <p class="muted" style="line-height:1.7">这位联系人在你编辑时被手机同步更新了。为避免覆盖手机上的改动，请选择：</p>
          <div class="conflict-box"><b>手机最新版本</b><div>姓名：${esc(s.name || '')}</div><div>公司职位：${esc([s.org, s.title].filter(Boolean).join(' · ') || '无')}</div><div>电话：${esc(fmtTel)}</div><div>备注：${esc(s.note || '无')}</div></div>
          <div class="modal-actions">
            <button class="btn-sm" id="cfUseServer">用手机版本</button>
            <button class="btn-gold" id="cfMine" style="width:auto">仍用我的覆盖</button>
          </div>`;
        $('#modalMask').hidden = false;
        $('#cfUseServer').onclick = async () => {
          $('#modalMask').hidden = true;
          submitEdit._force = false; submitEdit._conflictShown = false;
          await openContact(c.id, true);
          toast('已载入手机最新版本');
        };
        $('#cfMine').onclick = async () => {
          $('#modalMask').hidden = true;
          submitEdit._force = true; submitEdit._conflictShown = false;
          await submitEdit(c);
          submitEdit._force = false;
        };
      }
      return false;
    }
    if (r.ok) {
      clearDirty(); synced = true;
      toast('已保存并同步到手机');
      const bigWasOpen = $('#modalBox')?.classList.contains('modal-edit');
      await openContact(c.id, true); await loadContacts();
      synced = true; // openContact reset the guard; mark this session as synced
      if (bigWasOpen) await openBig(currentContact); // refresh expanded editor in place
      return true;
    }
    toast(r.error || '保存失败');
    return false;
  }

  // Collect structured private memo blocks from the drawer
  function collectMetaBlocks() {
    return $$('#metaNotes .meta-block').map(b => ({
      label: b.querySelector('.mb-label')?.value || '',
      text: b.querySelector('.mb-text')?.value || '',
    }));
  }

  // Save private memo (uid/visibility/starred/note_blocks) — shared by the button + leave guard
  async function submitMeta(c) {
    const r = await post('contacts.php?action=meta', {
      uid: c.uid, visibility: c.visibility, starred: c.starred,
      note_blocks: collectMetaBlocks(),
    });
    if (r.ok) {
      clearDirty(); synced = true;
      toast('私人备忘已保存');
      return true;
    }
    toast('保存失败');
    return false;
  }

  function bindDrawer() {
    const c = currentContact;
    // entering edit view discards the memo field — guard unsaved memo edits
    $('#editBtn').onclick = () => attemptLeave(() => renderDetail(true));
    const saveTags = async (cats) => {
      const r = await post('tags.php', { id: c.id, uid: c.uid, categories: cats });
      if (r.ok) { c.categories = cats; toast('标签已同步到手机'); openContact(c.id, true); }
      else toast('保存失败');
    };
    $('#tagAddBtn').onclick = () => { const v = $('#tagInput').value.trim(); if (v) saveTags([...new Set([...c.categories, v])]); };
    $('#tagInput').onkeydown = e => { if (e.key === 'Enter') $('#tagAddBtn').click(); };
    $$('#tagEdit .t').forEach(t => t.onclick = () => saveTags(c.categories.filter(x => x !== t.dataset.tag)));
    $$('.qtag').forEach(b => b.onclick = () => saveTags([...new Set([...c.categories, b.dataset.qtag])]));
    $$('.vis-btn').forEach(b => b.onclick = async () => {
      const payload = { uid: c.uid, visibility: c.visibility, starred: c.starred, note_blocks: collectMetaBlocks() };
      if (b.dataset.v === 'shared' || b.dataset.v === 'private') payload.visibility = b.dataset.v;
      else payload.starred = c.starred ? 0 : 1;
      const r = await post('contacts.php?action=meta', payload);
      if (r.ok) { toast('已保存'); openContact(c.id, true); loadContacts(); }
    });
    // private memo blocks: add / delete / dirty tracking
    if ($('#metaNotes')) {
      $('#metaNotes').addEventListener('input', markDirty);
      $('#metaNotes').addEventListener('click', (e) => {
        const del = e.target.closest('.mb-del');
        if (del) { del.closest('.meta-block').remove(); markDirty(); }
      });
    }
    if ($('#addMetaBlock')) $('#addMetaBlock').onclick = () => {
      $('#metaNotes').insertAdjacentHTML('beforeend', metaBlockHtml({label:'',text:''}, $$('#metaNotes .meta-block').length));
      markDirty();
    };
    $('#saveMeta').onclick = async () => { await submitMeta(c); };
    $('#addLogBtn').onclick = async () => {
      const content = $('#logContent').value.trim(); if (!content) return;
      const r = await post('data.php?action=interactions', { uid: c.uid, kind: $('#logKind').value, content, happened_at: selectedDateTime() });
      if (r.ok) { toast('已记录'); openContact(c.id, true); }
    };
    $$('.log-del').forEach(a => a.onclick = async e => {
      e.preventDefault();
      const r = await del('data.php?action=interactions', { id: +a.dataset.id });
      if (r.ok) { toast('已删除'); openContact(c.id, true); }
    });
    if ($('#avatarBtn')) $('#avatarBtn').onclick = () => openAvatarPicker(c);
    if ($('#expandBtn')) $('#expandBtn').onclick = () => openBig(c);
    // attachments
    loadAttachments(c);
    if ($('#attachInput')) $('#attachInput').onchange = async (e) => {
      const files = [...e.target.files];
      if (!files.length) return;
      const kind = $('#attachKind')?.value || '其他';
      const note = $('#attachNote')?.value || '';
      let okCount = 0;
      for (const file of files) {
        const fd = new FormData();
        fd.append('uid', c.uid); fd.append('file', file);
        fd.append('kind', kind); fd.append('note', note);
        const r = await api('file.php', { method: 'POST', body: fd }).catch(() => ({ ok: false }));
        if (r.ok) okCount++;
      }
      e.target.value = '';
      if (okCount) { toast(`已添加 ${okCount} 个附件`); loadAttachments(c); }
      else toast('上传失败');
    };
  }

  // ---------- file attachments ----------
  async function loadAttachments(c) {
    const box = $('#attachList');
    if (!box) return;
    const { ok, data } = await api(`file.php?action=list&uid=${encodeURIComponent(c.uid)}`);
    if (!ok) { box.innerHTML = '<div class="muted">载入失败</div>'; return; }
    const items = data.items || [];
    const imgIdx = [];
    items.forEach((f, i) => { if ((f.mime || '').startsWith('image/')) imgIdx.push(i); });
    box.innerHTML = items.length ? items.map((f, i) => {
      const kb = f.size > 1048576 ? (f.size / 1048576).toFixed(1) + 'MB' : Math.max(1, Math.round(f.size / 1024)) + 'KB';
      const isImg = (f.mime || '').startsWith('image/');
      return `<div class="attach-item" data-id="${f.id}" data-idx="${i}">
        <span class="ai-ic">${isImg ? '🖼' : '📄'}</span>
        <div class="ai-body"><a href="api/file.php?action=download&id=${f.id}" ${isImg ? 'class="ai-preview"' : 'target="_blank"'}>${esc(f.orig_name)}</a>
          <div class="ai-meta">${esc(f.kind)} · ${kb} · ${esc(f.uploader || '')} ${f.note ? '· ' + esc(f.note) : ''}</div></div>
        <a href="#" class="ai-del" title="删除">×</a>
      </div>`;
    }).join('') : '<div class="muted">还没有附件</div>';
    $$('#attachList .ai-del').forEach(a => a.onclick = async (e) => {
      e.preventDefault();
      const id = +a.closest('.attach-item').dataset.id;
      await del('file.php', { id });
      toast('已删除附件'); loadAttachments(c);
    });
    $$('#attachList .ai-preview').forEach(a => a.onclick = (e) => {
      e.preventDefault();
      const i = +a.closest('.attach-item').dataset.idx;
      openLightbox(items, imgIdx.indexOf(i) < 0 ? 0 : imgIdx.indexOf(i), imgIdx);
    });
  }

  // lightbox for image attachments (prev/next/close)
  function openLightbox(items, pos, imgIdx) {
    const show = (p) => {
      if (p < 0) p = imgIdx.length - 1;
      if (p >= imgIdx.length) p = 0;
      const f = items[imgIdx[p]];
      $('#lightboxBox').innerHTML = `
        <button class="lb-close" id="lbClose">×</button>
        <img src="api/file.php?action=download&id=${f.id}" alt="${esc(f.orig_name)}">
        <div class="lb-cap">${esc(f.orig_name)} <span>${p + 1} / ${imgIdx.length}</span></div>
        ${imgIdx.length > 1 ? '<button class="lb-nav lb-prev" id="lbPrev">‹</button><button class="lb-nav lb-next" id="lbNext">›</button>' : ''}`;
      $('#lbClose').onclick = () => { $('#lightboxMask').hidden = true; };
      if ($('#lbPrev')) $('#lbPrev').onclick = () => show(p - 1);
      if ($('#lbNext')) $('#lbNext').onclick = () => show(p + 1);
    };
    show(pos);
    $('#lightboxMask').hidden = false;
  }

  // ---------- big detail modal = full editor + relationship map ----------
  async function openBig(c) {
    $('#modalBox').className = 'modal modal-big modal-edit';
    $('#modalBox').innerHTML = `
      <button class="drawer-close" id="bigClose">×</button>
      <div class="big-edit-head">
        <img class="big-avatar" src="${photoUrl(c.uid, Date.now())}" alt="" onerror="this.style.display='none'">
        <div><h2>${esc(c.name)}</h2><p class="muted">详尽编辑 · 资料会同步到手机通讯录</p></div>
      </div>
      <div class="big-edit-grid">
        <div class="big-edit-form">${editFormHtml(c)}</div>
        <aside class="big-edit-side">
          <div class="d-sec">
            <h3>◈ 关系图谱 <button class="mini-add" id="bigAddRel">+ 新增</button></h3>
            <div id="bigRelList"><div class="muted">载入关系中…</div></div>
          </div>
          <div class="d-sec">
            <h3>◈ 分组标签</h3>
            <div class="cc-tags">${c.categories.map(t => `<span class="cc-tag">${esc(t)}</span>`).join('') || '<span class="muted">未分组</span>'}</div>
          </div>
          <div class="d-sec">
            <h3>◈ 交流记录</h3>
            <div id="bigLogs">${c.interactions.map(i => `<div class="log-item"><span class="log-kind">${esc(i.kind)}</span>${esc(i.content)}<div class="log-meta">${esc(i.author)} · ${esc(i.happened_at)}</div></div>`).join('') || '<div class="muted">还没有交流记录</div>'}</div>
          </div>
        </aside>
      </div>`;
    $('#modalMask').hidden = false;
    $('#modalBox').scrollTop = 0;
    $('#bigClose').onclick = () => closeModalWithGuard();
    // reuse the full-form bindings inside the modal
    bindEditForm();
    // load relationships involving this contact
    const { ok, data } = await api('data.php?action=relations');
    const box = $('#bigRelList');
    if (!box) return;
    if (!ok) { box.innerHTML = '<div class="muted">关系载入失败</div>'; return; }
    const mine = (data.relations || []).filter(r => r.uid_a === c.uid || r.uid_b === c.uid);
    box.innerHTML = mine.length ? mine.map(r => {
      const other = r.uid_a === c.uid ? r.name_b : r.name_a;
      return `<div class="rel-item"><b>${esc(other)}</b><span>${esc(r.label)}</span><a href="#" class="rel-del" data-id="${r.id}" style="color:var(--red);margin-left:auto">×</a></div>`;
    }).join('') : '<div class="muted">还没有建立关系</div>';
    $$('#bigRelList .rel-del').forEach(a => a.onclick = async (e) => {
      e.preventDefault();
      await del('data.php?action=relations', { id: +a.dataset.id });
      openBig(currentContact);
    });
    if ($('#bigAddRel')) $('#bigAddRel').onclick = () => {
      showModal('新增关系', `
        <p class="muted" style="margin-bottom:12px">把「${esc(c.name)}」和另一位联系人连起来</p>
        <label class="field"><span>关系</span><input id="brLabel" list="brPresets" placeholder="如：姐姐 / 配偶 / 同事"><datalist id="brPresets"><option value="姐姐"><option value="妹妹"><option value="兄弟"><option value="配偶"><option value="父母"><option value="子女"><option value="朋友"><option value="同事"><option value="客户"></datalist></label>
        <label class="field"><span>对方</span><input id="brWho" placeholder="输入姓名自动匹配" autocomplete="off"><div id="brSug" class="rel-suggest" style="position:relative;left:0;right:0"></div></label>
      `, async () => {
        const label = $('#brLabel').value.trim() || '关系';
        const whoUid = $('#brWho').dataset.uid;
        if (!whoUid) { toast('请从匹配列表里选择联系人'); return false; }
        const r = await post('data.php?action=relations', { uid_a: c.uid, uid_b: whoUid, label });
        if (r.ok) { toast('关系已建立'); setTimeout(() => openBig(currentContact), 50); return true; }
        return false;
      }, () => openBig(c)); // cancel → restore expanded editor
      // quick-search for the "other" input inside the modal
      const who = $('#brWho'), sug = $('#brSug'); let t = null;
      who.addEventListener('input', () => {
        clearTimeout(t); delete who.dataset.uid;
        const v = who.value.trim();
        if (!v) { sug.innerHTML = ''; return; }
        t = setTimeout(async () => {
          const { ok, data } = await api(`contacts.php?action=qs&q=${encodeURIComponent(v)}`);
          if (!ok) return;
          const items = (data.items || []).filter(x => x.uid !== c.uid);
          sug.innerHTML = items.map((it, i) => `<div class="rel-opt" data-i="${i}"><b>${esc(it.name)}</b>${it.tel ? `<span class="ro-tel">${esc(it.tel)}</span>` : ''}</div>`).join('');
          sug.querySelectorAll('.rel-opt').forEach(o => o.onclick = () => {
            who.value = items[+o.dataset.i].name; who.dataset.uid = items[+o.dataset.i].uid; sug.innerHTML = '';
          });
        }, 220);
      });
    };
  }

  // ---------- graph ----------
  async function loadGraph() {
    const [cRes, rRes] = await Promise.all([api('contacts.php?action=list&scope=all'), api('data.php?action=relations')]);
    if (!cRes.ok || !rRes.ok) return;
    const cs = cRes.data.contacts, rels = rRes.data.relations;
    const nodeMap = {};
    const nodes = cs.slice(0, 400).map(c => { nodeMap[c.uid] = c.name; return { id: c.uid, label: c.name, shape: 'dot', size: 12, color: { background: '#d4af37', border: '#8a7322', highlight: { background: '#f3d97a' } }, font: { color: '#e8e6df', size: 12, face: 'PingFang SC' } }; });
    const edges = rels.map(r => ({ from: r.uid_a, to: r.uid_b, label: r.label, color: { color: '#6b6b7a' }, font: { color: '#d4af37', size: 11, align: 'middle' }, arrows: 'to' }));
    const box = $('#graphBox');
    box.innerHTML = '<div id="networkCanvas" style="width:100%;height:100%"></div>';
    if (network) network.destroy();
    network = new vis.Network($('#networkCanvas'), { nodes, edges }, {
      physics: { stabilization: true, barnesHut: { gravitationalConstant: -3000, springLength: 150 } },
      interaction: { hover: true, tooltipDelay: 120 },
      nodes: { shadow: true }, edges: { smooth: true, width: 1.5 }
    });
    renderRelTable(rels);
    window.__relNodes = cs;
  }

  function renderRelTable(rels) {
    const box = $('#relTable');
    if (!box) return;
    box.innerHTML = rels.length ? `<table class="rel-table"><thead><tr><th>关系</th><th>A</th><th>B</th><th>记录人</th><th></th></tr></thead><tbody>` +
      rels.map(r => `<tr><td><span class="cc-tag">${esc(r.label)}</span></td><td>${esc(r.name_a)}</td><td>${esc(r.name_b)}</td><td class="muted">${esc(r.author)}</td><td><a href="#" class="rel-del" data-id="${r.id}" style="color:var(--red)">删除</a></td></tr>`).join('') +
      `</tbody></table>` : '<div class="muted">还没有关系记录</div>';
    $$('.rel-del').forEach(a => a.onclick = async e => { e.preventDefault(); await del('data.php?action=relations', { id: +a.dataset.id }); loadGraph(); });
  }

  // ---------- deals ----------
  async function loadDeals() {
    const { ok, data } = await api('data.php?action=deals'); if (!ok) return;
    const box = $('#dealList');
    box.innerHTML = data.deals.length ? data.deals.map(d => `<div class="deal-card">
      <div class="deal-kind">${esc(d.kind)}</div>
      <div class="deal-main"><div class="deal-title">${esc(d.title)}</div><div class="deal-detail">${esc(d.detail || '')} · ${esc(d.author)} · ${esc(d.created_at)}</div></div>
      ${d.amount ? `<div class="deal-amount">¥${Number(d.amount).toLocaleString()}</div>` : ''}
      ${d.status ? `<div class="deal-status">${esc(d.status)}</div>` : ''}
    </div>`).join('') : '<div class="empty">还没有共同资产记录，点右上角新增</div>';
  }
  $('#addDealBtn').onclick = () => showModal('新增记录', `
    <label class="field"><span>类型</span><select id="dKind"><option value="contract">合同</option><option value="order">订单</option><option value="visit">拜访</option><option value="asset">资产</option></select></label>
    <label class="field"><span>标题</span><input id="dTitle" placeholder="如：XX公司年度合同"></label>
    <label class="field"><span>金额（可选）</span><input id="dAmount" type="number" placeholder="0.00"></label>
    <label class="field"><span>状态（可选）</span><input id="dStatus" placeholder="进行中 / 已签 / 待跟进"></label>
    <label class="field"><span>详情</span><textarea class="note-area" id="dDetail"></textarea></label>
  `, async () => {
    const r = await post('data.php?action=deals', { kind: $('#dKind').value, title: $('#dTitle').value, amount: $('#dAmount').value, status: $('#dStatus').value, detail: $('#dDetail').value });
    if (r.ok) { toast('已添加'); loadDeals(); return true; }
  });

  // ---------- timeline ----------
  async function loadTimeline() {
    const { ok, data } = await api('data.php?action=timeline'); if (!ok) return;
    $('#timelineList').innerHTML = data.items.length ? data.items.map(i => `<div class="tl-item"><div class="tl-head">${esc(i.author)} · ${esc(i.kind)} · ${esc(i.happened_at)}</div><div class="tl-content">${esc(i.content)}</div></div>`).join('') : '<div class="empty">还没有动态</div>';
  }

  // ---------- Material-style circular time picker ----------
  // openTimePicker("09:00", (hh, mm) => {...}) — tap clock face to set hour then minute.
  function openTimePicker(initial, onConfirm) {
    let [hh, mm] = (initial || '09:00').split(':').map(Number);
    if (isNaN(hh)) hh = 9; if (isNaN(mm)) mm = 0;
    let stage = 'hour'; // 'hour' | 'minute'
    $('#tpBox').innerHTML = `
      <h3 style="text-align:center">选择时间</h3>
      <div class="tp-display"><span class="tp-h" id="tpH">${String(hh).padStart(2,'0')}</span><span class="tp-colon">:</span><span class="tp-m" id="tpM">${String(mm).padStart(2,'0')}</span></div>
      <div class="tp-face" id="tpFace">
        <svg viewBox="0 0 260 260" width="260" height="260" id="tpSvg">
          <circle cx="130" cy="130" r="120" class="tp-ring"></circle>
          <g id="tpNumbers"></g>
          <line id="tpHand" class="tp-hand" x1="130" y1="130" x2="130" y2="42"></line>
          <circle cx="130" cy="130" r="5" class="tp-center"></circle>
        </svg>
      </div>
      <div class="modal-actions">
        <button class="btn-sm" id="tpCancel">取消</button>
        <button class="btn-gold" id="tpOk" style="width:auto">确定</button>
      </div>`;
    $('#tpMask').hidden = false;

    const svg = $('#tpSvg');
    const render = () => {
      $('#tpH').textContent = String(hh).padStart(2, '0');
      $('#tpM').textContent = String(mm).padStart(2, '0');
      $('#tpH').classList.toggle('active', stage === 'hour');
      $('#tpM').classList.toggle('active', stage === 'minute');
      const g = $('#tpNumbers');
      g.innerHTML = '';
      const cx = 130, cy = 130, R = 96, innerR = 68;
      const vals = stage === 'hour'
        ? [1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,0]
        : [0,5,10,15,20,25,30,35,40,45,50,55];
      vals.forEach((v, i) => {
        const isHour = stage === 'hour';
        const angle = (i / vals.length) * Math.PI * 2 - Math.PI / 2;
        const r = isHour && v >= 13 ? innerR : R;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        const sel = isHour ? v === hh : v === mm;
        const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        t.setAttribute('x', x); t.setAttribute('y', y + 6);
        t.setAttribute('text-anchor', 'middle');
        t.setAttribute('class', 'tp-num' + (sel ? ' sel' : '') + (isHour && v >= 13 ? ' inner' : ''));
        t.appendChild(document.createTextNode(isHour ? (v === 0 ? '00' : String(v)) : String(v).padStart(2, '0')));
        t.style.cursor = 'pointer';
        t.addEventListener('click', () => pick(v));
        g.appendChild(t);
      });
      // hand angle
      const a = stage === 'hour' ? ((hh % 12) / 12) * Math.PI * 2 - Math.PI / 2 : (mm / 60) * Math.PI * 2 - Math.PI / 2;
      const hand = $('#tpHand');
      hand.setAttribute('x2', cx + Math.cos(a) * (stage === 'hour' ? 62 : 96));
      hand.setAttribute('y2', cy + Math.sin(a) * (stage === 'hour' ? 62 : 96));
    };
    const pick = (v) => {
      if (stage === 'hour') { hh = v; stage = 'minute'; }
      else { mm = v; }
      render();
    };
    // also allow tapping the face to pick nearest value
    svg.addEventListener('click', (e) => {
      if (e.target.tagName === 'text') return;
      const pt = svg.createSVGPoint(); pt.x = e.clientX; pt.y = e.clientY;
      const loc = pt.matrixTransform(svg.getScreenCTM().inverse());
      const ang = Math.atan2(loc.y - 130, loc.x - 130) + Math.PI / 2;
      const norm = (ang + Math.PI * 2) % (Math.PI * 2);
      if (stage === 'hour') {
        // decide inner/outer by radius
        const radius = Math.hypot(loc.x - 130, loc.y - 130);
        if (radius < 82) hh = Math.round((norm / (Math.PI * 2)) * 12) % 12 + 12;
        else hh = Math.round((norm / (Math.PI * 2)) * 24) % 24;
        stage = 'minute';
      } else {
        mm = Math.round((norm / (Math.PI * 2)) * 60) % 60;
      }
      render();
    });
    $('#tpH').onclick = () => { stage = 'hour'; render(); };
    $('#tpM').onclick = () => { stage = 'minute'; render(); };
    $('#tpCancel').onclick = () => { $('#tpMask').hidden = true; };
    $('#tpOk').onclick = () => { $('#tpMask').hidden = true; onConfirm(hh, mm); };
    render();
  }

  // ---------- avatar picker: URL / paste / gallery / generator / upload ----------
  const AVATAR_GEN_STYLES = [
    { key: 'ink',    name: '墨韵',   bg1: '#1b1b26', bg2: '#0b0b10', fg: '#d4af37', font: '"STKaiti",KaiTi,serif' },
    { key: 'gold',   name: '鎏金',   bg1: '#f3d97a', bg2: '#b8922e', fg: '#1a1505', font: '"STKaiti",KaiTi,serif' },
    { key: 'jade',   name: '青玉',   bg1: '#1f4f45', bg2: '#0f2a25', fg: '#bfe8d8', font: '"STKaiti",KaiTi,serif' },
    { key: 'crimson',name: '朱砂',   bg1: '#8f2f2a', bg2: '#4d1512', fg: '#ffe9c8', font: '"STKaiti",KaiTi,serif' },
    { key: 'inkblue',name: '靛青',   bg1: '#2b3f66', bg2: '#141f36', fg: '#cfe0ff', font: '"STKaiti",KaiTi,serif' },
    { key: 'plain',  name: '素白',   bg1: '#f2f0ea', bg2: '#d8d4c8', fg: '#2a2620', font: '"STKaiti",KaiTi,serif' },
  ];
  const AVATAR_GEN_GLYPHS = ['◈', '◉', '❖', '✦', '◆', '☯', '✿', '❀', '☀', '☾', '★', '♛'];

  function avatarInitial(name) {
    return (name || '?').trim().charAt(0) || '?';
  }

  // Draw a generated avatar onto a square canvas
  function drawGeneratedAvatar(cv, name, styleKey, glyph) {
    const S = 512;
    cv.width = S; cv.height = S;
    const ctx = cv.getContext('2d');
    const st = AVATAR_GEN_STYLES.find(x => x.key === styleKey) || AVATAR_GEN_STYLES[0];
    const g = ctx.createLinearGradient(0, 0, S, S);
    g.addColorStop(0, st.bg1); g.addColorStop(1, st.bg2);
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    // subtle ring
    ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(S / 2, S / 2, S * 0.44, 0, Math.PI * 2); ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (glyph) {
      ctx.fillStyle = st.fg;
      ctx.font = `${Math.round(S * 0.52)}px "STKaiti",KaiTi,serif`;
      ctx.fillText(glyph, S / 2, S * 0.5);
      ctx.font = `${Math.round(S * 0.14)}px ${st.font}`;
      ctx.fillText(avatarInitial(name), S / 2, S * 0.85);
    } else {
      ctx.fillStyle = st.fg;
      ctx.font = `600 ${Math.round(S * 0.52)}px ${st.font}`;
      ctx.fillText(avatarInitial(name), S / 2, S * 0.52);
    }
  }

  // Show the crop stage for an already-loaded image element / dataURL; upload on confirm
  function openCropStage(imgSrc, c) {
    const SIZE = 320;
    $('#modalBox').className = 'modal modal-crop';
    $('#modalBox').innerHTML = `
      <h3>◈ 设置头像</h3>
      <p class="muted" style="margin-bottom:12px">拖动图片、用滑块缩放，选好头像范围</p>
      <div class="crop-stage" id="cropStage">
        <img id="cropImg" src="${imgSrc}" draggable="false">
      </div>
      <div class="crop-row"><span>缩放</span><input type="range" id="cropZoom" min="100" max="300" value="100"></div>
      <div class="modal-actions">
        <button class="btn-sm" id="cropCancel">返回</button>
        <button class="btn-gold" id="cropOk" style="width:auto">确定并上传</button>
      </div>`;
    $('#modalMask').hidden = false;
    const img = $('#cropImg');
    const init = () => {
      const stage = $('#cropStage'), ci = img, zoom = $('#cropZoom');
      let scale = 1, ox = 0, oy = 0;
      const base = Math.max(SIZE / img.naturalWidth, SIZE / img.naturalHeight);
      const draw = () => {
        const w = img.naturalWidth * base * scale, h = img.naturalHeight * base * scale;
        ci.style.width = w + 'px'; ci.style.height = h + 'px';
        const minX = SIZE - w, minY = SIZE - h;
        ox = Math.min(0, Math.max(minX, ox)); oy = Math.min(0, Math.max(minY, oy));
        ci.style.transform = `translate(${ox}px,${oy}px)`;
      };
      draw();
      zoom.oninput = () => { scale = +zoom.value / 100; draw(); };
      let drag = null;
      ci.addEventListener('mousedown', e => { drag = { x: e.clientX - ox, y: e.clientY - oy }; e.preventDefault(); });
      const onMove = e => { if (!drag) return; ox = e.clientX - drag.x; oy = e.clientY - drag.y; draw(); };
      const onUp = () => { drag = null; };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      const cleanup = () => { window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
      $('#cropCancel').onclick = () => { cleanup(); openAvatarPicker(c); };
      $('#cropOk').onclick = async () => {
        cleanup();
        const cv = document.createElement('canvas'); cv.width = SIZE; cv.height = SIZE;
        const ctx = cv.getContext('2d');
        const w = img.naturalWidth * base * scale, h = img.naturalHeight * base * scale;
        ctx.drawImage(img, ox, oy, w, h);
        cv.toBlob(async (blob) => {
          if (!blob) { toast('裁剪失败'); return; }
          await uploadAvatarBlob(blob, c);
        }, 'image/jpeg', 0.9);
      };
    };
    if (img.complete && img.naturalWidth) init(); else img.onload = init;
  }

  async function uploadAvatarBlob(blob, c) {
    const fd = new FormData(); fd.append('uid', c.uid); fd.append('file', blob, 'avatar.jpg');
    const r = await fetch('api/photo.php', { method: 'POST', credentials: 'same-origin', body: fd }).then(x => x.json()).catch(() => ({}));
    if (r.ok) {
      $('#modalMask').hidden = true; $('#modalBox').className = 'modal';
      toast(r.note || '头像已更新');
      currentContact.etag = r.etag || currentContact.etag;
      afterPhoto();
    } else toast(r.error || '上传失败');
  }

  // Load an image URL through the server (avoids CORS) then go to crop stage
  async function loadAvatarFromUrl(url, c) {
    const u = (url || '').trim();
    if (!u) { toast('请先粘贴图片网址'); return; }
    toast('正在抓取图片…');
    const r = await api('photo.php?action=fetch', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: c.uid, url: u }),
    }).catch(() => ({ ok: false, data: {} }));
    if (r.ok && r.data.ok) {
      $('#modalMask').hidden = true; $('#modalBox').className = 'modal';
      toast('已从网址抓取头像');
      currentContact.etag = r.data.etag || currentContact.etag;
      afterPhoto();
    } else {
      toast(r.data.error || '网址抓取失败');
    }
  }

  function openAvatarPicker(c) {
    const name = c.name || '';
    let genStyle = AVATAR_GEN_STYLES[0].key;
    let genGlyph = '';
    $('#modalBox').className = 'modal modal-avatar';
    $('#modalBox').innerHTML = `
      <h3>◈ 设置头像 · ${esc(name)}</h3>
      <div class="av-tabs" id="avTabs">
        <button class="av-tab active" data-t="upload">上传</button>
        <button class="av-tab" data-t="url">网址</button>
        <button class="av-tab" data-t="paste">粘贴图片</button>
        <button class="av-tab" data-t="gen">生成</button>
      </div>

      <div class="av-pane" data-p="upload">
        <p class="muted" style="margin-bottom:12px">从手机或电脑选一张图，拖到合适位置即可</p>
        <label class="btn-sm upload-label av-upload-btn">＋ 选择本地图片<input type="file" id="avFile" accept="image/*" hidden></label>
        <div class="av-hint">也支持直接把图片拖进这个框</div>
      </div>

      <div class="av-pane" data-p="url" hidden>
        <p class="muted" style="margin-bottom:10px">粘贴一张图片的网址（http/https），服务器会抓取并压缩</p>
        <div class="av-url-row">
          <input id="avUrl" placeholder="https://example.com/photo.jpg">
          <button class="btn-gold" id="avUrlGo" style="width:auto;padding:10px 16px">抓取</button>
        </div>
        <div class="av-hint">适合用微信/QQ 头像、网上的照片链接</div>
      </div>

      <div class="av-pane" data-p="paste" hidden>
        <p class="muted" style="margin-bottom:10px">在别处复制一张图片（右键 → 复制图片），然后按 <b>Ctrl+V</b> 粘贴到这里</p>
        <div class="av-paste-zone" id="avPasteZone" tabindex="0">点这里后按 Ctrl+V 粘贴图片</div>
        <div class="av-hint" id="avPasteHint">也可以粘贴图片地址，会自动识别</div>
      </div>

      <div class="av-pane" data-p="gen" hidden>
        <p class="muted" style="margin-bottom:10px">用姓名首字自动生成头像，选个配色</p>
        <div class="av-gen-wrap">
          <canvas id="avGenCanvas" class="av-gen-canvas" width="160" height="160"></canvas>
          <div class="av-gen-controls">
            <div class="av-gen-row" id="avGenStyles">${AVATAR_GEN_STYLES.map(s => `<button class="av-style" data-s="${s.key}">${s.name}</button>`).join('')}</div>
            <div class="av-gen-row" id="avGenGlyphs">${AVATAR_GEN_GLYPHS.map(g => `<button class="av-glyph" data-g="${g}">${g}</button>`).join('')}</div>
          </div>
        </div>
        <div class="modal-actions">
          <button class="btn-gold" id="avGenUse" style="width:auto">用这个生成头像</button>
        </div>
      </div>

      <div class="modal-actions av-foot">
        <button class="btn-sm" id="avCancel">取消</button>
      </div>`;
    $('#modalMask').hidden = false;

    const tabs = $$('#avTabs .av-tab');
    const panes = $$('#modalBox .av-pane');
    const showPane = (t) => {
      tabs.forEach(x => x.classList.toggle('active', x.dataset.t === t));
      panes.forEach(x => x.hidden = x.dataset.p !== t);
    };
    tabs.forEach(t => t.onclick = () => showPane(t.dataset.t));
    $('#avCancel').onclick = () => { $('#modalMask').hidden = true; $('#modalBox').className = 'modal'; };

    // --- upload tab ---
    const avFile = $('#avFile');
    avFile.onchange = () => {
      const file = avFile.files[0]; if (!file) return;
      avFile.value = '';
      const reader = new FileReader();
      reader.onload = () => openCropStage(reader.result, c);
      reader.onerror = () => toast('图片读取失败');
      reader.readAsDataURL(file);
    };
    const uploadPane = panes.find(x => x.dataset.p === 'upload');
    uploadPane.ondragover = (e) => { e.preventDefault(); uploadPane.classList.add('drag'); };
    uploadPane.ondragleave = () => uploadPane.classList.remove('drag');
    uploadPane.ondrop = (e) => {
      e.preventDefault(); uploadPane.classList.remove('drag');
      const file = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith('image/'));
      if (!file) { toast('请拖入图片文件'); return; }
      const reader = new FileReader();
      reader.onload = () => openCropStage(reader.result, c);
      reader.readAsDataURL(file);
    };

    // --- URL tab ---
    $('#avUrlGo').onclick = () => loadAvatarFromUrl($('#avUrl').value, c);
    $('#avUrl').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); loadAvatarFromUrl($('#avUrl').value, c); } };

    // --- paste tab ---
    const zone = $('#avPasteZone');
    const handlePaste = (ev) => {
      const items = [...(ev.clipboardData?.items || [])];
      const imgItem = items.find(it => it.type.startsWith('image/'));
      if (imgItem) {
        ev.preventDefault();
        const file = imgItem.getAsFile();
        if (!file) return;
        const reader = new FileReader();
        reader.onload = () => openCropStage(reader.result, c);
        reader.readAsDataURL(file);
        return;
      }
      const text = ev.clipboardData?.getData('text') || '';
      if (/^https?:\/\//i.test(text.trim())) {
        ev.preventDefault();
        showPane('url');
        $('#avUrl').value = text.trim();
        loadAvatarFromUrl(text.trim(), c);
      }
    };
    zone.onpaste = handlePaste;
    zone.onclick = () => zone.focus();
    // allow paste anywhere while this modal is open
    const onDocPaste = (ev) => { if (!$('#modalMask').hidden && document.activeElement !== $('#avUrl')) handlePaste(ev); };
    document.addEventListener('paste', onDocPaste);
    // cleanup when modal closes (next tick after cancel)
    const obs = new MutationObserver(() => {
      if ($('#modalMask').hidden) { document.removeEventListener('paste', onDocPaste); obs.disconnect(); }
    });
    obs.observe($('#modalMask'), { attributes: true, attributeFilter: ['hidden'] });

    // --- generator tab ---
    const cv = $('#avGenCanvas');
    const renderGen = () => drawGeneratedAvatar(cv, name, genStyle, genGlyph);
    renderGen();
    $$('#avGenStyles .av-style').forEach(b => b.onclick = () => {
      genStyle = b.dataset.s;
      $$('#avGenStyles .av-style').forEach(x => x.classList.toggle('active', x === b));
      renderGen();
    });
    $$('#avGenGlyphs .av-glyph').forEach(b => b.onclick = () => {
      genGlyph = (genGlyph === b.dataset.g) ? '' : b.dataset.g;
      $$('#avGenGlyphs .av-glyph').forEach(x => x.classList.toggle('active', x.dataset.g === genGlyph));
      renderGen();
    });
    $$('#avGenStyles .av-style')[0].classList.add('active');
    $('#avGenUse').onclick = () => {
      cv.toBlob(async (blob) => {
        if (!blob) { toast('生成失败'); return; }
        await uploadAvatarBlob(blob, c);
      }, 'image/jpeg', 0.92);
    };
  }

  function afterPhoto() {
    const big = $('#modalBox')?.classList.contains('modal-edit');
    openContact(currentContact.id, true);
    if (big) setTimeout(() => openBig(currentContact), 50);
  }

  // ---------- settings (instant, no save button) ----------
  function openSettings() {
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>⚙ 设置</h3>
      <p class="muted" style="margin-bottom:14px">改动即时生效，会自动记住你的选择</p>
      <label class="field"><span>每页显示</span><select id="setPageSize">${[10,20,50,100,200].map(n => `<option value="${n}" ${prefs.pageSize==n?'selected':''}>${n} 位</option>`).join('')}</select></label>
      <label class="field"><span>联系人排序</span><select id="setSort"><option value="card" ${prefs.sort==='card'?'selected':''}>按导入顺序</option><option value="name" ${prefs.sort==='name'?'selected':''}>按姓名</option></select></label>
      <label class="field"><span>默认查看范围</span><select id="setScope"><option value="all" ${prefs.scope==='all'?'selected':''}>全部</option><option value="shared" ${prefs.scope==='shared'?'selected':''}>公客</option><option value="mine" ${prefs.scope==='mine'?'selected':''}>私客</option><option value="starred" ${prefs.scope==='starred'?'selected':''}>星标</option></select></label>
      <label class="field"><span>列表密度</span><select id="setDensity"><option value="comfy" ${prefs.density==='comfy'?'selected':''}>舒适</option><option value="dense" ${prefs.density==='dense'?'selected':''}>紧凑（一屏看更多）</option></select></label>
      <label class="field"><span>头像形状</span><select id="setAvatar"><option value="round" ${prefs.avatar==='round'?'selected':''}>圆形</option><option value="square" ${prefs.avatar==='square'?'selected':''}>圆角方形</option></select></label>
      <div class="set-divider"></div>
      <label class="field"><span>导入联系人</span><label class="btn-sm upload-label">选择 .vcf 文件<input type="file" id="setImport" accept=".vcf,text/vcard" hidden></label></label>
      <p class="muted" style="font-size:11px">导入前会先预览、标出可能重复的人，由你决定哪些导入</p>
      <div class="modal-actions"><button class="btn-gold" id="setDone" style="width:auto">完成</button></div>`;
    $('#modalMask').hidden = false;
    const apply = () => {
      prefs.pageSize = +$('#setPageSize').value;
      prefs.sort = $('#setSort').value;
      prefs.scope = $('#setScope').value;
      prefs.density = $('#setDensity').value;
      prefs.avatar = $('#setAvatar').value;
      savePrefs();
      const scopeChanged = scope !== prefs.scope;
      applyPrefs();
      page = 1;
      loadContacts();
      toast('设置已生效');
    };
    ['#setPageSize','#setSort','#setScope','#setDensity','#setAvatar'].forEach(s => $(s).onchange = apply);
    $('#setDone').onclick = () => { $('#modalMask').hidden = true; };
    if ($('#setImport')) $('#setImport').onchange = async (e) => {
      const file = e.target.files[0]; e.target.value = '';
      if (!file) return;
      const fd = new FormData(); fd.append('file', file);
      toast('正在解析 vcf…');
      const r = await api('import.php?action=preview', { method: 'POST', body: fd });
      if (!r.ok || !r.data.items) { toast(r.data.error || '解析失败'); return; }
      openImportPreview(r.data.items);
    };
  }

  // vcf import preview: tick which contacts to actually import
  function openImportPreview(items) {
    const dupes = items.filter(x => x.duplicate).length;
    $('#modalBox').className = 'modal modal-import';
    $('#modalBox').innerHTML = `
      <h3>◈ 导入预览</h3>
      <p class="muted" style="margin-bottom:12px">共 ${items.length} 位，其中 <b style="color:var(--gold2)">${dupes} 位可能重复</b>（默认不勾选）。请勾选要导入的：</p>
      <div class="imp-list">${items.map((x, i) => `
        <label class="imp-row ${x.duplicate ? 'dupe' : ''}">
          <input type="checkbox" class="imp-chk" data-i="${i}" ${x.duplicate ? '' : 'checked'}>
          <span class="imp-name">${esc(x.fn)}</span>
          <span class="imp-tel">${esc(x.tel)}</span>
          ${x.duplicate ? `<span class="imp-dupe">重复 · ${esc(x.reason)}</span>` : ''}
        </label>`).join('')}</div>
      <div class="modal-actions">
        <button class="btn-sm" id="impCancel">取消</button>
        <button class="btn-gold" id="impGo" style="width:auto">导入选中</button>
      </div>`;
    $('#modalMask').hidden = false;
    $('#impCancel').onclick = () => { $('#modalMask').hidden = true; $('#modalBox').className = 'modal'; };
    $('#impGo').onclick = async () => {
      const cards = $$('#modalBox .imp-chk:checked').map(c => items[+c.dataset.i].card);
      if (!cards.length) { toast('没有选中任何联系人'); return; }
      const r = await post('import.php?action=commit', { cards });
      if (r.ok && r.data.ok) {
        $('#modalMask').hidden = true; $('#modalBox').className = 'modal';
        toast(`导入完成：新增 ${r.data.added}，跳过 ${r.data.skipped}`);
        loadContacts();
      } else toast((r.data && r.data.error) || '导入失败');
    };
  }
  if ($('#settingsBtn')) $('#settingsBtn').onclick = openSettings;

  // ================= CALENDAR & EVENTS =================
  const pad2 = n => String(n).padStart(2, '0');
  const ymd = (y, m, d) => `${y}-${pad2(m + 1)}-${pad2(d)}`;
  let calNames = {};

  const evDate = e => e._date || e.starts_at.slice(0, 10);
  const RR_OPTS = [['', '不重复'], ['FREQ=DAILY', '每天'], ['FREQ=WEEKLY', '每周'], ['FREQ=MONTHLY', '每月']];
  function rruleLabel(r) {
    if (!r) return '';
    const p = {}; r.split(';').forEach(kv => { const [k, v] = kv.split('='); if (v) p[k] = v; });
    const base = { DAILY: '每天', WEEKLY: '每周', MONTHLY: '每月' }[p.FREQ] || p.FREQ;
    const iv = p.INTERVAL && +p.INTERVAL > 1 ? `每 ${p.INTERVAL} ${p.FREQ === 'DAILY' ? '天' : p.FREQ === 'WEEKLY' ? '周' : '个月'}` : base;
    let s = iv;
    if (p.FREQ === 'WEEKLY' && p.BYDAY) {
      const m = { SU: '日', MO: '一', TU: '二', WE: '三', TH: '四', FR: '五', SA: '六' };
      s += '（周' + p.BYDAY.split(',').map(x => m[x] || x).join('、') + '）';
    }
    if (p.COUNT) s += `，共 ${p.COUNT} 次`;
    if (p.UNTIL) s += `，至 ${p.UNTIL.slice(0, 4)}-${p.UNTIL.slice(4, 6)}-${p.UNTIL.slice(6, 8)}`;
    return s;
  }
  /** Build an RRULE from the editor's simple controls. */
  function buildRrule(freq, interval, endMode, untilDate, count, startDate) {
    if (!freq) return '';
    let r = 'FREQ=' + freq;
    if (+interval > 1) r += ';INTERVAL=' + (+interval);
    if (freq === 'WEEKLY') {
      const d = new Date(startDate + 'T00:00:00').getDay();
      r += ';BYDAY=' + ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][d];
    }
    if (endMode === 'count' && +count > 0) r += ';COUNT=' + Math.floor(+count);
    if (endMode === 'until' && untilDate) r += ';UNTIL=' + untilDate.replace(/-/g, '') + 'T235959Z';
    return r;
  }

  async function loadCalendar() {
    const first = ymd(calYear, calMonth, 1);
    const last = ymd(calYear, calMonth, new Date(calYear, calMonth + 1, 0).getDate());
    const { ok, data } = await api(`events.php?action=list&from=${first}&to=${last}`);
    if (!ok) return;
    calEvents = data.items || [];
    calNames = data.names || {};
    renderCalendar();
    renderDayList();
  }

  function renderCalendar() {
    $('#calTitle').textContent = `${calYear} 年 ${calMonth + 1} 月`;
    const firstDow = new Date(calYear, calMonth, 1).getDay();
    const days = new Date(calYear, calMonth + 1, 0).getDate();
    const prevDays = new Date(calYear, calMonth, 0).getDate();
    const today = new Date().toISOString().slice(0, 10);
    const cells = [];
    const dowNames = ['日','一','二','三','四','五','六'];
    for (const d of dowNames) cells.push(`<div class="cal-dow">${d}</div>`);
    for (let i = 0; i < firstDow; i++) cells.push(`<div class="cal-cell other">${prevDays - firstDow + 1 + i}</div>`);
    for (let d = 1; d <= days; d++) {
      const date = ymd(calYear, calMonth, d);
      const evs = calEvents.filter(e => evDate(e) === date);
      const cls = [date === today ? 'today' : '', date === calSelected ? 'selected' : ''].filter(Boolean).join(' ');
      const chips = evs.slice(0, 2).map(e => `<div class="cal-chip${e.rrule ? ' rec' : ''}" title="${esc(e.title)}">${e.all_day ? '' : `<i>${(e._start || e.starts_at).slice(11, 16)}</i> `}${esc(e.title)}</div>`).join('');
      const marks = `<span class="cal-marks">${evs.slice(0, 3).map(() => '<span class="cal-mark"></span>').join('')}${evs.length > 3 ? `<span class="cal-more">+${evs.length-3}</span>` : ''}</span>`;
      cells.push(`<div class="cal-cell ${cls}" data-date="${date}"><span class="cal-num">${d}</span>${marks}<div class="cal-chips">${chips}</div></div>`);
    }
    const total = firstDow + days;
    const fill = (7 - total % 7) % 7;
    for (let i = 1; i <= fill; i++) cells.push(`<div class="cal-cell other">${i}</div>`);
    $('#calMonth').innerHTML = cells.join('');
    $$('#calMonth .cal-cell[data-date]').forEach(c => c.onclick = () => { calSelected = c.dataset.date; renderCalendar(); renderDayList(); });
  }

  function renderDayList() {
    $('#calDayTitle').textContent = `${calSelected} 日程`;
    const evs = calEvents.filter(e => evDate(e) === calSelected);
    $('#calDayList').innerHTML = evs.length ? evs.map(e => {
      const st = e._start || e.starts_at, en = e._end || e.ends_at;
      const time = e.all_day ? '全天' : (e.rrule ? st.slice(11, 16) : st.slice(11, 16) + '–' + en.slice(11, 16));
      const names = (e.contact_uids || '').split(',').filter(Boolean).map(u => calNames[u] || u.slice(0, 6));
      return `<div class="cal-event" data-id="${e.id}">
        <div class="ce-top"><b>${esc(e.title)}</b><span class="ce-time">${time}</span></div>
        ${e.rrule ? `<div class="ce-recur">🔁 ${esc(rruleLabel(e.rrule))}</div>` : ''}
        ${e.description ? `<div class="ce-desc">${esc(e.description)}</div>` : ''}
        ${e.location ? `<div class="ce-meta">⌖ ${esc(e.location)}</div>` : ''}
        ${names.length ? `<div class="ce-names">👤 ${names.map(esc).join('、')}</div>` : ''}
        <div class="ce-actions"><a href="#" class="ce-edit">编辑</a><a href="#" class="ce-del" style="color:var(--red)">删除</a></div>
      </div>`;
    }).join('') : '<div class="muted">这一天没有日程</div>';
    $$('#calDayList .ce-edit').forEach(a => a.onclick = e => { e.preventDefault(); eventModal(calEvents.find(x => x.id === +a.closest('.cal-event').dataset.id)); });
    $$('#calDayList .ce-del').forEach(a => a.onclick = async e => {
      e.preventDefault();
      if (!confirm('删除这个日程？')) return;
      await del('events.php', { id: +a.closest('.cal-event').dataset.id });
      toast('已删除'); loadCalendar();
    });
  }

  function bindCalendarControls() {
    if ($('#calPrev')) $('#calPrev').onclick = () => { calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; } loadCalendar(); };
    if ($('#calNext')) $('#calNext').onclick = () => { calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; } loadCalendar(); };
    if ($('#calToday')) $('#calToday').onclick = () => {
      const n = new Date(); calYear = n.getFullYear(); calMonth = n.getMonth(); calSelected = n.toISOString().slice(0, 10); loadCalendar();
    };
    if ($('#addEventBtn')) $('#addEventBtn').onclick = () => eventModal(null);
  }

  // event editor modal — with contact picker + auto follow-up toggle
  async function eventModal(ev) {
    const isEdit = !!ev;
    const title = isEdit ? '编辑日程' : '新建日程';
    const start = ev ? ev.starts_at : calSelected + ' 09:00';
    const end = ev ? ev.ends_at : calSelected + ' 10:00';
    const uids = isEdit ? (ev.contact_uids || '').split(',').filter(Boolean) : [];
    const nameList = uids.map(u => ({ uid: u, name: calNames[u] || u.slice(0, 8) }));
    let evStartTime = start.slice(11, 16), evEndTime = end.slice(11, 16);
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>${title}</h3>
      <label class="field"><span>标题</span><input id="evTitle" value="${esc(ev?.title || '')}" placeholder="如：约张沣周末逛街"></label>
      <div class="ev-row">
        <div class="field"><span>开始</span><div class="dt-combo"><input type="date" id="evStartDate" value="${start.slice(0,10)}"><button type="button" class="time-btn" id="evStartBtn">🕐 <b id="evStartVal">${evStartTime}</b></button></div></div>
        <div class="field"><span>结束</span><div class="dt-combo"><input type="date" id="evEndDate" value="${end.slice(0,10)}"><button type="button" class="time-btn" id="evEndBtn">🕐 <b id="evEndVal">${evEndTime}</b></button></div></div>
      </div>
      <div class="ev-row ev-recur-row">
        <div class="field"><span>重复</span><div class="ev-recur">
          <select id="evRfreq">${RR_OPTS.map(([v, l]) => `<option value="${v}">${l}</option>`).join('')}</select>
          <span id="evRintWrap" hidden>每 <input type="number" id="evRint" min="1" max="99" value="1"> <span id="evRintUnit">周</span></span>
        </div></div>
        <div class="field" id="evRendWrap" hidden><span>结束于</span><select id="evRend"><option value="never">一直重复</option><option value="count">重复次数</option><option value="until">截止日期</option></select></div>
      </div>
      <div class="ev-row" id="evRend2" hidden>
        <label class="field" id="evRcountWrap" hidden><span>重复次数</span><input type="number" id="evRcount" min="1" max="365" value="10"></label>
        <label class="field" id="evRuntilWrap" hidden><span>截止日期</span><input type="date" id="evRuntil"></label>
      </div>
      <label class="field"><span>地点</span><input id="evLoc" value="${esc(ev?.location || '')}" placeholder="可选"></label>
      <label class="field"><span>说明</span><textarea id="evDesc" rows="2" placeholder="可选">${esc(ev?.description || '')}</textarea></label>
      <label class="field"><span>提前提醒</span><select id="evRemind">
        ${[[0,'不提醒'],[5,'5分钟'],[15,'15分钟'],[30,'30分钟'],[60,'1小时'],[1440,'1天']].map(([v,l]) => `<option value="${v}" ${(ev?.reminder_min ?? 15)==v?'selected':''}>${l}</option>`).join('')}
      </select></label>
      <label class="field"><span>关联联系人</span><input id="evWho" placeholder="输入姓名自动匹配" autocomplete="off"></label>
      <div id="evChips" class="ev-chips"></div>
      ${!isEdit ? '<label class="ev-check"><input type="checkbox" id="evFollow" checked> 自动给每位关联联系人挂一条跟进记录</label>' : ''}
      <div class="modal-actions"><button class="btn-sm" id="evCancel">取消</button><button class="btn-gold" id="evSave" style="width:auto">保存</button></div>`;
    $('#modalMask').hidden = false;
    $('#evStartBtn').onclick = () => openTimePicker(evStartTime, (hh, mm) => {
      evStartTime = `${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}`; $('#evStartVal').textContent = evStartTime;
    });
    $('#evEndBtn').onclick = () => openTimePicker(evEndTime, (hh, mm) => {
      evEndTime = `${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}`; $('#evEndVal').textContent = evEndTime;
    });

    // ---- recurrence controls ----
    const rf = $('#evRfreq'), rInt = $('#evRint'), rEnd = $('#evRend');
    (() => {
      const p = {}; (ev?.rrule || '').split(';').forEach(kv => { const [k, v] = kv.split('='); if (v) p[k] = v; });
      if (p.FREQ && RR_OPTS.some(o => o[0] === 'FREQ=' + p.FREQ)) rf.value = 'FREQ=' + p.FREQ;
      rInt.value = p.INTERVAL || 1;
      if (p.COUNT) { rEnd.value = 'count'; $('#evRcount').value = p.COUNT; }
      else if (p.UNTIL) { rEnd.value = 'until'; const u = p.UNTIL.slice(0, 8); $('#evRuntil').value = `${u.slice(0, 4)}-${u.slice(4, 6)}-${u.slice(6, 8)}`; }
    })();
    const syncRecur = () => {
      const f = rf.value;
      $('#evRintWrap').hidden = !f; $('#evRendWrap').hidden = !f; $('#evRend2').hidden = !f;
      $('#evRintUnit').textContent = { 'FREQ=DAILY': '天', 'FREQ=WEEKLY': '周', 'FREQ=MONTHLY': '个月' }[f] || '';
      $('#evRcountWrap').hidden = rEnd.value !== 'count'; $('#evRuntilWrap').hidden = rEnd.value !== 'until';
    };
    rf.onchange = syncRecur; rEnd.onchange = syncRecur; syncRecur();

    let picked = nameList;
    const drawChips = () => {
      $('#evChips').innerHTML = picked.map((p, i) => `<span class="ev-chip">${esc(p.name)}<a href="#" data-i="${i}">×</a></span>`).join('');
      $$('#evChips a').forEach(a => a.onclick = e => { e.preventDefault(); picked.splice(+a.dataset.i, 1); drawChips(); });
    };
    drawChips();
    // autocomplete
    const who = $('#evWho'); let t = null;
    who.addEventListener('input', () => {
      clearTimeout(t);
      const v = who.value.trim();
      if (!v) return;
      t = setTimeout(async () => {
        const { ok, data } = await api(`contacts.php?action=qs&q=${encodeURIComponent(v)}`);
        if (!ok) return;
        let sug = $('#evSug');
        if (!sug) { sug = document.createElement('div'); sug.id = 'evSug'; sug.className = 'rel-suggest ev-sug'; who.parentElement.appendChild(sug); }
        const items = (data.items || []).filter(x => !picked.some(p => p.uid === x.uid));
        sug.innerHTML = items.map((it, i) => `<div class="rel-opt" data-i="${i}"><b>${esc(it.name)}</b>${it.tel ? `<span class="ro-tel">${esc(it.tel)}</span>` : ''}</div>`).join('');
        sug.querySelectorAll('.rel-opt').forEach(o => o.onclick = () => {
          picked.push({ uid: items[+o.dataset.i].uid, name: items[+o.dataset.i].name });
          who.value = ''; sug.innerHTML = ''; drawChips();
        });
      }, 220);
    });

    $('#evCancel').onclick = () => { $('#modalMask').hidden = true; $('#modalBox').className = 'modal'; };
    $('#evSave').onclick = async () => {
      const t2 = $('#evTitle').value.trim();
      if (!t2) { toast('请填标题'); return; }
      const payload = {
        title: t2, starts_at: $('#evStartDate').value + ' ' + evStartTime + ':00',
        ends_at: $('#evEndDate').value + ' ' + evEndTime + ':00',
        location: $('#evLoc').value.trim(), description: $('#evDesc').value.trim(),
        reminder_min: +$('#evRemind').value, contact_uids: picked.map(p => p.uid),
        followup: $('#evFollow') ? $('#evFollow').checked : false,
        rrule: buildRrule($('#evRfreq').value.replace('FREQ=', ''), $('#evRint').value, $('#evRend').value, $('#evRuntil').value, $('#evRcount').value, $('#evStartDate').value),
      };
      if (isEdit) { payload.id = ev.id; payload.uid = ev.uid; }
      const r = await post('events.php?action=' + (isEdit ? 'update' : 'create'), payload);
      if (r.ok && r.data.ok) {
        $('#modalMask').hidden = true; $('#modalBox').className = 'modal';
        toast(isEdit ? '日程已更新' : `已建日程${r.data.followups ? `，并挂了 ${r.data.followups} 条跟进` : ''}`);
        loadCalendar();
      } else toast((r.data && r.data.error) || '保存失败');
    };
  }

  // ---------- modal ----------
  function showModal(title, body, onOk, onCancel) {
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `<h3>${esc(title)}</h3>${body}<div class="modal-actions"><button class="btn-sm" id="mCancel">取消</button><button class="btn-gold" id="mOk" style="width:auto">保存</button></div>`;
    $('#modalMask').hidden = false;
    $('#mCancel').onclick = () => {
      $('#modalMask').hidden = true;
      if (typeof onCancel === 'function') onCancel();
    };
    $('#mOk').onclick = async () => { if (await onOk() !== false) $('#modalMask').hidden = true; };
  }
  $('#modalMask').addEventListener('click', e => { if (e.target === $('#modalMask')) closeModalWithGuard(); });

  $('#addRelBtn').onclick = () => {
    const opts = (window.__relNodes || contacts).map(c => `<option value="${esc(c.uid)}">${esc(c.name)}</option>`).join('');
    showModal('新增关系', `
      <p class="muted" style="margin-bottom:12px">从下拉里选两个人，定义他们之间的关系</p>
      <label class="field"><span>联系人 A</span><select id="relA"><option value="">选择…</option>${opts}</select></label>
      <label class="field"><span>联系人 B</span><select id="relB"><option value="">选择…</option>${opts}</select></label>
      <label class="field"><span>关系</span><input id="relLabel" list="relPresets" placeholder="如：姐姐 / 妹妹 / 配偶 / 同事"><datalist id="relPresets"><option value="姐姐"><option value="妹妹"><option value="哥哥"><option value="弟弟"><option value="配偶"><option value="父母"><option value="子女"><option value="朋友"><option value="同事"><option value="客户"></datalist></label>
    `, async () => {
      const a = $('#relA').value, b = $('#relB').value, label = $('#relLabel').value.trim() || '关系';
      if (!a || !b || a === b) { toast('请选择两个不同的联系人'); return false; }
      const r = await post('data.php?action=relations', { uid_a: a, uid_b: b, label });
      if (r.ok) { toast('关系已建立'); loadGraph(); return true; }
    });
  };

  if ($('#appView').hidden === false) boot();

  // One-time cleanup: unregister the short-lived PWA service worker (no longer needed)
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations()
      .then(rs => rs.forEach(r => r.unregister()))
      .catch(() => {});
  }
})();
