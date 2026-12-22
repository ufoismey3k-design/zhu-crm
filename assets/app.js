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
  const localYmd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  let calYear = new Date().getFullYear(), calMonth = new Date().getMonth(); // month 0-11
  let calSelected = localYmd(new Date());
  let calEvents = [];
  let calByDate = new Map();       // date -> sorted events, built once per load
  let calBirths = null;            // cached birthdays API items
  let calBirthByDate = new Map();  // date -> [{id,name,label}]

  // ---------- preferences (localStorage, instant apply) ----------
  const PREFS_KEY = 'zhu_crm_prefs';
  const prefs = Object.assign({ pageSize: 50, sort: 'card', density: 'comfy', scope: 'all', avatar: 'round', weekStart: 0 },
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
  // Cache-friendly photo URL: no timestamp by default so the browser reuses
  // the exact same URL the cards already loaded. Bump version only after an
  // actual upload (see afterPhoto) to force one refresh.
  let photoCacheVer = '';
  const photoUrl = (uid, v = photoCacheVer) => `api/photo.php?action=raw&uid=${encodeURIComponent(uid)}${v ? '&v=' + v : ''}`;
  // Golden five-point star emblem — one definition, reused everywhere (card, star bar, detail, edit).
  const starSvg = (key) => `<svg viewBox="0 0 480 480" class="cc-star-svg" aria-label="星标">
    <defs><linearGradient id="mg${key}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#fff3c4"/><stop offset="25%" stop-color="#e8c25a"/>
      <stop offset="50%" stop-color="#fff8dc"/><stop offset="75%" stop-color="#c9982e"/>
      <stop offset="100%" stop-color="#f5d976"/>
    </linearGradient></defs>
    <g transform="translate(240, 240)" fill="url(#mg${key})">
      <polygon points="0,78 66,126 66,187 0,139 -66,187 -66,126" transform="rotate(0)" />
      <polygon points="0,78 66,126 66,187 0,139 -66,187 -66,126" transform="rotate(72)" />
      <polygon points="0,78 66,126 66,187 0,139 -66,187 -66,126" transform="rotate(144)" />
      <polygon points="0,78 66,126 66,187 0,139 -66,187 -66,126" transform="rotate(216)" />
      <polygon points="0,78 66,126 66,187 0,139 -66,187 -66,126" transform="rotate(288)" />
    </g>
  </svg>`;
  const CN_MONTHS = ['正','二','三','四','五','六','七','八','九','十','冬','腊'];
  // "08-15" -> "农历八月十五"; "06-15闰" -> "农历闰六月十五"
  function lunarBdayText(s) {
    if (!s) return '';
    const m = String(s).match(/^(\d{1,2})-(\d{1,2})(闰)?$/);
    if (!m) return '农历 ' + s;
    const mo = +m[1], da = +m[2], leap = !!m[3];
    if (mo < 1 || mo > 12 || da < 1 || da > 30) return '农历 ' + s;
    const dayCn = da === 10 ? '初十' : da < 10 ? '初' + '一二三四五六七八九'[da-1]
      : da === 20 ? '二十' : da === 30 ? '三十'
      : da < 20 ? '十' + '一二三四五六七八九'[da-11]
      : '二十' + '一二三四五六七八九'[da-21];
    return `农历${leap ? '闰' : ''}${CN_MONTHS[mo-1]}月${dayCn}`;
  }
  const daysUntil = (ymd, today = new Date()) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || '')) return null;
    const t = new Date(today); t.setHours(0,0,0,0);
    const d = new Date(ymd + 'T00:00:00');
    return Math.round((d - t) / 86400000);
  };
  // Next occurrence of a date label (yearly repeat rolls to this/next year).
  const nextOccurrence = (item, today = new Date()) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(item.date || '')) return null;
    if (item.repeat !== 'yearly') return item.date;
    const md = item.date.slice(4);
    const y = today.getFullYear();
    const thisYear = `${y}-${md}`;
    return daysUntil(thisYear, today) >= 0 ? thisYear : `${y + 1}-${md}`;
  };
  const relTime = (s) => {
    if (!s) return '';
    const d = new Date(String(s).replace(' ', 'T'));
    if (isNaN(d.getTime())) return '';
    const days = Math.floor((Date.now() - d.getTime()) / 86400000);
    if (days <= 0) return '今天联系';
    if (days === 1) return '昨天联系';
    if (days < 30) return days + ' 天前联系';
    if (days < 365) return Math.floor(days / 30) + ' 个月前联系';
    return Math.floor(days / 365) + ' 年前联系';
  };

  // ---------- unsaved-changes guard ----------
  // dirty  = current drawer has edits not yet written to the address book
  // synced = a save succeeded during this drawer session (=> "已同步" on leave)
  let dirty = false;
  let synced = false;
  const markDirty = () => { dirty = true; synced = false; };
  const clearDirty = () => { dirty = false; };
  function hardCloseDrawer() {
    $('#drawerMask').hidden = true; $('#drawer').hidden = true;
    drawerPushed = false;
  }
  // Close without a confirmation prompt (used when navigating away from the
  // detail to another feature). Replace the drawer's history entry with the
  // target tab in place — no back() so there's no async popstate race with the
  // caller's switchTab(). If no target, keep the current tab.
  function closeDrawerSilent(targetTab) {
    if (!isDrawerOpen()) return;
    const had = drawerPushed;
    hardCloseDrawer(); // resets drawerPushed
    if (had) history.replaceState({ crmTab: targetTab || currentTab }, '');
  }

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
    // Build the local search index in the background, after first paint.
    // Never blocks the UI; if it fails, search keeps using the server.
    const kick = () => setTimeout(buildIndex, 300);
    if (window.requestIdleCallback) requestIdleCallback(kick, { timeout: 2000 });
    else kick();
  }

  let currentTab = 'contacts';
  function switchTab(name, fromPop = false) {
    const t = $$('.tab').find(x => x.dataset.tab === name);
    if (!t) return;
    $$('.tab').forEach(x => x.classList.remove('active'));
    $$('.tab-panel').forEach(x => x.classList.remove('active'));
    t.classList.add('active');
    $('#tab-' + name).classList.add('active');
    currentTab = name;
    // Push a history entry on user-driven tab changes so the back gesture
    // walks back through tabs instead of leaving the app. Never push on pop.
    if (!fromPop && name !== currentTabHistory()) {
      history.pushState({ crmTab: name }, '');
    }
    if (name === 'graph') loadGraph();
    if (name === 'deals') loadDeals();
    if (name === 'timeline') loadTimeline();
    if (name === 'calendar') loadCalendar();
    if (name === 'shared') loadShared();
  }
  // The tab encoded in the current history entry (or null at the root).
  function currentTabHistory() {
    const st = history.state;
    return st && st.crmTab ? st.crmTab : null;
  }

  function bindTabs() {
    $$('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));
    if ($('#sharedRefresh')) $('#sharedRefresh').onclick = loadShared;
  }

  // ---------- contacts ----------
  function bindContacts() {
    $('#scopeSwitch').addEventListener('click', e => {
      const b = e.target.closest('.scope'); if (!b) return;
      $$('.scope').forEach(x => x.classList.remove('active')); b.classList.add('active');
      scope = b.dataset.scope; prefs.scope = scope; savePrefs(); page = 1; loadContacts();
    });
    let timer;
    $('#searchInput').addEventListener('input', () => {
      clearTimeout(timer);
      const delay = indexReady ? 60 : 250; // local index is instant; server path keeps its debounce
      timer = setTimeout(() => { page = 1; loadContacts(); }, delay);
    });
    $('#catBar').addEventListener('click', e => {
      const c = e.target.closest('.cat-chip'); if (!c) return;
      catFilter = (catFilter === c.dataset.cat) ? '' : c.dataset.cat;
      page = 1; loadContacts();
    });
    $('#pageSize').addEventListener('change', e => { pageSize = +e.target.value; prefs.pageSize = pageSize; savePrefs(); page = 1; loadContacts(); });
    $('#prevPage').addEventListener('click', () => { if (page > 1) { page--; loadContacts(); } });
    $('#nextPage').addEventListener('click', () => { page++; loadContacts(); });
  }

  // Convert one birthday record to the next occurrence's solar date + label.
  function nextBirthday(b, today) {
    let mo, da, leap = false, kind = 'solar';
    if (b.type === 'lunar') {
      const m = String(b.lunar).match(/^(\d{1,2})-(\d{1,2})(闰)?$/);
      if (!m) return null;
      mo = +m[1]; da = +m[2]; leap = !!m[3]; kind = 'lunar';
    } else {
      const m = String(b.solar).match(/(?:^|-)(\d{1,2})-(\d{1,2})$/);
      if (!m) return null;
      mo = +m[1]; da = +m[2];
    }
    if (mo < 1 || mo > 12 || da < 1 || da > 30) return null;
    const thisYear = today.getFullYear();
    for (let y = thisYear; y <= thisYear + 2; y++) {
      let solarYmd;
      if (kind === 'lunar') {
        // Try requested month (negative = leap); fall back to normal month if
        // that leap month doesn't exist this year.
        let lu = null;
        try { lu = Lunar.fromYmd(y, leap ? -mo : mo, da); } catch(e) {}
        if (!lu && leap) { try { lu = Lunar.fromYmd(y, mo, da); } catch(e2) {} }
        if (!lu) continue;
        solarYmd = lu.getSolar().toYmd();
      } else {
        if (mo === 2 && da === 29 && !((y%4===0 && y%100!==0)||y%400===0)) { /* not leap */ }
        const dim = new Date(y, mo, 0).getDate();
        solarYmd = `${y}-${String(mo).padStart(2,'0')}-${String(Math.min(da, dim)).padStart(2,'0')}`;
      }
      const d = new Date(solarYmd + 'T00:00:00');
      if (d < today) continue;
      const days = Math.round((d - today) / 86400000);
      return { days, solar: solarYmd, label: kind === 'lunar' ? lunarBdayText(b.lunar) : b.solar };
    }
    return null;
  }

  async function loadBirthdays() {
    const bar = $('#birthBar');
    if (!bar) return;
    const today = new Date(); today.setHours(0,0,0,0);
    const items = [];
    const [bdayRes, metaRes] = await Promise.all([
      (calBirths ? Promise.resolve({ ok: true, data: { items: calBirths } }) : api('contacts.php?action=birthdays')),
      api('contacts.php?action=calendar_meta')
    ]);
    if (!calBirths && bdayRes.ok) calBirths = (bdayRes.data && bdayRes.data.items) || [];
    for (const b of (bdayRes.data && bdayRes.data.items) || []) {
      const nb = nextBirthday(b, today);
      if (nb && nb.days <= 30) items.push({ id: b.id, name: b.name, days: nb.days, label: nb.label, date: nb.solar, icon: '🎂', kind: 'birthday' });
    }
    for (const row of (metaRes.data && metaRes.data.items) || []) {
      for (const it of row.items) {
        const days = daysUntil(it.date, today);
        if (days !== null && days <= 30) items.push({ id: row.id, name: row.name, days, label: it.label, date: it.date, icon: it.kind === 'vehicle' ? '🚗' : '📌', kind: it.kind, repeat: it.repeat || 'once' });
      }
    }
    items.sort((a,b) => a.days - b.days || a.name.localeCompare(b.name));
    window.__dueItems = items; // shared with the calendar cell marks
    if (!items.length) {
      bar.innerHTML = '<div class="birth-empty">未来 30 天没有生日 / 纪念日 / 车辆到期</div>';
      return;
    }
    bar.innerHTML = `<div class="birth-title">⏰ 即将到来的重要日期</div><div class="birth-chips">` +
      items.map(b => {
        const when = b.days === 0 ? '今天' : b.days === 1 ? '明天' : b.days + ' 天后';
        const tip = `${b.name} · ${b.label} → ${b.date}`;
        return `<button class="birth-chip ${b.days <= 3 ? 'soon' : ''}" data-id="${b.id}" title="${esc(tip)}">${b.icon} ${esc(b.name)} <span class="birth-when">${esc(b.label)} ${when}</span></button>`;
      }).join('') + '</div>';
    $$('#birthBar .birth-chip').forEach(b => b.onclick = () => {
      if (b.dataset.id) openContact(+b.dataset.id);
    });
  }

  async function loadStarBar() {
    const bar = $('#starBar');
    if (!bar) return;
    const r = await api('contacts.php?action=starred');
    const items = (r.data && r.data.items) || [];
    if (!items.length) {
      bar.innerHTML = '<div class="star-empty">星标联系人可以置顶到此栏</div>';
      return;
    }
    bar.innerHTML = `<div class="star-bar-title">✦ 星标置顶 · 重要的人</div><div class="star-mini-grid">` +
      items.map(c => {
        const photo = c.has_photo ? `<img class="cc-photo" src="${photoUrl(c.uid)}" alt="" loading="lazy" onload="this.closest('.contact-card').classList.add('has-photo')" onerror="this.remove()">` : '';
        return `<div class="contact-card is-star star-mini" data-id="${c.id}" data-uid="${esc(c.uid)}" title="打开 ${esc(c.name)}">
          ${photo}<div class="cc-shade"></div>
          <div class="cc-crown">${starSvg('sb' + c.id)}</div>
          <div class="cc-body"><div class="cc-head">
            <div class="cc-avatar">${esc(initial(c.name))}</div>
            <div class="cc-id"><div class="cc-name">${esc(c.name)}</div>${c.org ? `<div class="cc-org">${esc(c.org)}</div>` : ''}</div>
          </div></div>
        </div>`;
      }).join('') + '</div>';
    $$('#starBar .star-mini').forEach(b => b.onclick = () => {
      if (b.dataset.id) openContact(+b.dataset.id);
    });
  }

  // ---- Local search index (progressive enhancement) ----
  // Loaded silently in the background after first paint. Until it's ready,
  // search uses the original server-side path. If loading fails, we just keep
  // using the server — the UI never depends on the index being available.
  let localIndex = [];
  let indexReady = false;
  let indexLoading = false;
  function matchText(c) {
    if (!c._m) c._m = [c.name, c.org, c.title, c.lastName, c.firstName,
      ...(c.tel || []).map(t => t.number), ...(c.categories || [])].filter(Boolean).join(' ').toLowerCase();
    return c._m;
  }
  function buildIndex() {
    if (indexLoading || indexReady) return;
    indexLoading = true;
    api('contacts.php?action=index').then(r => {
      if (r && r.ok && r.data && Array.isArray(r.data.items)) {
        localIndex = r.data.items;
        indexReady = true;
      }
    }).catch(() => {}).finally(() => { indexLoading = false; });
  }
  function renderFromIndex() {
    const q = $('#searchInput').value.trim().toLowerCase();
    let list = localIndex.filter(c => {
      if (scope === 'shared' && c.visibility !== 'shared') return false;
      if (scope === 'starred' && !c.starred) return false;
      if (catFilter && !(c.categories || []).includes(catFilter)) return false;
      if (q && matchText(c).indexOf(q) === -1) return false;
      return true;
    });
    // sort
    if (prefs.sort === 'name') list = list.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh'));
    else if (prefs.sort === 'recent') list = list.slice().sort((a, b) => (b.last_contact || '').localeCompare(a.last_contact || ''));
    // category counts from the filtered (pre-category) set for the bar
    const cats = {};
    localIndex.filter(c => !q || matchText(c).indexOf(q) !== -1).forEach(c => {
      (c.categories || []).forEach(x => { cats[x] = (cats[x] || 0) + 1; });
    });
    const top = Object.entries(cats).sort((a, b) => b[1] - a[1]).slice(0, 20);
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    if (page > pages) page = pages;
    const shown = list.slice((page - 1) * pageSize, page * pageSize);
    renderGrid(shown, total, pages, top, false); // don't refetch star/birthday on search
  }
  function invalidateIndex() {
    indexReady = false; localIndex = [];
    // quietly rebuild in the background so local search stays available
    setTimeout(buildIndex, 300);
  }

  // Render one page of contact cards. Shared by server-side and local-index paths.
  function renderGrid(shown, total, pages, cats, refreshSide = true) {
    contacts = shown;
    const start = (page - 1) * pageSize;
    $('#resultCount').textContent = `${total} 位 · 第 ${page}/${pages} 页`;
    $('#pageInfo').textContent = `${total ? start + 1 : 0}–${Math.min(start + pageSize, total)} / ${total}`;
    $('#prevPage').disabled = page <= 1;
    $('#nextPage').disabled = page >= pages;
    $('#catBar').innerHTML =
      `<span class="cat-label">快捷</span>` +
      QUICK_TAGS.map(t => `<button class="cat-chip quick ${catFilter === t ? 'active' : ''}" data-cat="${esc(t)}">${esc(t)}</button>`).join('') +
      (cats.length ? `<span class="cat-label">已有</span>` + cats.map(([n, c]) => `<button class="cat-chip ${catFilter === n ? 'active' : ''}" data-cat="${esc(n)}">${esc(n)} ${c}</button>`).join('') : '');
    const grid = $('#contactGrid');
    if (!total) { grid.innerHTML = '<div class="empty">没有匹配的联系人</div>'; return; }
    grid.innerHTML = shown.map(c => {
      const tel = c.tel[0]?.number || '';
      const vis = c.visibility === 'shared' ? '<span class="badge shared">公</span>' : '';
      const starCrown = c.starred ? `<div class="cc-crown">${starSvg('card' + c.id)}</div>` : '';
      const photo = c.has_photo ? `<img class="cc-photo" src="${photoUrl(c.uid)}" alt="" loading="lazy" onload="this.closest('.contact-card').classList.add('has-photo')" onerror="this.remove()">` : '';
      return `<div class="contact-card ${c.starred ? 'is-star' : ''}" data-id="${c.id}" data-uid="${esc(c.uid)}">
        ${photo}
        <div class="cc-shade"></div>
        <div class="cc-badges">${vis}</div>
        ${starCrown}
        <div class="cc-body">
          <div class="cc-head"><div class="cc-avatar">${esc(initial(c.name))}</div><div class="cc-id"><div class="cc-name">${esc(c.name)}</div><div class="cc-org">${esc(c.org || c.title || '')}</div></div></div>
          <div class="cc-tel">${esc(tel)}</div>
          ${prefs.sort === 'recent' && c.last_contact ? `<div class="cc-last">${esc(relTime(c.last_contact))}</div>` : ''}
          ${c.categories.length ? `<div class="cc-tags">${c.categories.slice(0, 3).map(t => `<span class="cc-tag">${esc(t)}</span>`).join('')}</div>` : ''}
        </div>
      </div>`;
    }).join('');
    $$('.contact-card').forEach(el => el.addEventListener('click', () => openContact(+el.dataset.id)));
    if (refreshSide) { loadStarBar(); loadBirthdays(); }
  }

  async function loadContacts() {
    // If the local index is ready, search/filter entirely in-browser (zero network).
    if (indexReady) { renderFromIndex(); return; }
    const q = $('#searchInput').value.trim();
    const { ok, data } = await api(`contacts.php?action=list&q=${encodeURIComponent(q)}&cat=${encodeURIComponent(catFilter)}&scope=${scope}&sort=${prefs.sort}&page=${page}&pageSize=${pageSize}`);
    if (!ok) return;
    const total = data.total;
    const pages = data.pages || Math.max(1, Math.ceil(total / pageSize));
    const cats = Object.entries(data.categories).slice(0, 20);
    if (page > pages) { page = pages; return loadContacts(); }
    renderGrid(data.contacts, total, pages, cats, true);
  }

  // ---------- drawer / detail ----------
  // History integration so the Android back gesture closes the drawer instead
  // of leaving the whole app. Only one drawer state is pushed at a time.
  let drawerPushed = false;
  let suppressPop = false;
  function isDrawerOpen() { return $('#drawer') && !$('#drawer').hidden; }
  function openDrawer() {
    if (isDrawerOpen()) return;
    $('#drawerMask').hidden = false; $('#drawer').hidden = false;
    if (!drawerPushed) {
      history.pushState({ crmDrawer: 1 }, '');
      drawerPushed = true;
    }
  }
  function closeDrawer() {
    if (!isDrawerOpen()) return;
    attemptLeave(() => {
      if (drawerPushed) {
        // Let the back gesture / history unwind naturally. Set a guard so the
        // resulting popstate doesn't try to close an already-closing drawer.
        suppressPop = true;
        drawerPushed = false;
        history.back();
      } else {
        hardCloseDrawer();
      }
    });
  }
  // Back gesture: close the drawer first, then walk back through tabs.
  // popstate fires with history.state already set to the entry we landed on.
  window.addEventListener('popstate', () => {
    if (suppressPop) { suppressPop = false; hardCloseDrawer(); return; }
    if (isDrawerOpen()) {
      drawerPushed = false;
      attemptLeave(hardCloseDrawer);
      return;
    }
    // No drawer: restore the tab encoded in the entry we landed on.
    const st = history.state || {};
    const tab = st.crmTab && $$('.tab').some(x => x.dataset.tab === st.crmTab) ? st.crmTab : 'contacts';
    if (tab !== currentTab) switchTab(tab, true);
  });
  // reset per-contact guard state whenever a new detail is shown
  function resetGuard() { dirty = false; synced = false; }
  $('#drawerClose').addEventListener('click', closeDrawer);
  $('#drawerMask').addEventListener('click', closeDrawer);

  // Prefetched side-data for the currently opening contact, consumed by
  // loadContactEvents/loadAttachments so they don't re-request it.
  let drawerPrefetch = null;
  async function openContact(id, refresh = false) {
    // Find uid from the current page cache so all three requests can start
    // together (previously get -> events -> files were fully serial).
    const cached = contacts.find(c => c.id === id);
    const uid = cached ? cached.uid : null;
    drawerPrefetch = null;
    const evP  = uid ? api(`events.php?action=for_contact&uid=${encodeURIComponent(uid)}`).catch(() => null) : null;
    const fileP = uid ? api(`file.php?action=list&uid=${encodeURIComponent(uid)}`).catch(() => null) : null;
    const { ok, data } = await api(`contacts.php?action=get&id=${id}`);
    if (!ok) return;
    // let the side requests finish in parallel with get
    const [evR, fileR] = await Promise.all([evP, fileP]);
    drawerPrefetch = { uid: data.contact.uid, events: evR, files: fileR };
    currentContact = data.contact;
    if (!refresh) resetGuard();
    renderDetail(false);
    loadContactEvents(data.contact.uid, drawerPrefetch.events);
  }

  async function loadContactEvents(cuid, prefetched) {
    const box = $('#contactEvents'), big = $('#bigEvents');
    if ((!box && !big) || !cuid) return;
    const r = prefetched || await api(`events.php?action=for_contact&uid=${encodeURIComponent(cuid)}`);
    const items = (r.data && r.data.items) || [];
    window.__contactEvents = items;
    const html = items.length ? items.map(e => {
      const start = e.starts_at || '';
      const when = e.all_day ? start.slice(0, 10) + ' 全天' : start.replace('T', ' ').slice(0, 16);
      return `<div class="ce-contact-event" data-id="${e.id}">
        <div class="ce-top"><b>${esc(e.title)}</b><span class="ce-time">${esc(when)}</span></div>
        ${e.location ? `<div class="ce-meta">⌖ ${esc(e.location)}</div>` : ''}
        ${e.rrule ? `<div class="ce-recur">🔁 重复</div>` : ''}
      </div>`;
    }).join('') : '<div class="muted">还没有关联的日程</div>';
    if (box) box.innerHTML = html;
    if (big) big.innerHTML = html;
    const bind = scope => $$(scope + ' .ce-contact-event').forEach(el => el.onclick = () => {
      $('#modalMask').hidden = true;
      closeDrawerSilent('calendar');
      // Land on the event's month/day so the editor opens with the right context.
      const target = (currentContact && (window.__contactEvents || []).find(x => x.id === +el.dataset.id));
      const dateStr = (target && (target._date || target.starts_at || '').slice(0, 10)) || '';
      if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        calYear = +dateStr.slice(0, 4); calMonth = +dateStr.slice(5, 7) - 1; calSelected = dateStr;
      }
      switchTab('calendar'); // loads the month from calYear/calMonth set above
      setTimeout(() => {
        const ev = calEvents.find(x => x.id === +el.dataset.id);
        if (ev) eventModal(ev);
        else if (target) eventModal(target); // event outside the loaded window
        else toast('请在日历中找到该日程');
      }, 350);
    });
    if (box) bind('#contactEvents');
    if (big) bind('#bigEvents');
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
        ${(c.bday_type === 'lunar') ? (c.lunar_bday ? `<div class="d-info-row"><span class="ic">◷</span><span>${esc(lunarBdayText(c.lunar_bday))} <span class="muted">· 农历</span></span></div>` : '') : (c.bday ? `<div class="d-info-row"><span class="ic">◷</span><span>生日 ${esc(c.bday)} <span class="muted">· 新历</span></span></div>` : '')}
        ${(c.related || []).map(r => `<div class="d-info-row"><span class="ic">⚭</span><span>${esc(typeLabel(REL_TYPES, r.type))} · ${esc(r.name)}</span></div>`).join('')}
        ${c.url ? `<div class="d-info-row"><span class="ic">↗</span><span>${esc(c.url)}</span></div>` : ''}
        ${(c.plates || []).map(p => {
          const due = [p.inspection_due ? `年检 ${esc(p.inspection_due)}` : '', p.insurance_due ? `保险 ${esc(p.insurance_due)}` : ''].filter(Boolean).join(' · ');
          return `<div class="d-info-row"><span class="ic">🚗</span><span><b>${esc(p.plate)}</b>${p.note ? ` <span class="muted">· ${esc(p.note)}</span>` : ''}${due ? ` <span class="muted">· ${due}</span>` : ''}</span></div>`;
        }).join('')}
        ${c.note ? `<div class="d-info-row"><span class="ic">▤</span><span style="white-space:pre-wrap">${esc(c.note)}</span></div>` : ''}
        ${(!c.org && !c.title && !c.tel.length && !c.email.length && !(c.addresses||[]).length && !c.bday && !c.lunar_bday && !c.note && !(c.plates||[]).length) ? '<div class="muted">暂无资料，点「编辑资料」补充</div>' : ''}
      </div>`;
    const logs = c.interactions.map(i => `<div class="log-item"><span class="log-kind">${esc(i.kind)}</span>${esc(i.content)}<div class="log-meta">${esc(i.author)} · ${esc(i.happened_at)} <a href="#" class="log-del" data-id="${i.id}" style="color:var(--red);float:right">删除</a></div></div>`).join('') || '<div class="muted">还没有交流记录</div>';
    const deals = c.deals.map(d => `<div class="log-item"><b>${esc(d.title)}</b> <span class="muted">· ${esc(d.kind)}</span>${d.amount ? ` <span style="color:var(--gold2)">¥${d.amount}</span>` : ''}<div class="log-meta">${esc(d.author)} · ${esc(d.created_at)}</div></div>`).join('') || '<div class="muted">暂无</div>';

    // Hero photo uses the SAME url as list cards (no cache-busting timestamp),
    // so it reuses the browser cache instantly instead of re-downloading.
    const heroPhoto = c.has_photo ? `<img class="d-hero-photo" src="${photoUrl(c.uid)}" alt="" onerror="this.remove()"><div class="d-hero-fade"></div>` : '';
    const hero = `
      <div class="d-hero ${c.has_photo ? 'has-photo' : ''}">
        ${heroPhoto}
        <div class="d-hero-inner">
        <div class="d-avatar" id="dAvatar">${esc(initial(c.name))}</div>
        <div class="d-name-row">
          <div class="d-name">${esc(c.name)}</div>
          ${!edit ? `<button class="hero-star ${c.starred ? 'on' : ''}" id="heroStar" data-star="${c.starred ? 1 : 0}" title="${c.starred ? '取消星标' : '设为星标'}">${starSvg('hero' + c.id)}</button>` : ''}
        </div>
        ${c.org || c.title ? `<div class="d-org">${esc([c.org, c.title].filter(Boolean).join(' · '))}</div>` : ''}
        <div class="d-hero-actions">
          <button class="btn-sm" id="editBtn">${edit ? '✕ 取消编辑' : '✎ 编辑资料'}</button>
          ${!edit ? `<button class="btn-sm" id="expandBtn">⤢ 放大</button>` : ''}
          <button class="btn-sm" id="photoBtn">📷 照片</button>
          ${!edit ? `<button class="btn-sm" id="shareBtn" title="共享到公共联系人池">⇄ 共享</button><button class="btn-sm" id="mergeBtn" title="把其他人合并进这个联系人">⊕ 合并</button><button class="btn-sm" id="delContactBtn" style="color:var(--red)">✕ 删除</button>` : ''}
        </div>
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
          <h3>◈ 重要日期 <span class="muted" style="font-size:11px;font-weight:400">纪念日 / 合同到期 / 保修</span></h3>
          <div id="importantDatesView">${(c.important_dates || []).map((d, i) => {
            const next = nextOccurrence(d), days = daysUntil(next);
            const tag = days === null ? '' : days < 0 ? '已过' : days === 0 ? '今天' : days + ' 天后';
            return `<div class="d-info-row" data-idx="${i}"><span class="ic">📌</span><span>${esc(d.label)} · ${esc(next || d.date)} <span class="muted">${d.repeat === 'yearly' ? '· 每年' : ''} ${tag}</span></span><button type="button" class="id-remind" data-idx="${i}" title="生成提醒日程">⏰</button></div>`;
          }).join('') || '<div class="muted">暂无，点「编辑资料」添加</div>'}</div>
        </div>
        <div class="d-sec">
          <h3>◈ 自定义字段 <span class="muted" style="font-size:11px;font-weight:400">点「编辑资料」增删</span></h3>
          <div id="customFieldsBox">${customFieldsHtml(c)}</div>
        </div>
        ${detectedFieldsHtml(c)}
        <div class="d-sec">
          <h3>◈ 分组标签</h3>
          <div class="tag-edit" id="tagEdit">${c.categories.map(t => `<span class="t" data-tag="${esc(t)}">${esc(t)}</span>`).join('')}</div>
          <div class="quick-tags">${QUICK_TAGS.slice(0, 6).map(t => `<button class="qtag" data-qtag="${esc(t)}">+ ${esc(t)}</button>`).join('')}</div>
          <div class="tag-add"><input id="tagInput" placeholder="自定义标签，回车添加"><button class="btn-sm" id="tagAddBtn">添加</button></div>
        </div>
        <div class="d-sec">
          <h3>◈ 备忘 <span class="muted" style="font-size:11px;font-weight:400">公共块会同步给共享联系人</span></h3>
          <div id="metaNotes">
            ${(c.note_blocks || [{label:'',text:''}]).map((b, i) => metaBlockHtml(b, i)).join('')}
          </div>
          <div class="meta-actions">
            <button class="btn-sm" id="addMetaBlock">+ 加一栏</button>
            <button class="btn-sm btn-gold-solid" id="saveMeta">保存备忘</button>
          </div>
        </div>
        <div class="d-sec">
          <h3>◈ 相关日程 <span class="muted" style="font-size:11px;font-weight:400">与日历双向关联</span></h3>
          <div id="contactEvents"><div class="muted">载入中…</div></div>
          <button class="btn-sm" id="addContactEvent" style="margin-top:8px">+ 为 TA 建日程</button>
        </div>
        <div class="d-sec">
          <h3>◈ 交流记录</h3>
          ${logs}
          <div class="add-log"><select id="logKind"><option value="note">备注</option><option value="call">电话</option><option value="wechat">微信</option><option value="meeting">会面</option><option value="visit">拜访</option><option value="email">邮件</option></select></div>
          <div class="dt-combo" style="margin-top:8px">
            <input type="date" id="logDate" value="${new Date().toISOString().slice(0,10)}">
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
        <button type="button" class="vis-btn star-toggle ${c.starred ? 'on' : ''}" data-star="${c.starred ? 1 : 0}"><span class="st-ico">${starSvg('edit' + c.id)}</span> ${c.starred ? '已星标 · 点击取消' : '设为星标（置顶首页）'}</button>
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
        <h3>◈ 车牌 <button type="button" class="mini-add" data-add="plates">+ 加车牌</button></h3>
        <div id="platesBox">${(c.plates || []).map((p,i) => plateRow(p,i)).join('')}</div>
        <div class="muted" style="font-size:11px;margin-top:4px">到期前 30 天会在首页提醒；点详情页 ⏰ 可生成重复日程（RRULE + VALARM）</div>
      </div>
      <div class="d-sec">
        <h3>◈ 重要日期 <button type="button" class="mini-add" data-add="dates">+ 加日期</button></h3>
        <div id="datesBox">${(c.important_dates || []).map((d,i) => dateRow(d,i)).join('')}</div>
      </div>
      <div class="d-sec">
        <h3>◈ 自定义字段 <button type="button" class="mini-add" data-add="fields">+ 加字段</button></h3>
        <div id="fieldsBox">${editFieldsHtml(c)}</div>
        <div class="muted" style="font-size:11px;margin-top:4px">通用键值存储（contact_fields），以后加字段不用改数据库结构</div>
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
        <label class="ef"><span>生日类型</span>
          <div class="bday-type">
            <button type="button" class="bday-type-btn ${(c.bday_type||'solar')==='solar'?'on':''}" data-bt="solar">新历</button>
            <button type="button" class="bday-type-btn ${c.bday_type==='lunar'?'on':''}" data-bt="lunar">农历</button>
          </div>
        </label>
        <label class="ef bday-solar-row" ${c.bday_type==='lunar'?'hidden':''}><span>新历生日 (YYYY-MM-DD)</span><input name="bday" value="${esc(c.bday || '')}" placeholder="1990-05-15"></label>
        <label class="ef bday-lunar-row" ${c.bday_type!=='lunar'?'hidden':''}><span>农历生日 (月-日)</span><input name="lunar_bday" value="${esc(c.lunar_bday || '')}" placeholder="例：08-15，闰月写 06-15闰"></label>
        <label class="ef"><span>网站</span><input name="url" value="${esc(c.url || '')}" placeholder="https://"></label>
        <label class="ef"><span>备注</span><textarea class="note-area" name="vnote" placeholder="跟手机通讯录的备注同步">${esc(c.note || '')}</textarea></label>
      </div>
      <div class="d-sec" style="position:sticky;bottom:0;background:var(--bg2)">
        <button type="submit" class="btn-gold" style="width:100%">保存到通讯录并同步手机</button>
      </div>
    </form>`;
  }

  // private memo block (label + text), used in view mode
  function metaBlockHtml(b, i, editing = false) {
    const scope = b.scope === 'shared' ? 'shared' : 'private';
    const label = esc(b.label || ''), text = esc(b.text || '');
    const scopeIcons = `<span class="mb-icons">
      <button type="button" class="mb-ico mb-edit" title="修改">✎</button>
      <button type="button" class="mb-ico mb-scope-btn ${scope === 'private' ? 'on' : ''}" data-s="private" title="私有 · 只有自己可见">🔒</button>
      <button type="button" class="mb-ico mb-scope-btn ${scope === 'shared' ? 'on' : ''}" data-s="shared" title="公共 · 共享联系人都能看见">🌐</button>
      <button type="button" class="mb-ico mb-del" title="删除">×</button>
    </span>`;
    if (editing) {
      return `<div class="meta-block mb-editing" data-i="${i}" data-scope="${scope}">
        <input class="mb-label" value="${label}" placeholder="栏目标题，如：过敏源 / 偏好">
        <textarea class="mb-text" placeholder="内容…">${text}</textarea>
        <div class="mb-edit-actions"><button type="button" class="btn-sm mb-done">✓ 完成</button>${scopeIcons}</div>
      </div>`;
    }
    return `<div class="meta-block mb-record ${scope === 'shared' ? 'is-shared' : ''}" data-i="${i}" data-scope="${scope}" data-label="${label}" data-text="${text}">
      <div class="mb-rec-head">${label ? `<b>${label}</b>` : '<b class="muted">未命名</b>'}${scopeIcons}</div>
      <div class="mb-rec-text">${text || '<span class="muted">（空）</span>'}</div>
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
  function plateRow(p, i) {
    return `<div class="rep-block" data-kind="plates">
      <div class="rep-head"><input class="r-val plate-num" value="${esc(p.plate || '')}" placeholder="车牌号，如 京A12345"><input class="plate-note" value="${esc(p.note || '')}" placeholder="备注(选填)"><button type="button" class="r-del">×</button></div>
      <div class="ef-row"><label class="ef"><span>年检到期</span><input type="date" class="plate-inspection" value="${esc(p.inspection_due || '')}"></label><label class="ef"><span>保险到期</span><input type="date" class="plate-insurance" value="${esc(p.insurance_due || '')}"></label></div>
    </div>`;
  }
  function dateRow(d, i) {
    return `<div class="rep-row" data-kind="dates"><input class="r-val date-label" value="${esc(d.label || '')}" placeholder="名称，如 结婚纪念日"><input type="date" class="date-value" value="${esc(d.date || '')}"><select class="date-repeat"><option value="once" ${d.repeat !== 'yearly' ? 'selected' : ''}>仅一次</option><option value="yearly" ${d.repeat === 'yearly' ? 'selected' : ''}>每年</option></select><button type="button" class="r-del">×</button></div>`;
  }
  function fieldRow(f, i) {
    return `<div class="rep-row" data-kind="fields"><input class="r-val field-key" value="${esc(f.key || '')}" placeholder="键，如 身份证号"><input class="r-val field-val" value="${esc(f.value || '')}" placeholder="值"><select class="field-scope"><option value="private" ${f.scope !== 'shared' ? 'selected' : ''}>私有</option><option value="shared" ${f.scope === 'shared' ? 'selected' : ''}>共享</option></select><button type="button" class="r-del">×</button></div>`;
  }
  function customFieldsHtml(c) {
    return (c.custom_fields || []).map(f => `<div class="d-info-row"><span class="ic">◈</span><span><b>${esc(f.key)}</b> · ${esc(f.value)} ${f.scope === 'shared' ? '<span class="muted">· 共享</span>' : ''}</span></div>`).join('') || '<div class="muted">暂无自定义字段</div>';
  }
  function editFieldsHtml(c) {
    return (c.custom_fields || []).map(f => fieldRow(f)).join('');
  }
  const DETECT_LABELS = { idcard: '身份证号', passport: '护照号', contract: '合同/保单号', wechat: '微信号' };
  function detectedFieldsHtml(c) {
    const d = c.detected_fields || {};
    const entries = Object.entries(d).flatMap(([k, vals]) => (vals || []).map(v => ({ kind: k, value: v })));
    if (!entries.length) return '';
    return `<div class="d-sec"><h3>◈ 从备注识别到 <span class="muted" style="font-size:11px;font-weight:400">未写入，点确认加入自定义字段</span></h3>` +
      entries.map((e, i) => `<div class="d-info-row"><span class="ic">✦</span><span>${esc(DETECT_LABELS[e.kind] || e.kind)}: ${esc(e.value)}</span><button type="button" class="detect-adopt" data-i="${i}">加入</button></div>`).join('') + '</div>';
  }

  let logTime = '09:00';
  function initDateSelects() {
    const now = new Date();
    const dv = $('#logDate'); if (dv && !dv.value) dv.value = now.toISOString().slice(0, 10);
    logTime = `${String(now.getHours()).padStart(2,'0')}:${String(now.getMinutes()).padStart(2,'0')}`;
    const tv = $('#logTimeVal'); if (tv) tv.textContent = logTime;
    if ($('#logTimeBtn')) $('#logTimeBtn').onclick = () => openTimePicker(logTime, (hh, mm) => {
      logTime = `${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}`;
      $('#logTimeVal').textContent = logTime;
    });
  }
  function selectedDateTime() {
    const d = $('#logDate')?.value || new Date().toISOString().slice(0, 10);
    return `${d} ${logTime}:00`;
  }

  function bindEditForm() {
    const c = currentContact;
    // birthday type toggle (solar = vCard BDAY, lunar = contact_meta field)
    $$('.bday-type-btn').forEach(b => b.onclick = () => {
      const t = b.dataset.bt;
      $$('.bday-type-btn').forEach(x => x.classList.toggle('on', x === b));
      const sr = $('#editForm .bday-solar-row'), lr = $('#editForm .bday-lunar-row');
      if (sr) sr.hidden = t !== 'solar';
      if (lr) lr.hidden = t !== 'lunar';
      markDirty();
    });
    // star toggle (vCard-independent, saved to contact_meta)
    const st = $('#editForm .star-toggle');
    if (st) st.onclick = async () => {
      const next = st.dataset.star === '1' ? 0 : 1;
      const r = await post('contacts.php?action=meta', { uid: c.uid, starred: next });
      if (r.ok) {
        c.starred = next;
        st.dataset.star = next;
        st.classList.toggle('on', !!next);
        st.lastChild.textContent = next ? ' 已星标 · 点击取消' : ' 设为星标（置顶首页）';
        invalidateIndex(); toast(next ? '已加星标，首页置顶' : '已取消星标');
        loadStarBar();
      }
    };
    // "取消编辑" — discard edits (with guard) by reloading the pristine contact
    if ($('#editBtn')) $('#editBtn').onclick = () => attemptLeave(() => openContact(c.id, true));
    // add/remove repeatable rows
    $$('.mini-add').forEach(b => b.onclick = () => {
      const kind = b.dataset.add;
      const map = { phones: () => phoneRow({number:'',type:'CELL'}), emails: () => emailRow({address:'',type:'INTERNET'}), plates: () => plateRow({plate:'',note:''}), addresses: () => addressRow({type:'HOME'}), ims: () => imRow({value:'',type:'QQ'}), related: () => relatedRow({name:'',type:'SISTER'}), dates: () => dateRow({label:'',date:'',repeat:'once'}), fields: () => fieldRow({key:'',value:'',scope:'private'}) };
      $('#' + kind + 'Box').insertAdjacentHTML('beforeend', map[kind]());
      bindRowDeletes();
      markDirty();
    });
    function bindRowDeletes() {
      $$('.rep-row .r-del, .rep-block .r-del').forEach(x => x.onclick = () => { x.closest('.rep-row, .rep-block').remove(); markDirty(); });
    }
    bindRowDeletes();
    $('#photoBtn').onclick = () => openPhotoPicker(c);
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
      plates: collect('plates', row => {
        const p = row.querySelector('.plate-num')?.value.trim();
        return p ? { plate: p, note: (row.querySelector('.plate-note')?.value || '').trim(),
          inspection_due: row.querySelector('.plate-inspection')?.value || '',
          insurance_due: row.querySelector('.plate-insurance')?.value || '' } : null;
      }),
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
      // Save birthday type to contact_meta (lunar is web-only, never touches vCard).
      const btBtn = $('#editForm .bday-type-btn.on');
      const bdayType = btBtn ? btBtn.dataset.bt : 'solar';
      const importantDates = collect('dates', row => {
        const label = row.querySelector('.date-label')?.value.trim();
        const date = row.querySelector('.date-value')?.value;
        return (label && date) ? { label, date, repeat: row.querySelector('.date-repeat')?.value || 'once' } : null;
      });
      await post('contacts.php?action=meta', {
        uid: c.uid, bday_type: bdayType,
        lunar_bday: f.elements['lunar_bday']?.value || '',
        plates: payload.plates, important_dates: importantDates,
      });
      await saveCustomFields(c);
      invalidateIndex();
      toast('已保存');
      const bigWasOpen = $('#modalBox')?.classList.contains('modal-edit');
      await openContact(c.id, true);
      await loadContacts();
      synced = true; // openContact reset the guard; mark this session as synced
      if (bigWasOpen) await openBig(currentContact); // refresh expanded editor in place
      return true;
    }
    toast(r.error || '保存失败');
    return false;
  }

  // Save generic custom fields from the edit form (replace-all, empties = delete).
  async function saveCustomFields(c) {
    const fields = $$('#fieldsBox > *').map(row => ({
      key: row.querySelector('.field-key')?.value.trim() || '',
      value: row.querySelector('.field-val')?.value.trim() || '',
      scope: row.querySelector('.field-scope')?.value || 'private',
    })).filter(f => f.key && f.value);
    await post('contacts.php?action=fields', { uid: c.uid, fields });
  }

  // Create a yearly recurring reminder event for a date label (RRULE + VALARM).
  async function remindForDate(label, date, yearly) {
    const uid = currentContact?.uid;
    if (!uid || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    const rrule = yearly ? 'FREQ=YEARLY' : '';
    const payload = {
      title: `${currentContact.name} · ${label}`,
      starts_at: date + ' 09:00:00', ends_at: date + ' 09:15:00',
      all_day: 0, rrule, reminder_min: 1440, contact_uids: [uid],
      location: '', description: `${label} 自动提醒（${date}）`,
    };
    const r = await post('events.php?action=create', payload);
    toast(r.data && r.data.ok ? '已生成提醒日程（提前 1 天）' : '生成失败');
  }

  // Collect structured private memo blocks from the drawer
  function collectMetaBlocks() {
    return $$('#metaNotes .meta-block').map(b => {
      const inp = b.querySelector('.mb-label'), ta = b.querySelector('.mb-text');
      return {
        label: inp ? inp.value : (b.dataset.label || ''),
        text: ta ? ta.value : (b.dataset.text || ''),
        scope: b.dataset.scope || 'private',
      };
    });
  }

  // Save private memo (uid/visibility/starred/note_blocks) — shared by the button + leave guard
  async function submitMeta(c) {
    const r = await post('contacts.php?action=meta', {
      uid: c.uid, visibility: c.visibility, starred: c.starred,
      note_blocks: collectMetaBlocks(),
    });
    if (r.ok) {
      clearDirty(); synced = true;
      toast('备忘已保存');
      return true;
    }
    toast('保存失败');
    return false;
  }

  function bindDrawer() {
    const c = currentContact;
    $$('#importantDatesView .id-remind').forEach(b => b.onclick = () => {
      const d = (c.important_dates || [])[+b.dataset.idx];
      if (d) remindForDate(d.label, nextOccurrence(d) || d.date, d.repeat === 'yearly');
    });
    $$('#drawerBody .detect-adopt').forEach(b => b.onclick = async () => {
      const d = c.detected_fields || {};
      const entries = Object.entries(d).flatMap(([k, vals]) => (vals || []).map(v => ({ kind: k, value: v })));
      const e = entries[+b.dataset.i];
      if (!e) return;
      const fields = [...(c.custom_fields || []), { key: DETECT_LABELS[e.kind] || e.kind, value: e.value, scope: 'private' }];
      const r = await post('contacts.php?action=fields', { uid: c.uid, fields });
      if (r.ok) {
        c.custom_fields = fields;
        toast('已加入自定义字段，备注原文未改动');
        renderDetail(false);
      }
    });
    // entering edit view discards the memo field — guard unsaved memo edits
    $('#editBtn').onclick = () => attemptLeave(() => renderDetail(true));
    if ($('#delContactBtn')) $('#delContactBtn').onclick = deleteCurrentContact;
    if ($('#mergeBtn')) $('#mergeBtn').onclick = openMergeContact;
    if ($('#shareBtn')) $('#shareBtn').onclick = shareCurrentContact;
    if ($('#addContactEvent')) $('#addContactEvent').onclick = () => {
      closeDrawerSilent('calendar');
      switchTab('calendar');
      setTimeout(() => eventModal(null, c.uid), 150);
    };
    const saveTags = async (cats) => {
      const r = await post('tags.php', { id: c.id, uid: c.uid, categories: cats });
      if (r.ok) { c.categories = cats; toast('标签已同步到手机'); openContact(c.id, true); }
      else toast('保存失败');
    };
    $('#tagAddBtn').onclick = () => { const v = $('#tagInput').value.trim(); if (v) saveTags([...new Set([...c.categories, v])]); };
    $('#tagInput').onkeydown = e => { if (e.key === 'Enter') $('#tagAddBtn').click(); };
    $$('#tagEdit .t').forEach(t => t.onclick = () => saveTags(c.categories.filter(x => x !== t.dataset.tag)));
    $$('.qtag').forEach(b => b.onclick = () => saveTags([...new Set([...c.categories, b.dataset.qtag])]));
    // star toggle from hero (name row) or edit form — both use data-star
    const toggleStar = async (btn) => {
      const next = btn.dataset.star === '1' ? 0 : 1;
      const r = await post('contacts.php?action=meta', { uid: c.uid, starred: next });
      if (r.ok) { invalidateIndex(); toast(next ? '已加星标' : '已取消星标'); openContact(c.id, true); loadContacts(); }
    };
    if ($('#heroStar')) $('#heroStar').onclick = () => toggleStar($('#heroStar'));
    $$('.vis-btn.star-toggle').forEach(b => b.onclick = () => toggleStar(b));
    // memo blocks are display-first records with inline edit / scope toggles
    if ($('#metaNotes')) {
      $('#metaNotes').addEventListener('click', async (e) => {
        const block = e.target.closest('.meta-block');
        if (!block) return;
        const editBtn = e.target.closest('.mb-edit');
        if (editBtn) {
          const data = { label: block.dataset.label || '', text: block.dataset.text || '', scope: block.dataset.scope || 'private' };
          block.outerHTML = metaBlockHtml(data, +block.dataset.i, true);
          return;
        }
        const done = e.target.closest('.mb-done');
        if (done) {
          const label = block.querySelector('.mb-label').value.trim();
          const text = block.querySelector('.mb-text').value.trim();
          const scope = block.dataset.scope || 'private';
          block.outerHTML = metaBlockHtml({ label, text, scope }, +block.dataset.i, false);
          await submitMeta(c);
          return;
        }
        const sb = e.target.closest('.mb-scope-btn');
        if (sb) {
          const scope = sb.dataset.s;
          block.dataset.scope = scope;
          $$('.mb-scope-btn', block).forEach(x => x.classList.toggle('on', x === sb));
          block.classList.toggle('is-shared', scope === 'shared');
          await submitMeta(c);
          return;
        }
        const del = e.target.closest('.mb-del');
        if (del) { block.remove(); await submitMeta(c); }
      });
    }
    if ($('#addMetaBlock')) $('#addMetaBlock').onclick = () => {
      const i = $$('#metaNotes .meta-block').length;
      $('#metaNotes').insertAdjacentHTML('beforeend', metaBlockHtml({label:'',text:''}, i, true));
      $('#metaNotes .meta-block:last-child .mb-label').focus();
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
      if (r.ok) { invalidateIndex(); toast('已删除'); openContact(c.id, true); }
    });
    $('#photoBtn').onclick = () => openPhotoPicker(c);
    if ($('#expandBtn')) $('#expandBtn').onclick = () => openBig(c);
    // attachments (reuse data prefetched in openContact when available)
    const pf = drawerPrefetch && drawerPrefetch.uid === c.uid ? drawerPrefetch.files : null;
    loadAttachments(c, pf);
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
  async function loadAttachments(c, prefetched) {
    const box = $('#attachList');
    if (!box) return;
    const { ok, data } = prefetched || await api(`file.php?action=list&uid=${encodeURIComponent(c.uid)}`);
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
        <img class="big-avatar" src="${photoUrl(c.uid)}" alt="" onerror="this.style.display='none'">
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
            <h3>◈ 相关日程</h3>
            <div id="bigEvents"><div class="muted">载入中…</div></div>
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
    loadContactEvents(c.uid);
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
    // Enlarge the ring under the cursor; when not hovering, restore to the ring
    // the selected value sits on. CSS :hover handles the single hovered digit.
    const setHoverRing = (ring) => {
      $$('#tpNumbers .tp-num').forEach(n => {
        const isInner = n.getAttribute('data-ring') === 'in';
        const base = (isInner === activeInner()) || n.classList.contains('sel');
        n.classList.toggle('outer', ring ? (isInner === (ring === 'in')) : base);
      });
    };
    const activeInner = () => stage === 'hour' ? hh >= 13 : false;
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
      // The ring the selected value sits on gets the larger font.
      const activeIn = activeInner();
      vals.forEach((v, i) => {
        const isHour = stage === 'hour';
        const angle = (i / vals.length) * Math.PI * 2 - Math.PI / 2;
        const isInnerPos = isHour && v >= 13;      // physical ring position (layout)
        const r = isInnerPos ? innerR : R;
        const x = cx + Math.cos(angle) * r;
        const y = cy + Math.sin(angle) * r;
        const sel = isHour ? v === hh : v === mm;
        const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
        t.setAttribute('x', x); t.setAttribute('y', y + 6);
        t.setAttribute('text-anchor', 'middle');
        // active ring = the ring the selected value sits on → larger font
        const onActiveRing = !isHour || (isInnerPos === activeIn);
        let cls = 'tp-num' + (sel ? ' sel' : '') + (onActiveRing ? ' outer' : '');
        t.setAttribute('class', cls);
        t.appendChild(document.createTextNode(isHour ? String(v).padStart(2, '0') : String(v).padStart(2, '0')));
        t.style.cursor = 'pointer';
        t.setAttribute('data-ring', isInnerPos ? 'in' : 'out');
        t.addEventListener('click', () => pick(v));
        // hovering a number enlarges its whole ring (layout stays put)
        t.addEventListener('mouseenter', () => setHoverRing(isInnerPos ? 'in' : 'out'));
        t.addEventListener('mouseleave', () => setHoverRing(null));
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

  // ---------- photo sources: local file / network paste / generated avatar ----------
  let photoPickerCleanup = null;
  function closePhotoModal() {
    if (photoPickerCleanup) { photoPickerCleanup(); photoPickerCleanup = null; }
    $('#modalMask').hidden = true;
    $('#modalBox').className = 'modal';
  }

  const AVATAR_STYLES = [['initial', '首字母'], ['geo', '几何'], ['rings', '光环']];
  function hashSeed(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  // Tiny self-contained generator (initial / mirrored mosaic / rings): no library, no network.
  function makeAvatar(style, seed) {
    const S = 512, cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const ctx = cv.getContext('2d');
    let h = hashSeed(seed || 'zhu');
    const rnd = () => { h ^= h << 13; h ^= h >>> 17; h ^= h << 5; h >>>= 0; return h / 4294967296; };
    const g = ctx.createLinearGradient(0, 0, S, S);
    g.addColorStop(0, '#14141e'); g.addColorStop(1, '#2a2210');
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
    const gold = ['#d4af37', '#e8c25a', '#fff3c4', '#8a6d1f'];
    if (style === 'initial') {
      ctx.strokeStyle = 'rgba(212,175,55,.35)'; ctx.lineWidth = 8;
      ctx.beginPath(); ctx.arc(S / 2, S / 2, 220, 0, Math.PI * 2); ctx.stroke();
      ctx.font = 'bold 300px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = gold[Math.floor(rnd() * 3)];
      ctx.fillText((seed || '祝').trim().charAt(0), S / 2, S / 2 + 12);
    } else if (style === 'geo') {
      const cell = S / 5;
      for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) {
        if (rnd() > .52) continue;
        ctx.fillStyle = gold[Math.floor(rnd() * gold.length)];
        ctx.globalAlpha = .55 + rnd() * .45;
        ctx.fillRect(x * cell, y * cell, cell, cell);
        if (x < 2) ctx.fillRect((4 - x) * cell, y * cell, cell, cell);
      }
      ctx.globalAlpha = 1;
    } else {
      for (let i = 0; i < 7; i++) {
        ctx.beginPath();
        ctx.arc(S / 2, S / 2, 40 + i * 34, rnd() * 6, rnd() * 6 + Math.PI * 1.4);
        ctx.strokeStyle = gold[i % gold.length];
        ctx.lineWidth = 6 + rnd() * 14;
        ctx.globalAlpha = .35 + rnd() * .6;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
    }
    return cv.toDataURL('image/png');
  }

  function openPhotoPicker(c) {
    const seed0 = c.name || c.uid || 'zhu';
    let avStyle = 'initial';
    $('#modalBox').className = 'modal modal-avpick';
    $('#modalBox').innerHTML = `
      <h3>◈ 设置头像</h3>
      <p class="muted" style="margin-bottom:14px">选一种来源，之后都能拖动 / 缩放裁剪</p>
      <div class="av-tabs">
        <button class="av-tab active" data-src="file">本地上传</button>
        <button class="av-tab" data-src="net">网络粘贴</button>
        <button class="av-tab" data-src="gen">生成头像</button>
      </div>
      <div class="av-pane" data-pane="file">
        <label class="btn-gold av-file">选择照片<input type="file" id="avFile" accept="image/*" hidden></label>
        <div class="av-drop" id="avDrop">把图片拖到这里，或按 Ctrl+V 粘贴剪贴板图片</div>
      </div>
      <div class="av-pane" data-pane="net" hidden>
        <label class="field"><span>图片网址</span><input id="avUrl" placeholder="https://..."></label>
        <button class="btn-sm" id="avFetch">下载并裁剪</button>
        <p class="muted av-hint">服务端下载后同样进入裁剪（绕开跨域）。生成头像站的 png 链接也可以直接贴这里。</p>
        <button class="btn-sm" id="avPaste">粘贴剪贴板图片</button>
        <p class="muted av-hint">剪贴板里有图片时，直接 Ctrl+V 即可。</p>
      </div>
      <div class="av-pane" data-pane="gen" hidden>
        <div class="av-styles" id="avStyles"></div>
        <label class="field"><span>种子（决定图案，默认用姓名）</span><input id="avSeed" value="${esc(seed0)}"></label>
        <button class="btn-sm" id="avGen">生成并裁剪</button>
        <p class="muted av-hint">纯前端 canvas 生成，零依赖、不上传任何数据。</p>
      </div>
      <div class="modal-actions"><button class="btn-sm" id="avCancel">取消</button></div>`;
    $('#modalMask').hidden = false;

    const show = s => $$('.av-pane').forEach(p => p.hidden = p.dataset.pane !== s);
    $$('.av-tab').forEach(t => t.onclick = () => {
      $$('.av-tab').forEach(x => x.classList.toggle('active', x === t)); show(t.dataset.src);
    });
    const renderStyles = seed => {
      $('#avStyles').innerHTML = AVATAR_STYLES.map(([k, l]) =>
        `<button class="av-style ${k === avStyle ? 'active' : ''}" data-style="${k}"><img src="${makeAvatar(k, seed)}" alt=""><span>${l}</span></button>`).join('');
      $$('.av-style').forEach(b => b.onclick = () => { avStyle = b.dataset.style; renderStyles($('#avSeed').value.trim() || seed0); });
    };
    renderStyles(seed0);
    $('#avCancel').onclick = closePhotoModal;
    $('#avFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) openPhotoCrop(f, c); };
    $('#avFetch').onclick = async () => {
      const url = $('#avUrl').value.trim();
      if (!url) { toast('请填入图片网址'); return; }
      const btn = $('#avFetch'); btn.disabled = true; btn.textContent = '下载中…';
      const { ok, data } = await post('photo.php?action=proxy', { url });
      btn.disabled = false; btn.textContent = '下载并裁剪';
      if (!ok || !data.ok) { toast((data && data.error) || '下载失败'); return; }
      openPhotoCrop(data.data, c);
    };
    $('#avPaste').onclick = async () => {
      try {
        for (const it of await navigator.clipboard.read()) {
          const t = it.types.find(x => x.startsWith('image/'));
          if (t) { openPhotoCrop(await it.getType(t), c); return; }
        }
        toast('剪贴板里没有图片，可直接 Ctrl+V');
      } catch { toast('无法读取剪贴板，请用 Ctrl+V 粘贴'); }
    };
    $('#avSeed').oninput = () => renderStyles($('#avSeed').value.trim() || seed0);
    $('#avGen').onclick = () => openPhotoCrop(makeAvatar(avStyle, $('#avSeed').value.trim() || seed0), c);

    const onPaste = e => {
      const img = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
      if (img) { const f = img.getAsFile(); if (f) { e.preventDefault(); openPhotoCrop(f, c); return; } }
      const txt = (e.clipboardData?.getData('text') || '').trim();
      if (/^https?:\/\/\S+$/i.test(txt) && $('#avUrl')) {
        $('#avUrl').value = txt; show('net');
        $$('.av-tab').forEach(x => x.classList.toggle('active', x.dataset.src === 'net'));
        toast('网址已填入');
      }
    };
    const onOver = e => { e.preventDefault(); $('#avDrop')?.classList.add('over'); };
    const onLeave = () => $('#avDrop')?.classList.remove('over');
    const onDrop = e => {
      e.preventDefault(); onLeave();
      const f = [...e.dataTransfer.files].find(x => x.type.startsWith('image/'));
      if (f) openPhotoCrop(f, c);
    };
    const box = $('#modalBox');
    document.addEventListener('paste', onPaste);
    box.addEventListener('dragover', onOver); box.addEventListener('dragleave', onLeave); box.addEventListener('drop', onDrop);
    photoPickerCleanup = () => {
      document.removeEventListener('paste', onPaste);
      box.removeEventListener('dragover', onOver); box.removeEventListener('dragleave', onLeave); box.removeEventListener('drop', onDrop);
    };
  }

  // ---------- photo crop (canvas, square avatar) — shared by every source ----------
  function openPhotoCrop(source, c) {
    if (photoPickerCleanup) { photoPickerCleanup(); photoPickerCleanup = null; }
    const load = src => {
      const img = new Image();
      img.onload = () => renderPhotoCrop(img, c);
      img.onerror = () => toast('图片读取失败');
      img.src = src;
    };
    if (typeof source === 'string') load(source);
    else {
      const reader = new FileReader();
      reader.onload = () => load(String(reader.result));
      reader.onerror = () => toast('图片读取失败');
      reader.readAsDataURL(source);
    }
  }
  function renderPhotoCrop(img, c) {
    const SIZE = 320;
    $('#modalBox').className = 'modal modal-crop';
    $('#modalBox').innerHTML = `
      <h3>◈ 设置头像</h3>
      <p class="muted" style="margin-bottom:12px">拖动图片、用滑块缩放，选好圆形/方形头像的范围</p>
      <div class="crop-stage" id="cropStage"><img id="cropImg" draggable="false"></div>
      <div class="crop-row"><span>缩放</span><input type="range" id="cropZoom" min="100" max="300" value="100"></div>
      <div class="modal-actions">
        <button class="btn-sm" id="cropCancel">取消</button>
        <button class="btn-gold" id="cropOk" style="width:auto">确定并上传</button>
      </div>`;
    $('#modalMask').hidden = false;
    const ci = $('#cropImg'), zoom = $('#cropZoom');
    ci.src = img.src;
    let scale = 1, ox = 0, oy = 0;
    const base = Math.max(SIZE / img.width, SIZE / img.height);
    const draw = () => {
      const w = img.width * base * scale, h = img.height * base * scale;
      ci.style.width = w + 'px'; ci.style.height = h + 'px';
      const minX = SIZE - w, minY = SIZE - h;
      ox = Math.min(0, Math.max(minX, ox)); oy = Math.min(0, Math.max(minY, oy));
      ci.style.transform = `translate(${ox}px,${oy}px)`;
    };
    draw();
    zoom.oninput = () => { scale = +zoom.value / 100; draw(); };
    let drag = null;
    ci.addEventListener('pointerdown', e => { drag = { x: e.clientX - ox, y: e.clientY - oy }; ci.setPointerCapture(e.pointerId); e.preventDefault(); });
    ci.addEventListener('pointermove', e => { if (!drag) return; ox = e.clientX - drag.x; oy = e.clientY - drag.y; draw(); });
    ci.addEventListener('pointerup', () => drag = null);
    ci.addEventListener('pointercancel', () => drag = null);
    $('#cropCancel').onclick = closePhotoModal;
    $('#cropOk').onclick = async () => {
      const cv = document.createElement('canvas'); cv.width = SIZE; cv.height = SIZE;
      const ctx = cv.getContext('2d');
      ctx.drawImage(img, ox, oy, img.width * base * scale, img.height * base * scale);
      cv.toBlob(async (blob) => {
        if (!blob) { toast('裁剪失败'); return; }
        const btn = $('#cropOk'); btn.disabled = true; btn.textContent = '上传中…';
        const fd = new FormData(); fd.append('uid', c.uid); fd.append('file', blob, 'avatar.jpg');
        let r = null, status = 0;
        try {
          const resp = await fetch('api/photo.php', { method: 'POST', credentials: 'same-origin', body: fd });
          status = resp.status;
          r = await resp.json().catch(() => null);
        } catch { toast('上传失败：网络错误'); btn.disabled = false; btn.textContent = '确定并上传'; return; }
        if (r && r.ok) {
          closePhotoModal();
          toast(r.note || '头像已更新');
          currentContact.etag = r.etag || currentContact.etag;
          afterPhoto();
        } else {
          toast((r && r.error) || ('上传失败（HTTP ' + status + '），请查看 PHP 错误日志'));
          btn.disabled = false; btn.textContent = '确定并上传';
        }
      }, 'image/jpeg', 0.9);
    };
  }
  function afterPhoto() {
    photoCacheVer = String(Date.now()); // bust cache only after a real upload
    const big = $('#modalBox')?.classList.contains('modal-edit');
    openContact(currentContact.id, true);
    if (big) setTimeout(() => openBig(currentContact), 50);
  }

  // ---------- shared contacts (public pool) ----------
  function shareCurrentContact() {
    const c = currentContact; if (!c) return;
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>⇄ 共享到公共池</h3>
      <p class="muted" style="margin-bottom:12px">把「${esc(c.name)}」变成公共档案。你手机里的联系人和称呼不会变，共享的只是网页端的备注、日程和交流记录。</p>
      <label class="field"><span>公共显示名</span><input id="shLabel" value="${esc(c.name)}" placeholder="共有人看到的名字，建议用中性称呼"></label>
      <p class="muted" style="font-size:11px">共享依据：电话 ${esc((c.tel || []).map(t => t.number).join('、') || '无')}。没有电话无法建立公共档案。</p>
      <div class="modal-actions"><button class="btn-sm" id="shCancel">取消</button><button class="btn-gold" id="shGo" style="width:auto">建立公共档案</button></div>`;
    $('#modalMask').hidden = false;
    $('#shCancel').onclick = () => { $('#modalMask').hidden = true; };
    $('#shGo').onclick = async () => {
      const r = await post('shared.php?action=create', { card_id: c.id, label: $('#shLabel').value.trim() });
      if (r.ok && r.data.ok) {
        $('#modalMask').hidden = true;
        toast('公共档案已建立');
        openSharedPerson(r.data.id);
      } else toast((r.data && r.data.error) || '建立失败');
    };
  }

  async function loadShared() {
    const r = await api('shared.php?action=list');
    const items = (r.data && r.data.items) || [];
    $('#sharedCount').textContent = `${items.length} 位共享联系人`;
    if (!items.length) {
      $('#sharedList').innerHTML = '<div class="muted" style="padding:20px">还没有共享联系人。在联系人详情页点「⇄ 共享」把某人加入公共池。</div>';
      return;
    }
    $('#sharedList').innerHTML = '<div class="contact-grid">' + items.map(p => {
      const phones = JSON.parse(p.phones || '[]');
      const silent = p.status === 'silent';
      const badge = `<span class="badge ${silent ? 'private' : 'shared'}">${silent ? '沉默' : '共享中'}</span>`;
      return `<div class="contact-card shared-card" data-pid="${p.id}">
        <div class="cc-badges">${badge}</div>
        <div class="cc-body">
          <div class="cc-head"><div class="cc-avatar">${esc(initial(p.label))}</div><div class="cc-id">
            <div class="cc-name">${esc(p.label)}</div>
            <div class="cc-org">${esc(p.owner_name ? '由 ' + p.owner_name + ' 共享' : '')}</div>
          </div></div>
          <div class="cc-tel">${esc(phones.join(' · '))}</div>
        </div>
      </div>`;
    }).join('') + '</div>';
    $$('#sharedList .contact-card').forEach(el => el.onclick = () => openSharedPerson(+el.dataset.pid));
  }

  async function openSharedPerson(pid) {
    const r = await api('shared.php?action=get&person_id=' + pid);
    if (!r.ok) { toast((r.data && r.data.error) || '载入失败'); return; }
    const p = r.data.person;
    const members = p.members.map(m => `<span class="t">${esc(m.displayname)}${m.role === 'owner' ? ' · 所有人' : ''}</span>`).join('');
    const contents = p.content.map(c => `
      <div class="log-item"><span class="log-kind">${esc(c.kind === 'note' ? '备注' : c.kind === 'event' ? '日程' : '交流')}</span>${esc(c.content)}
        <div class="log-meta">${esc(c.author_name || '')} · ${esc(c.created_at)}</div></div>`).join('') || '<div class="muted">还没有共享内容</div>';
    const pubNotes = (p.shared_notes || []).map(n => `
      <div class="log-item">${n.label ? `<b>${esc(n.label)}：</b>` : ''}${esc(n.text)}<div class="log-meta">${esc(n.author)} · 公共备忘</div></div>`).join('') || '<div class="muted">共有人还没有标记公共备忘</div>';
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>⇄ ${esc(p.label)}</h3>
      <p class="muted" style="font-size:11px;margin-bottom:8px">共有人：${members || '无'}</p>
      <div class="set-divider"></div>
      <h4 style="font-size:12px;color:var(--gold2);margin-bottom:8px">🌐 公共备忘（各人标为公共的栏目）</h4>
      <div style="max-height:160px;overflow:auto;margin-bottom:10px">${pubNotes}</div>
      <div class="set-divider"></div>
      <h4 style="font-size:12px;color:var(--gold2);margin-bottom:8px">共享内容</h4>
      <div style="max-height:220px;overflow:auto">${contents}</div>
      <div class="set-divider"></div>
      <label class="field"><span>添加共享内容（会署名）</span><select id="scKind"><option value="note">备注</option><option value="event">日程</option><option value="interaction">交流记录</option></select></label>
      <textarea id="scText" rows="2" placeholder="写下关于这个人的信息，共有人都能看到"></textarea>
      <button class="btn-sm" id="scAdd" style="margin-top:6px">添加</button>
      <div class="set-divider"></div>
      ${p.my_status === 'active' ? `<button class="btn-sm" id="scShare">+ 分享给其他人</button> <button class="btn-sm" id="scUnlink" style="color:var(--red)">退出共享</button>` : ''}
      <div class="modal-actions"><button class="btn-gold" id="scDone" style="width:auto">完成</button></div>`;
    $('#modalMask').hidden = false;
    $('#scDone').onclick = () => { $('#modalMask').hidden = true; loadShared(); };
    $('#scAdd').onclick = async () => {
      const content = $('#scText').value.trim();
      if (!content) { toast('请填写内容'); return; }
      const rr = await post('shared.php?action=content', { person_id: pid, kind: $('#scKind').value, content });
      if (rr.ok && rr.data.ok) { toast('已添加'); openSharedPerson(pid); }
      else toast((rr.data && rr.data.error) || '添加失败');
    };
    if ($('#scShare')) $('#scShare').onclick = () => openSharePicker(pid);
    if ($('#scUnlink')) $('#scUnlink').onclick = async () => {
      if (!confirm('退出这个公共档案？你手机里的联系人不会受影响，档案会保留给其他共有人。')) return;
      const rr = await post('shared.php?action=unlink', { person_id: pid });
      if (rr.ok && rr.data.ok) { toast('已退出共享'); $('#modalMask').hidden = true; loadShared(); }
    };
  }

  async function openSharePicker(pid) {
    const ur = await api('shared.php?action=users');
    const users = (ur.data && ur.data.items || []).filter(x => +x.id !== me.id);
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>分享给谁</h3>
      <p class="muted" style="margin-bottom:12px">选择一位共有人，系统会按电话找出他手机里可能是同一个人的联系人，由他确认。</p>
      <label class="field"><span>共有人</span><select id="spUser">${users.map(x => `<option value="${x.id}">${esc(x.displayname)}</option>`).join('')}</select></label>
      <div id="spCands"><div class="muted">选择用户后显示匹配候选…</div></div>
      <div class="modal-actions"><button class="btn-sm" id="spBack">返回</button><button class="btn-gold" id="spGo" style="width:auto">分享</button></div>`;
    $('#modalMask').hidden = false;
    let pickedCard = 0;
    const loadCands = async () => {
      const to = +$('#spUser').value;
      const cr = await api(`shared.php?action=candidates&person_id=${pid}&to_user=${to}`);
      const cands = (cr.data && cr.data.items) || [];
      pickedCard = 0;
      $('#spCands').innerHTML = cands.length
        ? cands.map(x => `<label class="imp-row"><input type="radio" name="spCard" value="${x.id}"><span class="imp-name">${esc(x.name)}</span><span class="imp-tel">匹配 ${esc(x.matched.join('、'))}</span></label>`).join('')
        : '<div class="muted">没找到电话匹配的联系人（对方仍可看到公共档案，只是没有本地关联）</div>';
      $$('#spCands input[name=spCard]').forEach(r => r.onchange = () => { pickedCard = +r.value; });
    };
    await loadCands();
    $('#spUser').onchange = loadCands;
    $('#spBack').onclick = () => openSharedPerson(pid);
    $('#spGo').onclick = async () => {
      const r = await post('shared.php?action=share', { person_id: pid, to_user: +$('#spUser').value, card_id: pickedCard });
      if (r.ok && r.data.ok) { toast('已分享'); openSharedPerson(pid); }
      else toast((r.data && r.data.error) || '分享失败');
    };
  }

  // ---------- create / delete / merge contacts ----------
  function openNewContact() {
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>◈ 新建联系人</h3>
      <p class="muted" style="margin-bottom:12px">新建的联系人会同步到你的手机通讯录</p>
      <label class="field"><span>姓名 *</span><input id="ncName" placeholder="必填"></label>
      <label class="field"><span>电话</span><input id="ncTel" placeholder="手机号 / 座机"></label>
      <label class="field"><span>公司 / 职位</span><input id="ncOrg" placeholder="公司"></label>
      <label class="field"><span>邮箱</span><input id="ncEmail" placeholder="可选"></label>
      <label class="field"><span>备注</span><textarea id="ncNote" rows="2" placeholder="可选，会同步到手机"></textarea></label>
      <div class="modal-actions">
        <button class="btn-sm" id="ncCancel">取消</button>
        <button class="btn-gold" id="ncGo" style="width:auto">创建</button>
      </div>`;
    $('#modalMask').hidden = false;
    $('#ncCancel').onclick = () => { $('#modalMask').hidden = true; };
    $('#ncGo').onclick = async () => {
      const fn = $('#ncName').value.trim();
      if (!fn) { toast('请填写姓名'); return; }
      const phones = []; const tel = $('#ncTel').value.trim(); if (tel) phones.push({ number: tel, type: 'CELL' });
      const emails = []; const em = $('#ncEmail').value.trim(); if (em) emails.push({ address: em, type: 'INTERNET' });
      const r = await post('contacts_crud.php?action=create', {
        fn, phones, emails, org: $('#ncOrg').value.trim(), note: $('#ncNote').value.trim()
      });
      if (r.ok && r.data.ok) {
        $('#modalMask').hidden = true;
        invalidateIndex();
        toast('联系人已创建');
        loadContacts();
        setTimeout(() => openContact(r.data.id), 300);
      } else toast((r.data && r.data.error) || '创建失败');
    };
  }

  function deleteCurrentContact() {
    const c = currentContact; if (!c) return;
    if (!confirm(`确定删除「${c.name}」吗？\n\n会从通讯录和你的手机移除，但会先存入沉淀联系人池，站长可恢复。`)) return;
    post('contacts_crud.php?action=delete', { id: c.id }).then(r => {
      if (r.ok && r.data.ok) {
        closeDrawerSilent();
        invalidateIndex(); toast('已移入沉淀联系人池');
        loadContacts();
      } else toast((r.data && r.data.error) || '删除失败');
    });
  }

  function openMergeContact() {
    const c = currentContact; if (!c) return;
    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>⊕ 合并联系人</h3>
      <p class="muted" style="margin-bottom:12px">把另一个联系人的资料并入「${esc(c.name)}」，对方会移入沉淀池</p>
      <label class="field"><span>搜索要合并进来的联系人</span><input id="mgSearch" placeholder="输入姓名或电话"></label>
      <div id="mgResults" class="imp-list" style="max-height:240px;overflow:auto;margin-top:8px"><div class="muted">输入关键词开始搜索…</div></div>
      <div class="modal-actions"><button class="btn-sm" id="mgCancel">取消</button></div>`;
    $('#modalMask').hidden = false;
    $('#mgCancel').onclick = () => { $('#modalMask').hidden = true; };
    let timer = null;
    $('#mgSearch').oninput = () => {
      clearTimeout(timer);
      const q = $('#mgSearch').value.trim();
      if (!q) { $('#mgResults').innerHTML = '<div class="muted">输入关键词开始搜索…</div>'; return; }
      timer = setTimeout(async () => {
        const r = await api(`contacts.php?action=list&q=${encodeURIComponent(q)}&page=1&pageSize=20`);
        const items = ((r.data && r.data.contacts) || []).filter(x => x.uid !== c.uid);
        if (!items.length) { $('#mgResults').innerHTML = '<div class="muted">没有匹配的联系人</div>'; return; }
        $('#mgResults').innerHTML = items.map(x => `<label class="imp-row"><input type="radio" name="mgPick" value="${x.id}"><span class="imp-name">${esc(x.name)}</span><span class="imp-tel">${esc((x.tel || []).map(t => t.number).join(' '))}</span></label>`).join('');
        $$('#mgResults input[name=mgPick]').forEach(radio => radio.onchange = async () => {
          const srcName = items.find(x => +x.id === +radio.value)?.name || '';
          if (!confirm(`确定把「${srcName}」并入「${c.name}」吗？\n\n对方的备注、标签、交流记录会并过来，对方移入沉淀池。`)) return;
          const mr = await post('contacts_crud.php?action=merge', { target_id: c.id, source_id: +radio.value });
          if (mr.ok && mr.data.ok) {
            $('#modalMask').hidden = true;
            invalidateIndex(); toast('合并完成');
            closeDrawerSilent();
            loadContacts();
          } else toast((mr.data && mr.data.error) || '合并失败');
        });
      }, 300);
    };
  }

  // ---------- settings (instant, no save button) ----------
  function openSettings(tab) {
    if (tab && typeof tab !== 'string') tab = 'basic'; // onclick passes the Event object
    const isOwner = (me && me.role === 'owner');
    const tabs = [['basic','基本设定'], ['password','密码'], ['archive','沉淀池'], ['silent','共享管理'], ['data','导入导出']];
    let cur = tab || 'basic';
    if ((cur === 'archive' || cur === 'silent') && !isOwner) cur = 'basic';
    $('#modalBox').className = 'modal modal-settings';
    const render = () => {
      $('#modalBox').innerHTML = `
        <h3>⚙ 设置</h3>
        <div class="set-tabs">${tabs.filter(t => !['archive','silent'].includes(t[0]) || isOwner).map(([k,l]) => `<button class="set-tab ${cur===k?'on':''}" data-tab="${k}">${l}</button>`).join('')}</div>
        <div class="set-body">${setTabHtml(cur)}</div>
        <div class="modal-actions"><button class="btn-gold" id="setDone" style="width:auto">完成</button></div>`;
      $$('.set-tab').forEach(b => b.onclick = () => { cur = b.dataset.tab; render(); });
      $('#setDone').onclick = () => { $('#modalMask').hidden = true; };
      bindSettingsTab(cur);
    };
    $('#modalMask').hidden = false;
    render();
  }

  function setTabHtml(tab) {
    if (tab === 'basic') return `
      <p class="muted" style="margin-bottom:12px">改动即时生效，会自动记住你的选择</p>
      <label class="field"><span>界面主题</span><select id="setTheme"><option value="dark" ${(window.ZhuTheme?.get()||'dark')==='dark'?'selected':''}>暗色 · 黑金</option><option value="light" ${window.ZhuTheme?.get()==='light'?'selected':''}>明亮 · 浅色</option></select></label>
      <label class="field"><span>每页显示</span><select id="setPageSize">${[10,20,50,100,200].map(n => `<option value="${n}" ${prefs.pageSize==n?'selected':''}>${n} 位</option>`).join('')}</select></label>
      <label class="field"><span>联系人排序</span><select id="setSort"><option value="card" ${prefs.sort==='card'?'selected':''}>按导入顺序</option><option value="name" ${prefs.sort==='name'?'selected':''}>按姓名</option><option value="recent" ${prefs.sort==='recent'?'selected':''}>按最近联系（久未联系沉底）</option></select></label>
      <label class="field"><span>默认查看范围</span><select id="setScope"><option value="all" ${prefs.scope==='all'?'selected':''}>全部</option><option value="shared" ${prefs.scope==='shared'?'selected':''}>公客</option><option value="mine" ${prefs.scope==='mine'?'selected':''}>私客</option><option value="starred" ${prefs.scope==='starred'?'selected':''}>星标</option></select></label>
      <label class="field"><span>列表密度</span><select id="setDensity"><option value="comfy" ${prefs.density==='comfy'?'selected':''}>舒适</option><option value="dense" ${prefs.density==='dense'?'selected':''}>紧凑（一屏看更多）</option></select></label>
      <label class="field"><span>头像形状</span><select id="setAvatar"><option value="round" ${prefs.avatar==='round'?'selected':''}>圆形</option><option value="square" ${prefs.avatar==='square'?'selected':''}>圆角方形</option></select></label>
      <label class="field"><span>日历每周起始</span><select id="setWeekStart"><option value="0" ${(+prefs.weekStart||0)===0?'selected':''}>周日</option><option value="1" ${(+prefs.weekStart||0)===1?'selected':''}>周一</option></select></label>`;
    if (tab === 'password') return `
      <p class="muted" style="margin-bottom:12px">修改后网页登录和手机 DAVx5 同步密码会一并更新</p>
      <label class="field"><span>原密码</span><input type="password" id="pwdOld" placeholder="当前密码" autocomplete="current-password"></label>
      <div class="ev-row">
        <label class="field"><span>新密码</span><input type="password" id="pwdNew" placeholder="至少 6 位" autocomplete="new-password"></label>
        <label class="field"><span>确认新密码</span><input type="password" id="pwdNew2" placeholder="再输一次" autocomplete="new-password"></label>
      </div>
      <button class="btn-sm" id="pwdChange" style="margin-top:6px">修改密码</button>`;
    if (tab === 'archive') return `
      <p class="muted" style="margin-bottom:12px">被删除的联系人先沉淀在这里，可恢复或彻底删除。测试联系人也可以沉淀进来反复使用。</p>
      <div id="archList"><div class="muted">载入中…</div></div>`;
    if (tab === 'silent') return `
      <p class="muted" style="margin-bottom:12px">所有共有人都退出后，公共档案会沉淀到这里。你可以指定接任人重新激活，或彻底删除。</p>
      <div id="silentList"><div class="muted">载入中…</div></div>`;
    if (tab === 'data') return `
      <label class="field"><span>导入联系人</span><label class="btn-sm upload-label">选择 .vcf 文件<input type="file" id="setImport" accept=".vcf,text/vcard" hidden></label></label>
      <p class="muted" style="font-size:11px;margin-bottom:14px">导入前会先预览、标出可能重复的人，由你决定哪些导入</p>
      <div class="set-divider"></div>
      <label class="field"><span>导出联系人</span><label class="btn-sm" id="exportBtn" style="display:inline-block">导出全部为 .vcf</label></label>
      <p class="muted" style="font-size:11px">导出你自己的全部联系人，可用于备份或迁移到手机</p>`;
    return '';
  }

  function bindSettingsTab(tab) {
    if (tab === 'basic') {
      const apply = () => {
        if (window.ZhuTheme && $('#setTheme')) {
          const t = window.ZhuTheme.set($('#setTheme').value);
          prefs.theme = t;
        }
        prefs.pageSize = +$('#setPageSize').value;
        prefs.sort = $('#setSort').value;
        prefs.scope = $('#setScope').value;
        prefs.density = $('#setDensity').value;
        prefs.avatar = $('#setAvatar').value;
        const weekStartChanged = (+prefs.weekStart || 0) !== +$('#setWeekStart').value;
        prefs.weekStart = +$('#setWeekStart').value;
        savePrefs();
        applyPrefs();
        page = 1; loadContacts();
        if (weekStartChanged && typeof loadCalendar === 'function' && $('#calMonth')) loadCalendar();
        toast('设置已生效');
      };
      ['#setTheme','#setPageSize','#setSort','#setScope','#setDensity','#setAvatar','#setWeekStart'].forEach(s => $(s).onchange = apply);
    }
    if (tab === 'password') {
      $('#pwdChange').onclick = async () => {
        const oldPwd = $('#pwdOld').value, newPwd = $('#pwdNew').value, newPwd2 = $('#pwdNew2').value;
        if (!oldPwd || !newPwd) { toast('请填写原密码和新密码'); return; }
        if (newPwd.length < 6) { toast('新密码至少 6 位'); return; }
        if (newPwd !== newPwd2) { toast('两次新密码不一致'); return; }
        const r = await post('auth.php?action=password', { old_password: oldPwd, new_password: newPwd });
        if (r.ok && r.data.ok) {
          $('#pwdOld').value = ''; $('#pwdNew').value = ''; $('#pwdNew2').value = '';
          toast('密码已修改，网页和手机同步密码均已更新');
        } else toast((r.data && r.data.error) || '修改失败');
      };
    }
    if (tab === 'archive') loadArchive();
    if (tab === 'silent') loadSilent();
    if (tab === 'data') {
      $('#setImport').onchange = async (e) => {
        const file = e.target.files[0]; e.target.value = '';
        if (!file) return;
        const fd = new FormData(); fd.append('file', file);
        toast('正在解析 vcf…');
        const r = await api('import.php?action=preview', { method: 'POST', body: fd });
        if (!r.ok || !r.data.items) { toast(r.data.error || '解析失败'); return; }
        openImportPreview(r.data.items);
      };
      $('#exportBtn').onclick = exportContacts;
    }
  }

  async function loadArchive() {
    const r = await api('archive.php?action=list');
    const items = (r.data && r.data.items) || [];
    if (!items.length) { $('#archList').innerHTML = '<div class="muted">沉淀池是空的</div>'; return; }
    $('#archList').innerHTML = items.map(a => `
      <div class="arch-row">
        <div class="arch-info"><b>${esc(a.name || '(无姓名)')}</b><div class="muted" style="font-size:11px">原所有人 ${esc(a.owner_name||'')} · 删除人 ${esc(a.deleted_by_name||'')} · ${esc(a.deleted_at)}</div></div>
        <div class="arch-acts"><button class="btn-sm" data-restore="${a.id}">恢复</button><button class="btn-sm" data-purge="${a.id}" style="color:var(--red)">彻底删除</button></div>
      </div>`).join('');
    $$('#archList [data-restore]').forEach(b => b.onclick = async () => {
      const r = await post('archive.php?action=restore', { id: +b.dataset.restore });
      if (r.ok && r.data.ok) { toast('已恢复到原所有人的通讯录'); loadArchive(); loadContacts(); }
      else toast((r.data && r.data.error) || '恢复失败');
    });
    $$('#archList [data-purge]').forEach(b => b.onclick = async () => {
      if (!confirm('彻底删除？这个联系人的所有备注、日程、交流记录都会一并删除，无法恢复。')) return;
      const r = await post('archive.php?action=purge', { id: +b.dataset.purge });
      if (r.ok && r.data.ok) { toast('已彻底删除'); loadArchive(); }
      else toast((r.data && r.data.error) || '删除失败');
    });
  }

  async function loadSilent() {
    const r = await api('shared.php?action=silent');
    const items = (r.data && r.data.items) || [];
    if (!items.length) { $('#silentList').innerHTML = '<div class="muted">没有沉默的公共档案</div>'; return; }
    const ur = await api('shared.php?action=users');
    const users = (ur.data && ur.data.items) || [];
    $('#silentList').innerHTML = items.map(p => `
      <div class="arch-row">
        <div class="arch-info"><b>${esc(p.label)}</b><div class="muted" style="font-size:11px">发起人 ${esc(p.creator||'')} · ${esc(p.created_at)} · 电话 ${esc(JSON.parse(p.phones||'[]').join('、'))}</div></div>
        <div class="arch-acts">
          <select class="silent-user" data-id="${p.id}">${users.map(x => `<option value="${x.id}">${esc(x.displayname)}</option>`).join('')}</select>
          <button class="btn-sm" data-revive="${p.id}">指定接任</button>
          <button class="btn-sm" data-purge="${p.id}" style="color:var(--red)">彻底删除</button>
        </div>
      </div>`).join('');
    $$('#silentList [data-revive]').forEach(b => b.onclick = async () => {
      const to = +$(`#silentList .silent-user[data-id="${b.dataset.revive}"]`).value;
      const rr = await post('shared.php?action=decide', { person_id: +b.dataset.revive, decision: 'reactivate', to_user: to });
      if (rr.ok && rr.data.ok) { toast('已重新激活'); loadSilent(); }
      else toast((rr.data && rr.data.error) || '失败');
    });
    $$('#silentList [data-purge]').forEach(b => b.onclick = async () => {
      if (!confirm('彻底删除这个公共档案？所有共享内容会一并删除，无法恢复。')) return;
      const rr = await post('shared.php?action=decide', { person_id: +b.dataset.purge, decision: 'purge' });
      if (rr.ok && rr.data.ok) { toast('已彻底删除'); loadSilent(); }
      else toast((rr.data && rr.data.error) || '失败');
    });
  }

  function exportContacts() {
    toast('开始导出，浏览器会下载 .vcf 文件');
    window.location.href = 'api/contacts_crud.php?action=export';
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
  if ($('#addContactBtn')) $('#addContactBtn').onclick = openNewContact;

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
    let s2 = iv;
    if (p.FREQ === 'WEEKLY' && p.BYDAY) {
      const m = { SU: '日', MO: '一', TU: '二', WE: '三', TH: '四', FR: '五', SA: '六' };
      s2 += '（周' + p.BYDAY.split(',').map(x => m[x] || x).join('、') + '）';
    }
    if (p.COUNT) s2 += `，共 ${p.COUNT} 次`;
    if (p.UNTIL) s2 += `，至 ${p.UNTIL.slice(0, 4)}-${p.UNTIL.slice(4, 6)}-${p.UNTIL.slice(6, 8)}`;
    return s2;
  }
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

  // Grid range includes leading/trailing days so adjacent-month cells show events too.
  function calGridRange() {
    const ws = +(prefs.weekStart ?? 0); // 0 = Sunday, 1 = Monday
    const firstDow = new Date(calYear, calMonth, 1).getDay();
    const offset = (firstDow - ws + 7) % 7;
    const days = new Date(calYear, calMonth + 1, 0).getDate();
    const fill = (7 - (offset + days) % 7) % 7;
    const first = new Date(calYear, calMonth, 1 - offset);
    const last = new Date(calYear, calMonth, days + fill);
    return { ws, offset, days, fill, first, count: offset + days + fill, from: localYmd(first), to: localYmd(last) };
  }

  // Solar date of one birthday occurrence in a given year (lunar + leap aware).
  function birthdayInYear(b, y) {
    if (b.type === 'lunar') {
      const mm = String(b.lunar || '').match(/^(\d{1,2})-(\d{1,2})(闰)?$/);
      if (!mm) return null;
      const mo = +mm[1], da = +mm[2];
      let lu = null;
      try { lu = Lunar.fromYmd(y, mm[3] ? -mo : mo, da); } catch(e) {}
      if (!lu && mm[3]) { try { lu = Lunar.fromYmd(y, mo, da); } catch(e2) {} }
      return lu ? lu.getSolar().toYmd() : null;
    }
    const mm = String(b.solar || '').match(/(?:^|-)(\d{1,2})-(\d{1,2})$/);
    if (!mm) return null;
    const mo = +mm[1], da = +mm[2];
    if (mo < 1 || mo > 12) return null;
    const dim = new Date(y, mo, 0).getDate();
    return `${y}-${pad2(mo)}-${pad2(Math.min(da, dim))}`;
  }

  function buildBirthMap(from, to) {
    const map = new Map();
    if (!calBirths || !calBirths.length) return map;
    const y1 = +from.slice(0, 4), y2 = +to.slice(0, 4);
    for (const b of calBirths) for (let y = y1; y <= y2; y++) {
      const date = birthdayInYear(b, y);
      if (!date || date < from || date > to) continue;
      if (!map.has(date)) map.set(date, []);
      map.get(date).push({ id: b.id, name: b.name, label: b.type === 'lunar' ? lunarBdayText(b.lunar) : b.solar });
    }
    return map;
  }

  async function loadCalendar() {
    const g = calGridRange();
    const birthReq = calBirths ? Promise.resolve({ ok: true, data: { items: calBirths } })
                               : api('contacts.php?action=birthdays');
    const [evRes, bRes] = await Promise.all([
      api(`events.php?action=list&from=${g.from}&to=${g.to}`), birthReq
    ]);
    if (!evRes.ok) return;
    if (bRes.ok) calBirths = (bRes.data && bRes.data.items) || [];
    calEvents = evRes.data.items || [];
    calNames = evRes.data.names || {};
    // Index once per load; renderCalendar/dayList then do O(1) lookups instead of scanning all events 42 times.
    calByDate = new Map();
    for (const e of calEvents) {
      const k = evDate(e);
      if (!calByDate.has(k)) calByDate.set(k, []);
      calByDate.get(k).push(e);
    }
    for (const arr of calByDate.values()) {
      arr.sort((a, b) => (a.all_day ? 0 : 1) - (b.all_day ? 0 : 1) ||
        (a._start || a.starts_at).localeCompare(b._start || b.starts_at));
    }
    calBirthByDate = buildBirthMap(g.from, g.to);
    renderCalendar();
    renderDayList();
  }

  // Short lunar label for a calendar cell: festival > solar term > lunar day.
  function lunarCellLabel(y, m, d) {
    try {
      const lu = Solar.fromYmd(y, m + 1, d).getLunar();
      const fests = lu.getFestivals();
      if (fests && fests.length) return { text: fests[0], kind: 'festival' };
      const jq = lu.getJieQi();
      if (jq) return { text: jq, kind: 'jieqi' };
      const dayCn = lu.getDayInChinese();
      if (dayCn === '初一') return { text: lu.getMonthInChinese() + '月', kind: 'month' };
      return { text: dayCn, kind: 'day' };
    } catch(e) { return null; }
  }
  function renderCalendar() {
    $('#calTitle').textContent = `${calYear} 年 ${calMonth + 1} 月`;
    const g = calGridRange();
    const today = localYmd(new Date());
    const dowNames = ['日','一','二','三','四','五','六'];
    const cells = Array.from({length: 7}, (_, i) => `<div class="cal-dow">${dowNames[(g.ws + i) % 7]}</div>`);
    const maxRows = window.matchMedia('(max-width:900px)').matches ? 2 : 3;
    for (let i = 0; i < g.count; i++) {
      const dt = new Date(g.first.getFullYear(), g.first.getMonth(), g.first.getDate() + i);
      const date = localYmd(dt);
      const inMonth = dt.getFullYear() === calYear && dt.getMonth() === calMonth;
      const cls = ['cal-cell', inMonth ? '' : 'other', date === today ? 'today' : '', date === calSelected ? 'selected' : ''].filter(Boolean).join(' ');
      const lc = lunarCellLabel(dt.getFullYear(), dt.getMonth(), dt.getDate());
      const lunarHtml = lc ? `<span class="cal-lunar lk-${lc.kind}" title="${esc(lc.kind === 'festival' ? '节日' : '农历')} ${esc(lc.text)}">${esc(lc.text)}</span>` : '';
      const evs = calByDate.get(date) || [];
      const bdays = calBirthByDate.get(date) || [];
      const dues = (window.__dueItems || []).filter(x => x.date === date);
      const rows = [];
      for (const e of evs) {
        const t = e.all_day ? '全天' : (e._start || e.starts_at).slice(11, 16);
        rows.push(`<div class="cal-ev${e.rrule ? ' rec' : ''}${e.all_day ? ' allday' : ''}" data-id="${e.id}" title="${esc(t + ' ' + e.title + (e.location ? ' · ' + e.location : ''))}"><span class="cal-ev-t">${t}</span><span class="cal-ev-x">${esc(e.title)}</span></div>`);
      }
      for (const b of bdays) {
        rows.push(`<div class="cal-ev bday" data-cid="${b.id}" title="${esc(b.name + ' 生日 · ' + b.label)}">🎂 ${esc(b.name)}</div>`);
      }
      for (const d of dues) {
        rows.push(`<div class="cal-ev due${d.kind === 'vehicle' ? ' vehicle' : ''}" data-due="${esc(d.label)}|${esc(d.date)}|${esc(d.repeat || 'once')}" data-cid="${d.id}" title="${esc(d.name + ' · ' + d.label)}">⏰ ${esc(d.label)}</div>`);
      }
      if (lc && lc.kind === 'festival') rows.push(`<div class="cal-ev fest" title="节日 ${esc(lc.text)}">🎊 ${esc(lc.text)}</div>`);
      const shown = rows.slice(0, maxRows).join('');
      const more = rows.length > maxRows ? `<span class="cal-more">+${rows.length - maxRows}</span>` : '';
      cells.push(`<div class="${cls}" data-date="${date}"><div class="cal-head"><span class="cal-num">${dt.getDate()}</span>${lunarHtml}</div><button type="button" class="cal-add" data-date="${date}" title="在这天新建日程">+</button><div class="cal-evs">${shown}${more}</div></div>`);
    }
    $('#calMonth').innerHTML = cells.join('');
  }

  function renderDayList() {
    $('#calDayTitle').textContent = `${calSelected} 日程`;
    const evs = calByDate.get(calSelected) || [];
    const bdays = calBirthByDate.get(calSelected) || [];
    const dues = (window.__dueItems || []).filter(x => x.date === calSelected);
    const bdayHtml = bdays.length
      ? `<div class="ce-bdays">🎂 ${bdays.map(b => `<a href="#" class="ce-person" data-cid="${b.id}" title="生日 · ${esc(b.label)}">${esc(b.name)}</a>`).join('、')}</div>`
      : '';
    const dueHtml = dues.map((x, i) => `<div class="cal-event due-event" data-due="${i}"><div class="ce-top"><b>⏰ ${esc(x.label)}</b><span class="ce-time">${x.kind === 'vehicle' ? '车辆' : '重要日期'}</span></div><div class="ce-meta">${esc(x.name)} · 到期日 ${esc(x.date)}</div><div class="ce-actions"><a href="#" class="ce-remind">生成重复日程</a></div></div>`).join('');
    const listHtml = evs.length ? evs.map(e => {
      const st = e._start || e.starts_at, en = e._end || e.ends_at;
      const time = e.all_day ? '全天' : (e.rrule ? st.slice(11, 16) : st.slice(11, 16) + '–' + en.slice(11, 16));
      const names = (e.contact_uids || '').split(',').filter(Boolean).map(u => ({ uid: u, name: calNames[u] || u.slice(0, 6) }));
      const namesHtml = names.length
        ? `<div class="ce-names">👤 ${names.map(n => `<a href="#" class="ce-person" data-cuid="${esc(n.uid)}">${esc(n.name)}</a>`).join('、')}</div>`
        : '';
      return `<div class="cal-event" data-id="${e.id}">
        <div class="ce-top"><b>${esc(e.title)}</b><span class="ce-time">${time}</span></div>
        ${e.rrule ? `<div class="ce-recur">🔁 ${esc(rruleLabel(e.rrule))}</div>` : ''}
        ${e.location ? `<div class="ce-meta">⌖ ${esc(e.location)}</div>` : ''}
        ${namesHtml}
        <div class="ce-actions"><a href="#" class="ce-edit">编辑</a><a href="#" class="ce-del" style="color:var(--red)">删除</a></div>
      </div>`;
    }).join('') : '<div class="muted">这一天没有日程</div>';
    $('#calDayList').innerHTML = bdayHtml + dueHtml + listHtml;
    $$('#calDayList .ce-remind').forEach(a => a.onclick = async e => {
      e.preventDefault();
      const x = dues[+a.closest('.cal-event').dataset.due];
      openContact(x.id);
      setTimeout(() => remindForDate(x.label, x.date, x.repeat === 'yearly'), 200);
    });
    $$('#calDayList .ce-person[data-cuid]').forEach(a => a.onclick = async e => {
      e.preventDefault();
      try {
        const { ok, data } = await api('contacts.php?action=find&uid=' + encodeURIComponent(a.dataset.cuid));
        if (ok && data.id) { switchTab('contacts'); openContact(data.id); }
        else toast('联系人已不在通讯录');
      } catch (_) { toast('打开失败'); }
    });
    $$('#calDayList .ce-person[data-cid]').forEach(a => a.onclick = e => { e.preventDefault(); openContact(+a.dataset.cid); });
    $$('#calDayList .ce-edit').forEach(a => a.onclick = e => { e.preventDefault(); eventModal(calEvents.find(x => x.id === +a.closest('.cal-event').dataset.id)); });
    $$('#calDayList .ce-del').forEach(a => a.onclick = async e => {
      e.preventDefault();
      if (!confirm('删除这个日程？')) return;
      await del('events.php', { id: +a.closest('.cal-event').dataset.id });
      toast('已删除'); loadCalendar();
    });
  }

  function bindCalendarControls() {
    const month = $('#calMonth');
    if (month) {
      // One delegated handler covers hover "+", event bars, birthday chips and date cells.
      month.onclick = e => {
        const add = e.target.closest('.cal-add');
        if (add) { e.stopPropagation(); eventModal(null, null, add.dataset.date); return; }
        const bar = e.target.closest('.cal-ev[data-id]');
        if (bar) { e.stopPropagation(); const ev = calEvents.find(x => x.id === +bar.dataset.id); if (ev) eventModal(ev); return; }
        const due = e.target.closest('.cal-ev.due[data-cid]');
        if (due) { e.stopPropagation(); openContact(+due.dataset.cid); return; }
        const bday = e.target.closest('.cal-ev[data-cid]');
        if (bday) { e.stopPropagation(); openContact(+bday.dataset.cid); return; }
        const cell = e.target.closest('.cal-cell[data-date]');
        if (!cell) return;
        const date = cell.dataset.date;
        const [y, m] = date.split('-').map(Number);
        if (y !== calYear || m - 1 !== calMonth) { calYear = y; calMonth = m - 1; calSelected = date; loadCalendar(); }
        else { calSelected = date; renderCalendar(); renderDayList(); }
        if (window.matchMedia('(max-width:900px)').matches) {
          setTimeout(() => { const s = $('#calDayList'); if (s) s.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }, 30);
        }
      };
      // Swipe left/right to switch months on touch screens.
      let ts = null;
      month.addEventListener('touchstart', e => {
        if (e.touches.length === 1) ts = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      }, { passive: true });
      month.addEventListener('touchend', e => {
        if (!ts || !e.changedTouches.length) return;
        const dx = e.changedTouches[0].clientX - ts.x, dy = e.changedTouches[0].clientY - ts.y;
        ts = null;
        if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
          const btn = $(dx < 0 ? '#calNext' : '#calPrev');
          if (btn) btn.click();
        }
      }, { passive: true });
    }
    if ($('#calPrev')) $('#calPrev').onclick = () => { calMonth--; if (calMonth < 0) { calMonth = 11; calYear--; } loadCalendar(); };
    if ($('#calNext')) $('#calNext').onclick = () => { calMonth++; if (calMonth > 11) { calMonth = 0; calYear++; } loadCalendar(); };
    if ($('#calToday')) $('#calToday').onclick = () => {
      const n = new Date(); calYear = n.getFullYear(); calMonth = n.getMonth(); calSelected = localYmd(n); loadCalendar();
    };
    if ($('#addEventBtn')) $('#addEventBtn').onclick = () => eventModal(null);
    let rz = null, wasMobile = window.matchMedia('(max-width:900px)').matches;
    window.addEventListener('resize', () => {
      clearTimeout(rz);
      rz = setTimeout(() => {
        const isMobile = window.matchMedia('(max-width:900px)').matches;
        if (isMobile !== wasMobile && $('#calMonth')) { wasMobile = isMobile; renderCalendar(); }
      }, 150);
    });
  }

  // event editor modal — templates + smart defaults + all-day + grouped + delete
  async function eventModal(ev, preUid, dateOverride) {
    const isEdit = !!ev;
    const title = isEdit ? '编辑日程' : '新建日程';
    const baseDate = dateOverride || calSelected;
    const start = ev ? ev.starts_at : baseDate + ' 09:00';
    const end = ev ? ev.ends_at : baseDate + ' 10:00';
    const uids = isEdit ? (ev.contact_uids || '').split(',').filter(Boolean) : (preUid ? [preUid] : []);
    // Fill names for any uid the calendar cache doesn't know (e.g. "为 TA 建日程"
    // from a detail page — that contact may not appear in any event this month).
    const missing = uids.filter(u => !calNames[u]);
    if (missing.length) {
      try {
        const r = await api('contacts.php?action=names&uids=' + encodeURIComponent(missing.join(',')));
        if (r.ok && r.data && r.data.names) Object.assign(calNames, r.data.names);
      } catch(e) {}
    }
    const nameList = uids.map(u => ({ uid: u, name: calNames[u] || u.slice(0, 8) }));
    let evStartTime = start.slice(11, 16), evEndTime = end.slice(11, 16);
    let evAllDay = isEdit ? !!ev.all_day : false;

    // minutes between two HH:MM on the same day (end before start => wraps to next day)
    const toMin = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
    const toHM = n => { n = ((n % 1440) + 1440) % 1440; return `${String(Math.floor(n/60)).padStart(2,'0')}:${String(n%60).padStart(2,'0')}`; };
    const durText = () => {
      const d = (toMin(evEndTime) - toMin(evStartTime) + 1440) % 1440 || 1440;
      return d >= 60 ? (d % 60 === 0 ? `持续 ${d/60} 小时` : `持续 ${Math.floor(d/60)} 小时 ${d%60} 分`) : `持续 ${d} 分钟`;
    };
    const remindOpts = [[0,'不提醒'],[5,'5分钟'],[15,'15分钟'],[30,'30分钟'],[60,'1小时'],[1440,'1天']];
    const remindHTML = sel => remindOpts.map(([v,l]) => `<option value="${v}" ${sel==v?'selected':''}>${l}</option>`).join('');
    const defaultTpls = [
      { label:'会面 1h',   dur:60,  remind:15 },
      { label:'电话 15min',dur:15,  remind:5 },
      { label:'提醒 5min', dur:0,   remind:5 },
      { label:'全天',      dur:0,   remind:1440, allDay:true },
    ];
    let customTpls = [];
    try { customTpls = JSON.parse(localStorage.getItem('crm_event_tpls') || '[]'); } catch(e) {}
    const allTpls = defaultTpls.concat(customTpls);

    $('#modalBox').className = 'modal';
    $('#modalBox').innerHTML = `
      <h3>${title}</h3>
      <div class="ev-sec"><div class="ev-sec-title">基本</div>
        <div class="ev-tpl" id="evTpls">${allTpls.map((t,i)=>`<button type="button" data-i="${i}">${esc(t.label)}</button>`).join('')}</div>
        <label class="field"><span>标题</span><input id="evTitle" value="${esc(ev?.title || '')}" placeholder="如：周末聚会"></label>
        <label class="ev-check" style="margin-top:10px"><input type="checkbox" id="evAllDay" ${evAllDay?'checked':''}> 全天事件</label>
        <div class="ev-row ${evAllDay?'all-day':''}" id="evTimeRow">
          <div class="field"><span>开始</span><div class="dt-combo"><input type="date" id="evStartDate" value="${start.slice(0,10)}"><button type="button" class="time-btn" id="evStartBtn">🕐 <b id="evStartVal">${evStartTime}</b></button></div></div>
          <div class="field"><span>结束</span><div class="dt-combo"><input type="date" id="evEndDate" value="${end.slice(0,10)}"><button type="button" class="time-btn" id="evEndBtn">🕐 <b id="evEndVal">${evEndTime}</b></button></div></div>
        </div>
        <div class="ev-dur" id="evDur">${durText()}</div>
        <div class="ev-row ev-recur-row" style="margin-top:10px">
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
      </div>
      <div class="ev-sec"><div class="ev-sec-title">参与</div>
        <label class="field"><span>关联联系人</span><input id="evWho" placeholder="输入姓名自动匹配" autocomplete="off"></label>
        <div id="evChips" class="ev-chips"></div>
      </div>
      <div class="ev-sec"><div class="ev-sec-title">补充</div>
        <label class="field"><span>地点</span><input id="evLoc" value="${esc(ev?.location || '')}" placeholder="可选"></label>
        <label class="field"><span>提前提醒</span><select id="evRemind">${remindHTML(ev?.reminder_min ?? 15)}</select></label>
        <label class="field"><span>说明</span><textarea id="evDesc" rows="3" placeholder="可选">${esc(ev?.description || '')}</textarea></label>
      </div>
      <div class="modal-actions ${isEdit?'with-del':''}">
        ${isEdit ? '<button class="btn-sm ev-del" id="evDel">删除日程</button>' : ''}
        <div><button class="btn-sm" id="evCancel">取消</button><button class="btn-gold" id="evSave" style="width:auto">保存</button></div>
      </div>`;
    $('#modalMask').hidden = false;

    const refreshDur = () => { $('#evDur').textContent = evAllDay ? '全天事件' : durText(); };
    const setAllDay = on => {
      evAllDay = on;
      $('#evAllDay').checked = on;
      $('#evTimeRow').classList.toggle('all-day', on);
      refreshDur();
    };
    $('#evAllDay').onchange = e => setAllDay(e.target.checked);
    // recurring controls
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
    $('#evStartBtn').onclick = () => openTimePicker(evStartTime, (hh, mm) => {
      const oldDur = (toMin(evEndTime) - toMin(evStartTime) + 1440) % 1440 || 1440;
      evStartTime = `${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}`;
      evEndTime = toHM(toMin(evStartTime) + oldDur); // end auto-shifts, keeping duration
      $('#evStartVal').textContent = evStartTime; $('#evEndVal').textContent = evEndTime;
      refreshDur();
    });
    $('#evEndBtn').onclick = () => openTimePicker(evEndTime, (hh, mm) => {
      evEndTime = `${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}`;
      $('#evEndVal').textContent = evEndTime; refreshDur();
    });
    // quick templates
    $$('#evTpls button').forEach(b => b.onclick = () => {
      const t = allTpls[+b.dataset.i];
      if (t.allDay) { setAllDay(true); }
      else { setAllDay(false); evEndTime = toHM(toMin(evStartTime) + (t.dur || 60)); $('#evEndVal').textContent = evEndTime; }
      $('#evRemind').value = t.remind ?? 15;
      refreshDur();
      if (t.label && isEdit === false && !$('#evTitle').value.trim()) $('#evTitle').focus();
    });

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
    if (isEdit) $('#evDel').onclick = async () => {
      if (!confirm('确定删除这个日程？')) return;
      const r = await del('events.php', { id: ev.id });
      if (r.ok) { $('#modalMask').hidden = true; $('#modalBox').className = 'modal'; toast('已删除'); loadCalendar(); }
      else toast('删除失败');
    };
    $('#evSave').onclick = async () => {
      const t2 = $('#evTitle').value.trim();
      if (!t2) { toast('请填标题'); return; }
      const payload = {
        title: t2, starts_at: $('#evStartDate').value + ' ' + (evAllDay ? '00:00' : evStartTime) + ':00',
        ends_at: $('#evEndDate').value + ' ' + (evAllDay ? '23:59' : evEndTime) + ':00',
        all_day: evAllDay ? 1 : 0,
        rrule: buildRrule(rf.value.replace('FREQ=', ''), rInt.value, rEnd.value, $('#evRuntil').value, $('#evRcount').value, $('#evStartDate').value),
        location: $('#evLoc').value.trim(), description: $('#evDesc').value.trim(),
        reminder_min: +$('#evRemind').value, contact_uids: picked.map(p => p.uid),
      };
      if (isEdit) { payload.id = ev.id; payload.uid = ev.uid; }
      const r = await post('events.php?action=' + (isEdit ? 'update' : 'create'), payload);
      if (r.ok && r.data.ok) {
        $('#modalMask').hidden = true; $('#modalBox').className = 'modal';
        toast(isEdit ? '日程已更新' : '日程已创建');
        loadCalendar();
        if (typeof loadContactEvents === 'function' && $('#drawerMask') && !$('#drawerMask').hidden) loadContactEvents(currentContact?.uid);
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
