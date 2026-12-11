/* Bike Parking PWA – front end */
(function () {
  'use strict';

  var CFG = window.PARKING_CONFIG || {};
  var DEMO = !CFG.API_URL;
  var POLL_MS = Math.max(8, Number(CFG.POLL_SECONDS) || 15) * 1000;
  var norm = ParkCore.norm;

  /* ---------- storage (works even where localStorage is blocked) ---------- */
  var LS = (function () {
    var mem = {};
    function ok() { try { localStorage.setItem('_t', '1'); localStorage.removeItem('_t'); return true; } catch (e) { return false; } }
    var real = ok();
    return {
      get: function (k) { return real ? localStorage.getItem('bp_' + k) : (mem[k] == null ? null : mem[k]); },
      set: function (k, v) { if (real) localStorage.setItem('bp_' + k, v); else mem[k] = v; },
      del: function (k) { if (real) localStorage.removeItem('bp_' + k); else delete mem[k]; }
    };
  })();
  function getJSON(k, d) { try { var v = LS.get(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }

  var S = {
    token: LS.get('token'),
    me: getJSON('me', null),
    state: null,
    tab: 'map',
    owners: null,
    history: null,
    sheetSlot: null,
    sheetMode: null,      // null | {confirm:{...}} | 'flag'
    search: '',
    deepSlot: null,
    prefs: getJSON('prefs', { notify: false }),
    seen: getJSON('seen', {}),
    installEvt: null,
    loading: false
  };

  /* ---------- utils ---------- */
  var $ = function (sel, el) { return (el || document).querySelector(sel); };
  function h(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ago(ms) {
    if (!ms) return '';
    var m = Math.max(0, Math.round(((S.state ? S.state.serverTime : Date.now()) - ms) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var hr = Math.floor(m / 60);
    if (hr < 48) return hr + 'h ' + (m % 60) + 'm ago';
    return Math.floor(hr / 24) + ' days ago';
  }
  function hours(ms) { return Math.floor(((S.state ? S.state.serverTime : Date.now()) - ms) / 3600000); }
  function when(ms) {
    if (!ms) return '';
    var d = new Date(ms);
    return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' }) + ' ' +
      d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
  function last4(v) { var s = norm(v); return s ? s.slice(-4) : ''; }
  function role() { return S.me ? S.me.role : null; }
  function isStaff() { return role() === 'guard' || role() === 'admin'; }
  function myLabel() { return S.me && S.me.role === 'owner' ? S.me.flat + ' (' + S.me.name + ')' : ''; }

  function toast(msg, kind, ms) {
    var el = document.createElement('div');
    el.className = 'toast ' + (kind || '');
    el.textContent = msg;
    $('#toasts').appendChild(el);
    setTimeout(function () { el.remove(); }, ms || 3800);
  }
  function notify(title, body, tag) {
    if (navigator.vibrate) try { navigator.vibrate(200); } catch (e) {}
    if (!S.prefs.notify || !('Notification' in window) || Notification.permission !== 'granted') return;
    var opts = { body: body, tag: tag || title, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' };
    if (navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready.then(function (reg) { reg.showNotification(title, opts); }).catch(function () {});
    } else {
      try { new Notification(title, opts); } catch (e) {}
    }
  }

  /* ---------- API ---------- */
  function api(action, params, opts) {
    var body = Object.assign({ action: action, token: S.token }, params || {});
    var p = DEMO
      ? Demo.call(body)
      : fetch(CFG.API_URL, { method: 'POST', body: JSON.stringify(body), redirect: 'follow' })
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
    return p.then(function (res) {
      if (!res.ok && res.code === 'LOGIN' && action !== 'login') { logout(res.error); throw { handled: true }; }
      if (!res.ok && res.code === 'MUST_SET') { renderSetPassword(); throw { handled: true }; }
      if (res.ok && res.state) applyState(res.state);
      return res;
    }, function (err) {
      if (!(opts && opts.quiet)) toast('No connection. Please check your internet and try again.', 'err');
      throw { handled: true, err: err };
    });
  }

  /* ---------- login / logout ---------- */
  function saveSession(token, me) {
    S.token = token; S.me = me;
    LS.set('token', token); LS.set('me', JSON.stringify(me));
  }
  function logout(msg) {
    S.token = null; S.me = null; S.state = null; S.owners = null; S.history = null;
    LS.del('token'); LS.del('me');
    closeSheet();
    renderLogin(msg);
  }

  function renderLogin(msg) {
    var demo = DEMO ? '' +
      '<div class="card demo-box"><b>Demo mode</b> <span class="muted">– sample data saved only on this device. Tap to fill:</span>' +
      '<table>' +
      demoRow('Owner (first login)', 'A-101', '9800000001') +
      demoRow('Owner with double park', 'A-501', '9800000013') +
      demoRow('Guard', 'G-0001', 'G#0001') +
      demoRow('Admin', 'ADMIN', 'Admin@123') +
      '</table></div>' : '';
    $('#app').innerHTML =
      '<div class="login">' +
      '<div class="logo">🏍️</div><h1>Bike Parking</h1>' +
      '<p class="sub muted">Log in to see and book parking slots</p>' +
      '<form class="card stack" data-form="login" autocomplete="on">' +
      '<label class="f">Wing-Flat / Guard ID / Admin ID<input name="id" autocomplete="username" placeholder="e.g. A-101" required autocapitalize="characters"></label>' +
      '<label class="f">Password<input name="password" type="password" autocomplete="current-password" required></label>' +
      (msg ? '<div class="err-box">' + h(msg) + '</div>' : '') +
      '<div id="loginErr"></div>' +
      '<button class="btn primary big" type="submit">Log in</button>' +
      '<p class="hint">First time? Your password is your <b>registered mobile number</b>. You will then set your own password.</p>' +
      '<p class="hint">Not registered or forgot your password? Please contact the society admin.</p>' +
      '</form>' + demo + '</div>';
  }
  function demoRow(label, id, pw) {
    return '<tr><td>' + h(label) + '</td><td><b>' + h(id) + '</b><br><span class="muted">' + h(pw) + '</span></td>' +
      '<td><button class="btn sm" type="button" data-act="fillDemo" data-id="' + h(id) + '" data-pw="' + h(pw) + '">Use</button></td></tr>';
  }

  function doLogin(form) {
    var id = form.id.value.trim(), pw = form.password.value;
    var btn = form.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Logging in…';
    api('login', { id: id, password: pw }).then(function (res) {
      if (!res.ok) {
        $('#loginErr').innerHTML = '<div class="err-box">' + h(res.error) + '</div>';
        btn.disabled = false; btn.textContent = 'Log in';
        return;
      }
      saveSession(res.token, res.me);
      if (res.mustSet) renderSetPassword(); else startMain();
    }).catch(function () { btn.disabled = false; btn.textContent = 'Log in'; });
  }

  function renderSetPassword() {
    $('#app').innerHTML =
      '<div class="login"><div class="logo">🔑</div><h1>Set your password</h1>' +
      '<p class="sub muted">Welcome' + (S.me ? ', ' + h(S.me.name) : '') + '! Choose your own password for next time.</p>' +
      '<form class="card stack" data-form="setpw">' +
      '<label class="f">New password<input name="np" type="password" minlength="4" autocomplete="new-password" required></label>' +
      '<label class="f">Repeat new password<input name="np2" type="password" minlength="4" autocomplete="new-password" required></label>' +
      '<div id="pwErr"></div>' +
      '<button class="btn primary big" type="submit">Save password</button>' +
      '<p class="hint">At least 4 characters, and not your mobile number. If you forget it, the admin can reset it.</p>' +
      '<button class="btn block" type="button" data-act="logout">Cancel</button>' +
      '</form></div>';
  }
  function doSetPassword(form, withOld) {
    var np = form.np.value, np2 = form.np2.value, errEl = form.querySelector('.pw-err') || $('#pwErr');
    if (np !== np2) { errEl.innerHTML = '<div class="err-box">The two passwords do not match.</div>'; return; }
    var params = { newPassword: np };
    if (withOld) params.oldPassword = form.op.value;
    api('setPassword', params).then(function (res) {
      if (!res.ok) { errEl.innerHTML = '<div class="err-box">' + h(res.error) + '</div>'; return; }
      saveSession(res.token, res.me);
      toast('Password saved ✅', 'ok');
      if (withOld) { form.reset(); errEl.innerHTML = ''; } else startMain();
    }).catch(function () {});
  }

  /* ---------- main layout ---------- */
  function startMain() {
    S.tab = 'map';
    $('#app').innerHTML =
      '<header class="top"><div class="top-row"><div class="soc" id="soc"></div><div class="who" id="who"></div></div>' +
      '<div class="counter" id="counter">…</div></header>' +
      '<div id="strip"></div><main id="view"></main><nav class="nav" id="nav"></nav>';
    renderView();
    refresh(false);
    if (isStaff()) loadOwners();
  }

  function refresh(quiet) {
    if (!S.token || S.loading) return Promise.resolve();
    S.loading = true;
    return api('state', {}, { quiet: quiet }).catch(function () {}).then(function () { S.loading = false; });
  }

  function loadOwners() {
    return api('owners').then(function (res) { if (res.ok) { S.owners = res.owners; if (S.tab === 'admin') renderView(); } }).catch(function () {});
  }

  function applyState(st) {
    var prev = S.state;
    S.state = st;
    if (st.me) { S.me = Object.assign({}, S.me, st.me); LS.set('me', JSON.stringify(S.me)); }
    detectChanges(prev, st);
    renderLive();
    if (S.deepSlot && st.slots[S.deepSlot - 1]) {
      var n = S.deepSlot; S.deepSlot = null;
      try { history.replaceState(null, '', location.pathname); } catch (e) {}
      openSheet(n);
    }
  }

  function detectChanges(prev, st) {
    var me = st.me || {};
    // my bike parked too long (once per parking)
    st.alerts.forEach(function (a) {
      if (a.type === 'LONG' && me.role === 'owner' && me.slots && me.slots.indexOf(a.slot) >= 0 && !S.seen[a.key]) {
        S.seen[a.key] = 1;
        notify('Your bike has been parked for ' + hours(a.since) + ' hours', 'Slot ' + a.slot + ' · ' + (a.veh || ''), 'long');
        toast('⏰ Your bike has been parked in slot ' + a.slot + ' for ' + hours(a.since) + ' hours.', '', 6000);
      }
    });
    LS.set('seen', JSON.stringify(S.seen));
    if (!prev) return;
    // a slot became free
    if (prev.free === 0 && st.free > 0) {
      toast('🟩 A parking slot is free now!', 'ok', 6000);
      if (me.role !== 'owner' || !(me.slots && me.slots.length)) notify('A parking slot is free now', st.free + ' of ' + st.total + ' free', 'free');
    }
    if (prev.free > 0 && st.free === 0) toast('🚫 Parking is now FULL', 'err');
    // new double park / unknown bike – everyone sees it
    var old = {};
    prev.alerts.forEach(function (a) { old[a.key] = 1; });
    st.alerts.forEach(function (a) {
      if (old[a.key]) return;
      if (a.type === 'DOUBLE') {
        var m = '⚠️ DOUBLE PARK: ' + a.flat + ' in slots ' + a.slots.join(', ');
        toast(m, 'err', 7000); notify('Double park', a.flat + ' · slots ' + a.slots.join(', '), a.key);
      } else if (a.type === 'UNKNOWN') {
        var u = '🚫 UNKNOWN BIKE in slot ' + a.slot + (a.veh ? ' (' + a.veh + ')' : '');
        toast(u, 'err', 7000); notify('Unknown bike', 'Slot ' + a.slot + (a.veh ? ' · ' + a.veh : ''), a.key);
      }
    });
  }

  function problems() {
    if (!S.state) return [];
    return S.state.alerts.filter(function (a) { return a.type === 'DOUBLE' || a.type === 'UNKNOWN'; });
  }

  /* live parts that update on every refresh */
  function renderLive() {
    if (!$('#counter')) return;
    var st = S.state;
    $('#soc').innerHTML = '🏍️ ' + h(st.society) + (DEMO ? '<span class="demo-tag">DEMO</span>' : '');
    var me = S.me;
    $('#who').textContent = me.role === 'owner' ? me.flat + ' · ' + me.name : me.role === 'guard' ? 'Guard · ' + me.name : 'Admin';
    var c = $('#counter');
    if (st.free === 0) { c.className = 'counter full'; c.innerHTML = '🚫 PARKING FULL'; }
    else { c.className = 'counter'; c.innerHTML = st.free + ' <span class="of">/ ' + st.total + ' free</span>'; }

    var p = problems(), d = p.filter(function (a) { return a.type === 'DOUBLE'; }).length, u = p.length - d;
    $('#strip').innerHTML = p.length && S.tab !== 'alerts'
      ? '<button class="strip" data-act="tab" data-tab="alerts">' +
        (d ? '⚠️ ' + d + ' double park' + (d > 1 ? 's' : '') : '') + (d && u ? ' · ' : '') +
        (u ? '🚫 ' + u + ' unknown bike' + (u > 1 ? 's' : '') : '') + '<span class="go">View</span></button>'
      : '';
    renderNav();
    if (S.tab === 'map') { renderMyBike(); renderGrid(); }
    if (S.tab === 'alerts') $('#view').innerHTML = alertsHtml();
    if (S.sheetSlot && !sheetBusy()) renderSheet();
  }

  function renderNav() {
    var n = problems().length;
    var items = [['map', '🅿️', 'Map'], ['alerts', '⚠️', 'Alerts'], ['history', '🕘', 'History']];
    if (role() === 'admin') items.push(['admin', '⚙️', 'Admin']);
    items.push(['me', '👤', 'Me']);
    $('#nav').innerHTML = items.map(function (it) {
      return '<button data-act="tab" data-tab="' + it[0] + '" class="' + (S.tab === it[0] ? 'on' : '') + '">' +
        '<span class="ic">' + it[1] + '</span>' + it[2] +
        (it[0] === 'alerts' && n ? '<span class="dot">' + n + '</span>' : '') + '</button>';
    }).join('');
  }

  function renderView() {
    var v = $('#view');
    if (!v) return;
    window.scrollTo(0, 0);
    if (S.tab === 'map') {
      v.innerHTML = '<div id="mybike"></div>' +
        '<input class="search" id="search" type="search" placeholder="🔍 Find vehicle no. or Wing-Flat" value="' + h(S.search) + '">' +
        '<div class="legend">' +
        '<span><i class="sw free"></i>Free</span><span><i class="sw parked"></i>Parked</span>' +
        '<span><i class="sw double"></i><b class="red">Double park</b></span><span><i class="sw unknown"></i><b class="red">Unknown bike</b></span>' +
        '<span>⏰ Over ' + h(S.state ? S.state.longParkHours : 24) + 'h</span>' + (role() === 'owner' ? '<span>▣ Yours</span>' : '') +
        '</div><div class="screen-bar">ENTRANCE</div><div class="grid" id="grid"></div>';
      if (S.state) { renderMyBike(); renderGrid(); }
      else $('#grid').innerHTML = '<p class="muted">Loading slots…</p>';
    } else if (S.tab === 'alerts') v.innerHTML = alertsHtml();
    else if (S.tab === 'history') renderHistory();
    else if (S.tab === 'admin') v.innerHTML = adminHtml();
    else if (S.tab === 'me') v.innerHTML = meHtml();
    else if (S.tab === 'qr') v.innerHTML = qrHtml();
    if (S.state) renderLive();
  }

  /* ---------- map ---------- */
  function renderMyBike() {
    var el = $('#mybike');
    if (!el || role() !== 'owner' || !S.state) { if (el) el.innerHTML = ''; return; }
    var me = S.me, mine = me.slots || [];
    var html;
    if (!mine.length) {
      html = '<div class="card mybike"><div class="grow"><div class="big">' + h(me.vehicle || '–') + '</div>' +
        '<div class="muted">Not parked. ' + (S.state.free ? 'Tap a <b>free</b> slot to park.' : '<b class="red">Parking is full.</b>') + '</div></div></div>';
    } else {
      var v = S.state.slots[mine[0] - 1];
      var dbl = mine.length > 1;
      html = '<div class="card mybike' + (dbl ? ' double' : '') + '"><div class="grow">' +
        '<div class="big">Slot ' + mine.join(' + ') + (v.long ? ' ⏰' : '') + '</div>' +
        '<div class="muted">' + h(v.veh) + ' · parked ' + h(ago(v.since)) + '</div>' +
        (dbl ? '<div class="red">⚠️ DOUBLE PARK – your flat is using ' + mine.length + ' slots</div>' : '') +
        '</div><button class="btn primary" data-act="open" data-slot="' + mine[0] + '">Unpark</button></div>';
    }
    el.innerHTML = html;
  }

  function slotMatches(v, q) {
    if (!q) return false;
    return norm(v.veh).indexOf(q) >= 0 || norm(v.flat).indexOf(q) >= 0 || String(v.n) === q;
  }

  function renderGrid() {
    var g = $('#grid');
    if (!g || !S.state) return;
    var me = S.me, q = norm(S.search);
    g.innerHTML = S.state.slots.map(function (v) {
      var t1, t2 = '';
      if (v.st === 'FREE') t1 = 'FREE';
      else if (v.st === 'PARKED') { t1 = last4(v.veh); t2 = v.flat; }
      else if (v.st === 'DOUBLE') { t1 = 'DOUBLE'; t2 = v.flat; }
      else { t1 = 'UNKNOWN'; t2 = v.veh ? last4(v.veh) : '?'; }
      var cls = 'slot st-' + v.st;
      if (me.role === 'owner' && v.st !== 'FREE' && norm(v.flat) === norm(me.flat)) cls += ' mine';
      if (q) cls += slotMatches(v, q) ? ' hit' : ' dim';
      var label = 'Slot ' + v.n + ': ' + ParkCore.STATUS_LABEL[v.st] + (v.veh ? ' ' + v.veh : '') + (v.flat ? ' ' + v.flat : '');
      return '<button class="' + cls + '" data-act="open" data-slot="' + v.n + '" aria-label="' + h(label) + '">' +
        '<span class="no">' + v.n + '</span>' + (v.long ? '<span class="badge">⏰</span>' : '') +
        '<span class="t1">' + h(t1) + '</span>' + (t2 ? '<span class="t2">' + h(t2) + '</span>' : '') + '</button>';
    }).join('');
  }

  /* ---------- slot sheet ---------- */
  function openSheet(n) {
    S.sheetSlot = Number(n); S.sheetMode = null;
    $('#sheet').hidden = false;
    renderSheet();
    if (isStaff() && !S.owners) loadOwners();
  }
  function closeSheet() {
    S.sheetSlot = null; S.sheetMode = null;
    var s = $('#sheet'); if (s) s.hidden = true;
  }
  function sheetBusy() {
    var el = $('#sheetBody');
    if (!el) return false;
    if (S.sheetMode) return true;
    var inputs = el.querySelectorAll('input');
    for (var i = 0; i < inputs.length; i++) if (inputs[i].value || document.activeElement === inputs[i]) return true;
    return false;
  }

  var PILL = {
    FREE: ['FREE', 'background:var(--free-bg);border-color:var(--free-bd);color:#0b5560'],
    PARKED: ['PARKED', 'background:var(--park-bg);border-color:var(--park-bd);color:#1b2f66'],
    DOUBLE: ['DOUBLE PARK', 'background:var(--park-bg);border-color:var(--red);color:var(--red)'],
    UNKNOWN: ['UNKNOWN BIKE', 'background:var(--unk-bg);border-color:var(--unk-bd);color:var(--red)']
  };

  function renderSheet() {
    var n = S.sheetSlot;
    if (!n || !S.state) return;
    var v = S.state.slots[n - 1];
    if (!v) { closeSheet(); return; }
    var me = S.me, r = me.role, body = '';
    var head = '<div class="sheet-head"><h2>Slot ' + v.n + '</h2><span class="pill" style="' + PILL[v.st][1] + '">' + PILL[v.st][0] + '</span>' +
      '<button class="btn sm x" data-act="closeSheet" aria-label="Close">✕</button></div>';

    if (v.st !== 'FREE') {
      body += '<div class="kv">' +
        '<div class="k">Vehicle</div><div class="v' + (v.st !== 'PARKED' ? ' red' : '') + '">' + h(v.veh || 'Not known') + '</div>' +
        (v.flat ? '<div class="k">Wing-Flat</div><div class="v">' + h(v.flat) + (v.name ? ' · ' + h(v.name) : '') + '</div>' : '') +
        '<div class="k">Since</div><div class="v">' + h(when(v.since)) + ' <span class="muted">(' + h(ago(v.since)) + ')</span>' + (v.long ? ' ⏰' : '') + '</div>' +
        '<div class="k">Updated by</div><div class="v">' + h(v.by) + '</div>' +
        (v.note ? '<div class="k">Note</div><div class="v">' + h(v.note) + '</div>' : '') +
        '</div>';
      if (v.st === 'DOUBLE') body += '<div class="err-box">⚠️ DOUBLE PARK – ' + h(v.flat) + ' is using more than one slot.</div><br>';
      if (v.st === 'UNKNOWN') body += '<div class="err-box">🚫 This bike is not registered' + (v.flat ? ' to ' + h(v.flat) : '') + '.</div><br>';
    } else if (v.by) {
      body += '<p class="muted small">Free since ' + h(when(v.since)) + ' · last update by ' + h(v.by) + '</p>';
    }

    if (S.sheetMode && S.sheetMode.confirm) {
      var c = S.sheetMode.confirm;
      body += '<div class="err-box">' + h(c.message) + '</div><div class="stack" style="margin-top:12px">' +
        (c.canMove ? '<button class="btn primary big" data-act="confirmPark" data-mode="move">Move it to slot ' + n + '</button>' : '') +
        '<button class="btn danger big" data-act="confirmPark" data-mode="force">Record as DOUBLE PARK</button>' +
        '<button class="btn block" data-act="cancelConfirm">Cancel</button></div>';
    } else if (v.st === 'FREE') {
      if (r === 'owner') {
        var mine = me.slots || [];
        if (mine.length) {
          body += '<div class="err-box">You already have ' + h(me.vehicle) + ' parked in slot ' + mine[0] + '. Unpark it first.</div>' +
            '<div class="stack" style="margin-top:12px"><button class="btn block" data-act="open" data-slot="' + mine[0] + '">Go to slot ' + mine[0] + '</button></div>';
        } else {
          body += '<button class="btn primary big" data-act="parkMine">🅿️ Park my bike here<br><small style="font-weight:600;opacity:.9">' + h(me.vehicle) + '</small></button>';
        }
        body += flagHtml();
      } else {
        body += staffParkHtml(n) + flagHtml();
      }
    } else {
      var canUnpark = isStaff() || norm(v.flat) === norm(me.flat) || v.by === myLabel();
      if (canUnpark) {
        var lbl = v.st === 'UNKNOWN' && !isStaff() ? 'Remove my report' : (norm(v.flat) === norm(me.flat) ? '⬜ Unpark my bike' : v.st === 'UNKNOWN' ? '✅ Clear – bike has left' : '⬜ Unpark / free this slot');
        body += '<button class="btn primary big" data-act="unpark">' + lbl + '</button>';
      } else {
        body += '<p class="muted">Only the owner or a guard can free this slot.</p>';
      }
    }
    body += '<div id="sheetMsg" style="margin-top:10px"></div>';
    $('#sheetBody').innerHTML = head + body;
  }

  function flagHtml() {
    if (S.sheetMode === 'flag') {
      return '<form class="stack card" style="margin-top:12px;background:#fff7f7" data-form="flag">' +
        '<b class="red">🚫 Report unknown bike in this slot</b>' +
        '<label class="f">Vehicle number (if visible)<input name="veh" autocapitalize="characters" placeholder="e.g. MH12AB1234"></label>' +
        '<label class="f">Note (optional)<input name="note" maxlength="120" placeholder="e.g. black Activa, no number plate"></label>' +
        '<div class="row"><button class="btn danger grow" type="submit">Report to everyone</button><button class="btn" type="button" data-act="cancelFlag">Cancel</button></div></form>';
    }
    return '<div class="stack" style="margin-top:10px"><button class="btn warn block" data-act="showFlag">🚫 Report unknown bike here</button></div>';
  }

  function staffParkHtml(n) {
    var vehOpts = '', flatOpts = '';
    (S.owners || []).forEach(function (o) {
      if (o.vehicle) vehOpts += '<option value="' + h(o.vehicle) + '">' + h(o.flat + ' · ' + o.name) + '</option>';
      flatOpts += '<option value="' + h(o.flat) + '">' + h(o.name + (o.vehicle ? ' · ' + o.vehicle : '')) + '</option>';
    });
    return '<form class="stack" data-form="staffPark">' +
      '<label class="f">Vehicle number<input name="veh" list="dlVeh" autocapitalize="characters" autocomplete="off" placeholder="e.g. MH12AB1234"></label>' +
      '<label class="f">Wing-Flat <span class="muted">(optional – for a second / unregistered bike of a flat)</span><input name="flat" list="dlFlat" autocapitalize="characters" autocomplete="off" placeholder="e.g. A-101"></label>' +
      '<div class="hint" id="vehHint">Type the number plate. Registered bikes are suggested.</div>' +
      '<datalist id="dlVeh">' + vehOpts + '</datalist><datalist id="dlFlat">' + flatOpts + '</datalist>' +
      '<button class="btn primary big" type="submit">🅿️ Park in slot ' + n + '</button></form>';
  }

  function updateVehHint(form) {
    var el = $('#vehHint');
    if (!el) return;
    var veh = norm(form.veh.value), flat = norm(form.flat.value);
    var owners = S.owners || [];
    var o = veh && owners.filter(function (x) { return norm(x.vehicle) === veh; })[0];
    var fo = flat && owners.filter(function (x) { return norm(x.flat) === flat; })[0];
    if (o) { el.className = 'hint ok'; el.textContent = '✔ Registered: ' + o.flat + ' · ' + o.name; }
    else if (veh && fo) { el.className = 'hint bad'; el.textContent = 'Not registered – will be recorded as a bike of ' + fo.flat + '. If they already have a bike parked, it shows as DOUBLE PARK.'; }
    else if (veh) { el.className = 'hint bad'; el.textContent = '✖ Not registered – will show as UNKNOWN BIKE (red) to everyone.'; }
    else if (fo) { el.className = 'hint ok'; el.textContent = '✔ ' + fo.flat + ' · ' + fo.name + ' – their registered bike ' + (fo.vehicle || '') + ' will be parked.'; }
    else if (flat) { el.className = 'hint bad'; el.textContent = 'This Wing-Flat is not registered.'; }
    else { el.className = 'hint'; el.textContent = 'Type the number plate. Registered bikes are suggested.'; }
  }

  function sheetResult(res) {
    if (res.ok && res.needConfirm) { S.sheetMode = { confirm: res, params: S.pendingParams }; renderSheet(); return; }
    if (res.ok) { toast(res.message || 'Done ✅', 'ok'); closeSheet(); return; }
    S.sheetMode = null;
    renderSheet();
    $('#sheetMsg').innerHTML = '<div class="err-box">' + h(res.error) + '</div>';
    if (res.code === 'DOUBLE') toast(res.error, 'err', 6000);
  }
  function act(action, params, btn) {
    if (btn) { btn.disabled = true; }
    return api(action, params).then(sheetResult).catch(function () { if (btn) btn.disabled = false; });
  }

  /* ---------- alerts ---------- */
  function alertsHtml() {
    if (!S.state) return '<p class="muted">Loading…</p>';
    var al = S.state.alerts, me = S.me;
    var D = al.filter(function (a) { return a.type === 'DOUBLE'; });
    var U = al.filter(function (a) { return a.type === 'UNKNOWN'; });
    var L = al.filter(function (a) { return a.type === 'LONG' && (isStaff() || (me.slots || []).indexOf(a.slot) >= 0); });
    var html = '';
    if (!D.length && !U.length && !L.length) return '<div class="card"><div class="ok-box">✅ No problems right now. No double parks and no unknown bikes.</div></div>';
    if (D.length) {
      html += '<div class="card"><h2 class="red">⚠️ Double parks (' + D.length + ')</h2>' + D.map(function (a) {
        return '<div class="alert-item double"><div class="grow"><div><b>' + h(a.flat) + '</b>' + (a.name ? ' · ' + h(a.name) : '') + '</div>' +
          '<div>Slots ' + a.slots.join(', ') + ' · ' + h(a.vehicles.join(', ')) + '</div></div>' +
          '<button class="btn sm" data-act="openMap" data-slot="' + a.slots[0] + '">Show</button></div>';
      }).join('') + '</div>';
    }
    if (U.length) {
      html += '<div class="card"><h2 class="red">🚫 Unknown bikes (' + U.length + ')</h2>' + U.map(function (a) {
        return '<div class="alert-item unknown"><div class="grow"><div><b>Slot ' + a.slot + '</b> · ' + h(a.veh || 'number not known') + '</div>' +
          '<div>' + h(a.note ? a.note + ' · ' : '') + 'reported by ' + h(a.by) + ' · ' + h(ago(a.since)) + '</div></div>' +
          '<button class="btn sm" data-act="openMap" data-slot="' + a.slot + '">Show</button></div>';
      }).join('') + '</div>';
    }
    if (L.length) {
      html += '<div class="card"><h2>⏰ Parked over ' + h(S.state.longParkHours) + ' hours (' + L.length + ')</h2>' + L.map(function (a) {
        return '<div class="alert-item long"><div class="grow"><div><b>Slot ' + a.slot + '</b> · ' + h(a.veh || '') + (a.flat ? ' · ' + h(a.flat) : '') + '</div>' +
          '<div>Parked ' + h(ago(a.since)) + '</div></div><button class="btn sm" data-act="openMap" data-slot="' + a.slot + '">Show</button></div>';
      }).join('') + '</div>';
    }
    return html;
  }

  /* ---------- history ---------- */
  var ACT = {
    PARK: ['🅿️', 'Parked'], UNPARK: ['⬜', 'Unparked'], FLAG_UNKNOWN: ['🚫', 'Unknown bike reported'],
    CLEAR_UNKNOWN: ['✅', 'Unknown bike cleared'], SET_PASSWORD: ['🔑', 'Password set'],
    RESET_PASSWORD: ['🔑', 'Password reset by admin'], SETTINGS: ['⚙️', 'Settings changed']
  };
  function renderHistory() {
    var v = $('#view');
    v.innerHTML = '<div class="card"><div class="row"><h2 class="grow" style="margin:0">History</h2><button class="btn sm" data-act="reloadHistory">↻ Refresh</button></div>' +
      '<input class="search" id="hsearch" style="margin:12px 0 0" type="search" placeholder="🔍 Filter by slot, vehicle or Wing-Flat">' +
      '<ul class="list" id="hlist" style="margin-top:8px"><li class="muted">Loading…</li></ul></div>';
    api('history', { limit: 300 }).then(function (res) {
      if (res.ok) { S.history = res.items; drawHistory(); }
    }).catch(function () {});
  }
  function drawHistory() {
    var el = $('#hlist');
    if (!el || !S.history) return;
    var q = norm(($('#hsearch') || {}).value);
    var items = S.history.filter(function (it) {
      if (!q) return true;
      return String(it.slot) === q || norm(it.vehicle).indexOf(q) >= 0 || norm(it.flat).indexOf(q) >= 0 || norm(it.by).indexOf(q) >= 0;
    });
    if (!items.length) { el.innerHTML = '<li class="muted">No records.</li>'; return; }
    el.innerHTML = items.slice(0, 300).map(function (it) {
      var a = ACT[it.action] || ['•', it.action];
      return '<li><span class="ic">' + a[0] + '</span><div class="grow"><div><b>' + h(a[1]) + '</b>' +
        (it.slot ? ' · slot ' + h(it.slot) : '') + (it.vehicle ? ' · ' + h(it.vehicle) : '') + (it.flat ? ' · ' + h(it.flat) : '') + '</div>' +
        '<div class="muted small">' + h(when(it.time)) + ' · by ' + h(it.by) + (it.note ? ' · ' + h(it.note) : '') + '</div></div></li>';
    }).join('');
  }

  /* ---------- admin ---------- */
  function adminHtml() {
    var st = S.state;
    if (!st) return '<p class="muted">Loading…</p>';
    var w = st.warnings || [];
    var owners = S.owners;
    var html = '<form class="card stack" data-form="settings"><h2>⚙️ Parking settings</h2>' +
      '<label class="f">Society name<input name="societyName" value="' + h(st.society) + '" maxlength="60"></label>' +
      '<label class="f">Number of parking slots<input name="totalSlots" type="number" min="1" max="500" value="' + st.total + '" required></label>' +
      '<label class="f">Long parking alert after (hours)<input name="longParkHours" type="number" min="1" max="720" value="' + h(st.longParkHours) + '"></label>' +
      '<div id="setMsg"></div><button class="btn primary big" type="submit">Save settings</button>' +
      '<p class="hint">You can also change these in the <b>Settings</b> tab of the Google Sheet.</p></form>';

    html += '<div class="card"><h2>🖨️ QR stickers</h2><p class="hint">Print one sticker per slot. Scanning it opens that slot in the app, so owners can park or unpark in one tap.</p>' +
      '<button class="btn primary block" data-act="tab" data-tab="qr">Open printable QR stickers</button></div>';

    if (w.length) {
      html += '<div class="card"><h2 class="red">Sheet problems (' + w.length + ')</h2><ul class="list">' +
        w.map(function (x) { return '<li><span class="ic">⚠️</span><div class="grow small">' + h(x) + '</div></li>'; }).join('') + '</ul></div>';
    }

    html += '<div class="card"><div class="row"><h2 class="grow" style="margin:0">👥 Owners ' + (owners ? '(' + owners.length + ')' : '') + '</h2>' +
      '<button class="btn sm" data-act="reloadOwners">↻ Refresh</button></div>' +
      '<p class="hint">To add, change or remove owners and guards, edit the <b>Owners</b> and <b>Guards</b> tabs in the Google Sheet. Changes show here right away.</p>' +
      (st.counts ? '<p class="small muted">' + st.counts.owners + ' owners · ' + st.counts.guards + ' guards</p>' : '') +
      '<input class="search" id="osearch" type="search" placeholder="🔍 Search owner, flat or vehicle">' +
      '<div id="olist">' + ownersTable() + '</div></div>';
    return html;
  }
  function ownersTable() {
    if (!S.owners) return '<p class="muted">Loading…</p>';
    var q = norm(($('#osearch') || {}).value);
    var list = S.owners.filter(function (o) {
      return !q || norm(o.flat).indexOf(q) >= 0 || norm(o.name).indexOf(q) >= 0 || norm(o.vehicle).indexOf(q) >= 0 || norm(o.mobile).indexOf(q) >= 0;
    });
    if (!list.length) return '<p class="muted">No owners found.</p>';
    return '<table class="owners"><tr><th>Wing-Flat</th><th>Owner / Vehicle</th><th>Password</th></tr>' + list.map(function (o) {
      return '<tr><td><b>' + h(o.flat) + '</b></td><td>' + h(o.name) + '<br><span class="muted small">' + h(o.vehicle) + ' · ' + h(o.mobile) + '</span></td>' +
        '<td>' + (o.hasPassword
          ? '<button class="btn sm warn" data-act="resetPw" data-flat="' + h(o.flat) + '">Reset</button>'
          : '<span class="muted small">Mobile no.<br>(not set yet)</span>') + '</td></tr>';
    }).join('') + '</table>';
  }

  /* ---------- QR ---------- */
  function appUrl() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  function qrHtml() {
    if (!S.state) return '';
    var base = appUrl();
    var stickers = '';
    for (var i = 1; i <= S.state.total; i++) {
      var qr = qrcode(0, 'M');
      qr.addData(base + '?slot=' + i);
      qr.make();
      stickers += '<div class="sticker"><div class="ss">' + h(S.state.society) + '</div><div class="sn">' + i + '</div>' +
        qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true }) + '<div class="scan">Scan to park / unpark</div></div>';
    }
    return '<div class="qr-tools no-print"><button class="btn" data-act="tab" data-tab="admin">← Back</button>' +
      '<button class="btn primary" data-act="print">🖨️ Print</button><span class="hint">Link: ' + h(base) + '?slot=N</span></div>' +
      (DEMO ? '<div class="info-box no-print" style="margin-bottom:10px">Demo mode: print the stickers again after you publish the app at its final web address.</div>' : '') +
      '<div class="qr-grid">' + stickers + '</div>';
  }

  /* ---------- me ---------- */
  function meHtml() {
    var me = S.me, st = S.state;
    var html = '<div class="card"><h2>👤 ' + h(me.name) + '</h2><div class="kv">' +
      '<div class="k">Role</div><div class="v">' + (me.role === 'owner' ? 'Owner' : me.role === 'guard' ? 'Guard' : 'Admin') + '</div>' +
      (me.role === 'owner' ? '<div class="k">Wing-Flat</div><div class="v">' + h(me.flat) + '</div><div class="k">My bike</div><div class="v">' + h(me.vehicle) + '</div>' +
        '<div class="k">Status</div><div class="v">' + ((me.slots || []).length ? 'Parked in slot ' + me.slots.join(', ') : 'Not parked') + '</div>' : '') +
      (me.role === 'guard' ? '<div class="k">Guard ID</div><div class="v">' + h(me.id) + '</div>' : '') +
      '</div><button class="btn block" data-act="logout">Log out</button></div>';

    var nSupported = 'Notification' in window;
    html += '<div class="card"><h2>🔔 Alerts</h2>' +
      (nSupported
        ? '<label class="row" style="cursor:pointer"><input type="checkbox" id="notifyBox" ' + (S.prefs.notify && Notification.permission === 'granted' ? 'checked' : '') + ' style="width:22px;height:22px">' +
          '<span class="grow">Phone notifications: slot free, double park, unknown bike, bike parked too long</span></label>' +
          '<p class="hint">Works while the app is open or in the background. On iPhone, add the app to your Home Screen first.</p>'
        : '<p class="hint">This browser does not support notifications. You will still see alerts inside the app.</p>') + '</div>';

    if (me.role === 'owner') {
      html += '<form class="card stack" data-form="changepw"><h2>🔑 Change password</h2>' +
        '<label class="f">Current password<input name="op" type="password" autocomplete="current-password" required></label>' +
        '<label class="f">New password<input name="np" type="password" minlength="4" autocomplete="new-password" required></label>' +
        '<label class="f">Repeat new password<input name="np2" type="password" minlength="4" autocomplete="new-password" required></label>' +
        '<div class="pw-err"></div><button class="btn primary block" type="submit">Change password</button>' +
        '<p class="hint">Forgot your password? Ask the admin to reset it, then log in with your mobile number.</p></form>';
    }

    var standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    if (!standalone) {
      var ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
      html += '<div class="card"><h2>📲 Install the app</h2>' +
        (S.installEvt ? '<button class="btn primary block" data-act="install">Install on this phone</button>'
          : ios ? '<p class="hint">In Safari tap <b>Share</b> → <b>Add to Home Screen</b>.</p>'
            : '<p class="hint">In Chrome tap the <b>⋮ menu</b> → <b>Install app</b> (or <b>Add to Home screen</b>).</p>') + '</div>';
    }
    if (DEMO) {
      html += '<div class="card"><h2>🧪 Demo</h2><p class="hint">This is demo mode with sample data stored only on this device.</p>' +
        '<button class="btn warn block" data-act="resetDemo">Reset demo data</button></div>';
    }
    html += '<p class="muted small" style="text-align:center">Bike Parking v' + h(st ? st.version : ParkCore.VERSION) + (DEMO ? ' · demo' : '') + '</p>';
    return html;
  }

  /* ---------- events ---------- */
  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-act]');
    if (!t) return;
    var a = t.getAttribute('data-act');
    var slot = t.getAttribute('data-slot');
    switch (a) {
      case 'fillDemo': {
        var f = $('form[data-form=login]');
        f.id.value = t.getAttribute('data-id'); f.password.value = t.getAttribute('data-pw');
        break;
      }
      case 'logout': logout(); break;
      case 'tab':
        S.tab = t.getAttribute('data-tab'); closeSheet(); renderView();
        if (S.tab === 'admin' && !S.owners) loadOwners();
        break;
      case 'open': openSheet(slot); break;
      case 'openMap': S.tab = 'map'; renderView(); openSheet(slot); break;
      case 'closeSheet': closeSheet(); break;
      case 'parkMine': act('park', { slot: S.sheetSlot }, t); break;
      case 'unpark': act('unpark', { slot: S.sheetSlot }, t); break;
      case 'showFlag': S.sheetMode = 'flag'; renderSheet(); var fi = $('form[data-form=flag] input'); if (fi) fi.focus(); break;
      case 'cancelFlag': case 'cancelConfirm': S.sheetMode = null; renderSheet(); break;
      case 'confirmPark': {
        var p = Object.assign({}, S.sheetMode.params);
        p[t.getAttribute('data-mode')] = true;
        S.pendingParams = p;
        act('park', p, t);
        break;
      }
      case 'reloadHistory': renderHistory(); break;
      case 'reloadOwners': S.owners = null; renderView(); loadOwners(); break;
      case 'resetPw': {
        var flat = t.getAttribute('data-flat');
        if (!confirm('Reset the password of ' + flat + '?\n\nThey will log in again with their mobile number and set a new password.')) return;
        t.disabled = true;
        api('resetPassword', { flat: flat }).then(function (res) {
          if (res.ok) { toast(res.message, 'ok', 6000); loadOwners(); } else { toast(res.error, 'err'); t.disabled = false; }
        }).catch(function () { t.disabled = false; });
        break;
      }
      case 'print': window.print(); break;
      case 'install':
        if (S.installEvt) { S.installEvt.prompt(); S.installEvt = null; }
        break;
      case 'resetDemo':
        if (confirm('Reset all demo data?')) { Demo.reset(); logout('Demo data was reset.'); }
        break;
    }
  });

  document.addEventListener('submit', function (e) {
    var f = e.target, kind = f.getAttribute('data-form');
    if (!kind) return;
    e.preventDefault();
    var btn = f.querySelector('button[type=submit]');
    if (kind === 'login') doLogin(f);
    else if (kind === 'setpw') doSetPassword(f, false);
    else if (kind === 'changepw') doSetPassword(f, true);
    else if (kind === 'staffPark') {
      var params = { slot: S.sheetSlot, vehicle: f.veh.value.trim(), flat: f.flat.value.trim() };
      if (!params.vehicle && !params.flat) { $('#sheetMsg').innerHTML = '<div class="err-box">Enter the vehicle number (or a Wing-Flat).</div>'; return; }
      S.pendingParams = params;
      act('park', params, btn);
    } else if (kind === 'flag') {
      act('flag', { slot: S.sheetSlot, vehicle: f.veh.value.trim(), note: f.note.value.trim() }, btn);
    } else if (kind === 'settings') {
      btn.disabled = true;
      api('setSettings', { societyName: f.societyName.value, totalSlots: f.totalSlots.value, longParkHours: f.longParkHours.value }).then(function (res) {
        btn.disabled = false;
        $('#setMsg').innerHTML = res.ok ? '<div class="ok-box">' + h(res.message) + '</div>' : '<div class="err-box">' + h(res.error) + '</div>';
      }).catch(function () { btn.disabled = false; });
    }
  });

  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'search') { S.search = t.value; renderGrid(); }
    else if (t.id === 'hsearch') drawHistory();
    else if (t.id === 'osearch') { var ol = $('#olist'); if (ol) ol.innerHTML = ownersTable(); }
    else if (t.form && t.form.getAttribute('data-form') === 'staffPark') updateVehHint(t.form);
  });

  document.addEventListener('change', function (e) {
    if (e.target.id !== 'notifyBox') return;
    var box = e.target;
    if (box.checked) {
      Notification.requestPermission().then(function (p) {
        S.prefs.notify = p === 'granted';
        box.checked = S.prefs.notify;
        LS.set('prefs', JSON.stringify(S.prefs));
        toast(S.prefs.notify ? 'Notifications turned on 🔔' : 'Notifications are blocked. Allow them in your browser settings.', S.prefs.notify ? 'ok' : 'err');
      });
    } else {
      S.prefs.notify = false; LS.set('prefs', JSON.stringify(S.prefs));
    }
  });

  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeSheet(); });

  window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); S.installEvt = e; });

  /* ---------- polling ---------- */
  setInterval(function () {
    if (document.visibilityState === 'visible' && $('#counter')) refresh(true);
  }, POLL_MS);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && $('#counter')) refresh(true);
  });

  /* ---------- start ---------- */
  var m = /[?&]slot=(\d+)/.exec(location.search);
  if (m) S.deepSlot = Number(m[1]);

  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js').catch(function () {});
  }

  if (S.token && S.me) {
    if (S.me.mustSet) renderSetPassword(); else startMain();
  } else {
    renderLogin();
  }
})();
