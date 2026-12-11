/* =====================================================================
 * ParkCore – all parking rules in one place.
 * Used by the Google Apps Script backend AND by the app's demo mode,
 * so both always behave exactly the same.
 * ===================================================================== */
var ParkCore = (function () {
  'use strict';

  var VERSION = '1.0.0';
  var TOKEN_DAYS = 60;
  var STATUS_LABEL = { FREE: 'FREE', PARKED: 'PARKED', DOUBLE: 'DOUBLE PARK', UNKNOWN: 'UNKNOWN BIKE' };

  /* ---------- helpers ---------- */
  function PErr(code, message, data) {
    this.isParkError = true; this.code = code; this.message = message; this.data = data;
  }
  function fail(code, message, data) { throw new PErr(code, message, data); }
  function norm(s) { return String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function normMobile(s) { return String(s == null ? '' : s).replace(/\D/g, '').slice(-10); }
  function clean(s) { return String(s == null ? '' : s).trim(); }
  function vehText(s) { return clean(s).toUpperCase().replace(/\s+/g, ' '); }

  function settingsOf(db) {
    var s = db.settings || {};
    var total = parseInt(s.totalSlots, 10);
    if (!(total >= 1)) total = 83;
    if (total > 500) total = 500;
    var hours = parseFloat(s.longParkHours);
    if (!(hours > 0)) hours = 24;
    return {
      societyName: clean(s.societyName) || 'Bike Parking',
      totalSlots: total,
      adminId: clean(s.adminId) || 'ADMIN',
      adminPassword: String(s.adminPassword == null ? '' : s.adminPassword),
      longParkHours: hours
    };
  }

  function buildIndex(db) {
    var idx = { byFlat: {}, byVeh: {}, guards: {}, warnings: [] };
    (db.owners || []).forEach(function (o) {
      var f = norm(o.flat), v = norm(o.vehicle);
      if (!f) return;
      if (idx.byFlat[f]) {
        idx.warnings.push('Owners sheet: Wing-Flat "' + o.flat + '" is listed more than once (rows ' +
          idx.byFlat[f].row + ' and ' + o.row + '). Only row ' + o.row + ' is used.');
      }
      idx.byFlat[f] = o;
      if (v) {
        if (idx.byVeh[v] && norm(idx.byVeh[v].flat) !== f) {
          idx.warnings.push('Owners sheet: vehicle ' + o.vehicle + ' is registered to two flats (' +
            idx.byVeh[v].flat + ' and ' + o.flat + ').');
        }
        idx.byVeh[v] = o;
      } else {
        idx.warnings.push('Owners sheet: ' + o.flat + ' has no vehicle number.');
      }
      if (!normMobile(o.mobile)) idx.warnings.push('Owners sheet: ' + o.flat + ' has no mobile number, so they cannot log in.');
    });
    (db.guards || []).forEach(function (g) {
      var id = norm(g.id);
      if (id) idx.guards[id] = g;
    });
    return idx;
  }

  function ensureSlots(db, total) {
    db.slots = db.slots || [];
    for (var i = 0; i < total; i++) {
      if (!db.slots[i]) db.slots[i] = { n: i + 1, occupied: false, vehicle: '', flat: '', name: '', by: '', since: 0, note: '' };
      db.slots[i].n = i + 1;
    }
  }

  /* ---------- users & passwords ---------- */
  function byLabel(user) {
    if (user.role === 'owner') return user.owner.flat + ' (' + user.owner.name + ')';
    if (user.role === 'guard') return 'Guard ' + user.guard.name + ' (' + user.guard.id + ')';
    return 'Admin';
  }

  function hashPw(pw, env) {
    var salt = env.hash(String(env.now) + ':' + Math.random()).slice(0, 12);
    return salt + ':' + env.hash(salt + ':' + pw);
  }
  function checkPw(pw, stored, env) {
    var parts = String(stored).split(':');
    if (parts.length !== 2) return false;
    return env.hash(parts[0] + ':' + pw) === parts[1];
  }

  function pwVer(user, set, env) {
    if (user.role === 'owner') {
      var o = user.owner;
      return o.pwHash ? env.hash('p' + o.pwHash).slice(0, 10) : env.hash('m' + normMobile(o.mobile)).slice(0, 10);
    }
    if (user.role === 'guard') return env.hash('g' + user.guard.password).slice(0, 10);
    return env.hash('a' + set.adminId + '|' + set.adminPassword).slice(0, 10);
  }

  function findUser(db, idx, set, role, id) {
    if (role === 'admin' && id === norm(set.adminId)) return { role: 'admin', id: id, name: 'Admin' };
    if (role === 'guard' && idx.guards[id]) return { role: 'guard', id: id, name: idx.guards[id].name, guard: idx.guards[id] };
    if (role === 'owner' && idx.byFlat[id]) {
      var o = idx.byFlat[id];
      return { role: 'owner', id: id, name: o.name, owner: o, mustSet: !o.pwHash };
    }
    return null;
  }

  function makeToken(user, set, env) {
    var payload = [user.role, user.id, pwVer(user, set, env), env.now + TOKEN_DAYS * 864e5].join('|');
    return payload + '|' + env.sign(payload).slice(0, 40);
  }

  function auth(db, idx, set, token, env) {
    var parts = String(token || '').split('|');
    if (parts.length !== 5) fail('LOGIN', 'Please log in.');
    var payload = parts.slice(0, 4).join('|');
    if (env.sign(payload).slice(0, 40) !== parts[4]) fail('LOGIN', 'Please log in again.');
    if (Number(parts[3]) < env.now) fail('LOGIN', 'Your session expired. Please log in again.');
    var user = findUser(db, idx, set, parts[0], parts[1]);
    if (!user) fail('LOGIN', 'Your account is no longer in the list. Please contact the admin.');
    if (pwVer(user, set, env) !== parts[2]) fail('LOGIN', 'Your password was changed or reset. Please log in again.');
    return user;
  }

  function meInfo(user) {
    var me = { role: user.role, id: user.id, name: user.name };
    if (user.role === 'owner') {
      me.flat = user.owner.flat; me.vehicle = vehText(user.owner.vehicle); me.mustSet = !!user.mustSet;
    } else if (user.role === 'guard') {
      me.id = user.guard.id;
    }
    return me;
  }

  /* ---------- slot status ---------- */
  function computeSlots(db, idx, set, env) {
    var list = db.slots.slice(0, set.totalSlots);
    var flatCount = {};
    list.forEach(function (s) {
      if (s.occupied && norm(s.flat)) flatCount[norm(s.flat)] = (flatCount[norm(s.flat)] || 0) + 1;
    });
    var longMs = set.longParkHours * 3600000;
    return list.map(function (s) {
      var st = 'FREE';
      if (s.occupied) {
        var f = norm(s.flat), o = f ? idx.byFlat[f] : null;
        if (f && flatCount[f] > 1) st = 'DOUBLE';
        else if (o && norm(o.vehicle) && norm(o.vehicle) === norm(s.vehicle)) st = 'PARKED';
        else st = 'UNKNOWN';
      }
      var v = { n: s.n, st: st, by: s.by || '', since: s.since || 0 };
      if (s.occupied) {
        v.veh = vehText(s.vehicle); v.flat = s.flat || ''; v.name = s.name || ''; v.note = s.note || '';
        v.long = !!(s.since && env.now - s.since >= longMs);
      }
      return v;
    });
  }

  function slotRows(db, idx, set, env) {
    // rows for the "Slots" sheet: Slot | Status | Vehicle | Wing-Flat | Owner | Updated By | Since | Note
    return computeSlots(db, idx, set, env).map(function (v) {
      return [v.n, STATUS_LABEL[v.st], v.veh || '', v.flat || '', v.name || '', v.by || '', v.since ? new Date(v.since) : '', v.note || ''];
    });
  }

  function buildState(db, idx, set, user, env) {
    var slots = computeSlots(db, idx, set, env);
    var free = 0, doubles = {}, alerts = [];
    slots.forEach(function (v) {
      if (v.st === 'FREE') { free++; return; }
      if (v.st === 'DOUBLE') {
        var f = norm(v.flat);
        if (!doubles[f]) {
          doubles[f] = { type: 'DOUBLE', key: 'D:' + f, flat: v.flat, name: v.name, slots: [], vehicles: [] };
          alerts.push(doubles[f]);
        }
        doubles[f].slots.push(v.n);
        if (v.veh) doubles[f].vehicles.push(v.veh);
      } else if (v.st === 'UNKNOWN') {
        alerts.push({ type: 'UNKNOWN', key: 'U:' + v.n + ':' + v.since, slot: v.n, veh: v.veh, flat: v.flat, by: v.by, since: v.since, note: v.note });
      }
      if (v.long) alerts.push({ type: 'LONG', key: 'L:' + v.n + ':' + v.since, slot: v.n, veh: v.veh, flat: v.flat, since: v.since });
    });
    var me = meInfo(user);
    if (user.role === 'owner') {
      me.slots = slots.filter(function (v) { return v.st !== 'FREE' && norm(v.flat) === user.id; })
        .map(function (v) { return v.n; });
    }
    var st = {
      society: set.societyName, total: set.totalSlots, free: free, longParkHours: set.longParkHours,
      slots: slots, alerts: alerts, me: me, serverTime: env.now, version: VERSION
    };
    if (user.role === 'admin') {
      var w = idx.warnings.slice();
      for (var i = set.totalSlots; i < db.slots.length; i++) {
        if (db.slots[i] && db.slots[i].occupied) w.push('Slots sheet: slot ' + (i + 1) + ' is beyond the slot count but still has a bike.');
      }
      st.warnings = w;
      st.counts = { owners: Object.keys(idx.byFlat).length, guards: Object.keys(idx.guards).length };
    }
    return st;
  }

  /* ---------- actions ---------- */
  function requireRole(user, roles) {
    if (roles.indexOf(user.role) < 0) fail('DENIED', 'You are not allowed to do this.');
  }
  function slotOf(db, set, n) {
    n = parseInt(n, 10);
    if (!(n >= 1 && n <= set.totalSlots)) fail('INPUT', 'Invalid slot number.');
    return db.slots[n - 1];
  }
  function flatSlots(db, set, flat) {
    var f = norm(flat), out = [];
    if (!f) return out;
    for (var i = 0; i < set.totalSlots; i++) {
      var s = db.slots[i];
      if (s.occupied && norm(s.flat) === f) out.push(s);
    }
    return out;
  }
  function occupy(db, s, veh, flat, name, by, note, env) {
    s.occupied = true; s.vehicle = vehText(veh); s.flat = clean(flat); s.name = clean(name);
    s.by = by; s.since = env.now; s.note = clean(note).slice(0, 200);
    db.dirty.slots = true;
  }
  function vacate(db, s, by, env) {
    s.occupied = false; s.vehicle = ''; s.flat = ''; s.name = ''; s.note = '';
    s.by = by; s.since = env.now;
    db.dirty.slots = true;
  }
  function hist(db, env, action, slot, veh, flat, by, note) {
    db.newHistory.push({ time: env.now, action: action, slot: slot || '', vehicle: veh || '', flat: flat || '', by: by || '', note: note || '' });
  }

  function doLogin(db, idx, set, req, env) {
    var id = norm(req.id), pw = String(req.password == null ? '' : req.password);
    if (!id || !pw) fail('INPUT', 'Please enter your ID and password.');
    var user;
    if (id === norm(set.adminId)) {
      if (!set.adminPassword || pw !== set.adminPassword) fail('AUTH', 'Wrong password.');
      user = findUser(db, idx, set, 'admin', id);
    } else if (idx.guards[id]) {
      if (pw !== String(idx.guards[id].password)) fail('AUTH', 'Wrong password.');
      user = findUser(db, idx, set, 'guard', id);
    } else if (idx.byFlat[id]) {
      var o = idx.byFlat[id];
      if (!o.pwHash) {
        if (!normMobile(o.mobile) || normMobile(pw) !== normMobile(o.mobile) || pw.replace(/\D/g, '').length < 10) {
          fail('AUTH', 'Wrong password. First time? Use your registered mobile number.');
        }
      } else if (!checkPw(pw, o.pwHash, env)) {
        fail('AUTH', 'Wrong password. Forgot it? Ask the admin to reset your password.');
      }
      user = findUser(db, idx, set, 'owner', id);
    } else {
      fail('NOT_REGISTERED', 'This ID is not registered. Please ask the admin to add you to the list.');
    }
    return { token: makeToken(user, set, env), me: meInfo(user), mustSet: !!user.mustSet };
  }

  var ACTIONS = {
    state: function () { return {}; },

    owners: function (db, idx, set, user) {
      requireRole(user, ['guard', 'admin']);
      var list = Object.keys(idx.byFlat).map(function (k) {
        var o = idx.byFlat[k];
        var r = { flat: o.flat, name: o.name, vehicle: vehText(o.vehicle) };
        if (user.role === 'admin') { r.mobile = o.mobile; r.hasPassword = !!o.pwHash; }
        return r;
      });
      list.sort(function (a, b) { return a.flat.localeCompare(b.flat, undefined, { numeric: true }); });
      return { owners: list, noState: true };
    },

    history: function (db, idx, set, user, req) {
      var limit = Math.min(Math.max(parseInt(req.limit, 10) || 200, 1), 500);
      return { items: db.readHistory ? db.readHistory(limit) : [], noState: true };
    },

    park: function (db, idx, set, user, req, env) {
      var s = slotOf(db, set, req.slot);
      if (s.occupied) fail('TAKEN', 'Slot ' + s.n + ' is already occupied.');
      var by = byLabel(user);

      if (user.role === 'owner') {
        var o = user.owner;
        if (!norm(o.vehicle)) fail('INPUT', 'No vehicle is registered for your flat. Please contact the admin.');
        var mine = flatSlots(db, set, o.flat);
        if (mine.length) {
          fail('DOUBLE', 'You already have ' + (mine[0].vehicle || 'a bike') + ' parked in slot ' + mine[0].n +
            '. Unpark it first.', { slots: mine.map(function (x) { return x.n; }) });
        }
        occupy(db, s, o.vehicle, o.flat, o.name, by, '', env);
        hist(db, env, 'PARK', s.n, vehText(o.vehicle), o.flat, by, '');
        return { message: 'Parked ' + vehText(o.vehicle) + ' in slot ' + s.n + '.' };
      }

      // guard / admin
      var veh = vehText(req.vehicle), flatIn = clean(req.flat);
      if (!norm(veh) && !norm(flatIn)) fail('INPUT', 'Enter the vehicle number (or choose a flat).');
      var owner = norm(veh) ? idx.byVeh[norm(veh)] : null;
      var flat = '', name = '';
      if (owner) {
        if (norm(flatIn) && norm(flatIn) !== norm(owner.flat)) {
          fail('INPUT', veh + ' is registered to ' + owner.flat + ', not ' + flatIn + '.');
        }
        flat = owner.flat; name = owner.name;
      } else if (norm(flatIn)) {
        var fo = idx.byFlat[norm(flatIn)];
        if (!fo) fail('INPUT', 'Wing-Flat ' + flatIn + ' is not registered.');
        flat = fo.flat; name = fo.name;
        if (!norm(veh)) { veh = vehText(fo.vehicle); owner = fo; }
      }
      if (flat) {
        var existing = flatSlots(db, set, flat);
        if (existing.length && !req.force && !req.move) {
          var same = owner && existing.filter(function (x) { return norm(x.vehicle) === norm(veh); });
          var msg = same && same.length
            ? veh + ' (' + flat + ') is already shown in slot ' + same[0].n + '. Move it to slot ' + s.n + ', or record it as a DOUBLE PARK?'
            : flat + ' already has ' + (existing[0].vehicle || 'a bike') + ' in slot ' + existing[0].n + '. Recording this bike will mark a DOUBLE PARK.';
          return { needConfirm: true, message: msg, canMove: !!(same && same.length), noState: true };
        }
        if (req.move && owner) {
          existing.forEach(function (x) {
            if (norm(x.vehicle) === norm(veh)) {
              hist(db, env, 'UNPARK', x.n, x.vehicle, x.flat, by, 'Moved to slot ' + s.n);
              vacate(db, x, by, env);
            }
          });
        }
      }
      var note = owner ? '' : 'Unregistered vehicle';
      occupy(db, s, veh, flat, name, by, note, env);
      hist(db, env, 'PARK', s.n, veh, flat, by, note);
      return { message: 'Recorded ' + (veh || 'bike') + ' in slot ' + s.n + '.' };
    },

    flag: function (db, idx, set, user, req, env) {
      var s = slotOf(db, set, req.slot);
      if (s.occupied) fail('TAKEN', 'Slot ' + s.n + ' is already marked as occupied.');
      var veh = vehText(req.vehicle), note = clean(req.note);
      var owner = norm(veh) ? idx.byVeh[norm(veh)] : null;
      var by = byLabel(user);
      occupy(db, s, veh, owner ? owner.flat : '', owner ? owner.name : '', by, note || 'Unknown bike reported', env);
      hist(db, env, 'FLAG_UNKNOWN', s.n, veh, owner ? owner.flat : '', by, note);
      return {
        message: owner
          ? veh + ' is registered to ' + owner.flat + ', so it is shown as parked by them.'
          : 'Unknown bike reported in slot ' + s.n + '. Everyone can now see it.'
      };
    },

    unpark: function (db, idx, set, user, req, env) {
      var s = slotOf(db, set, req.slot);
      if (!s.occupied) fail('INPUT', 'Slot ' + s.n + ' is already free.');
      var by = byLabel(user);
      if (user.role === 'owner') {
        var own = norm(s.flat) === user.id;
        if (!own && s.by !== by) fail('DENIED', 'You can only unpark your own bike. Please ask the guard.');
      }
      var before = computeSlots(db, idx, set, env)[s.n - 1].st;
      hist(db, env, before === 'UNKNOWN' ? 'CLEAR_UNKNOWN' : 'UNPARK', s.n, s.vehicle, s.flat, by, '');
      var veh = s.vehicle;
      vacate(db, s, by, env);
      return { message: 'Slot ' + s.n + ' is now free' + (veh ? ' (' + veh + ' removed).' : '.') };
    },

    setPassword: function (db, idx, set, user, req, env) {
      requireRole(user, ['owner']);
      var o = user.owner, np = String(req.newPassword || '');
      if (!user.mustSet && !checkPw(String(req.oldPassword || ''), o.pwHash, env)) fail('AUTH', 'Your current password is wrong.');
      if (np.length < 4) fail('INPUT', 'Password must be at least 4 characters.');
      if (normMobile(np) && normMobile(np) === normMobile(o.mobile) && np.replace(/\D/g, '').length >= 10) {
        fail('INPUT', 'Please choose a password that is not your mobile number.');
      }
      o.pwHash = hashPw(np, env);
      db.dirty.owners.push(o);
      hist(db, env, 'SET_PASSWORD', '', '', o.flat, byLabel(user), '');
      user.mustSet = false;
      return { token: makeToken(user, set, env), me: meInfo(user), message: 'Password saved.' };
    },

    resetPassword: function (db, idx, set, user, req, env) {
      requireRole(user, ['admin']);
      var o = idx.byFlat[norm(req.flat)];
      if (!o) fail('INPUT', 'Wing-Flat not found.');
      o.pwHash = '';
      db.dirty.owners.push(o);
      hist(db, env, 'RESET_PASSWORD', '', '', o.flat, 'Admin', '');
      return { message: 'Password reset for ' + o.flat + '. They can now log in with their mobile number and set a new password.', noState: true };
    },

    setSettings: function (db, idx, set, user, req, env) {
      requireRole(user, ['admin']);
      var changes = [];
      if (req.totalSlots != null && req.totalSlots !== '') {
        var n = parseInt(req.totalSlots, 10);
        if (!(n >= 1 && n <= 500)) fail('INPUT', 'Number of slots must be between 1 and 500.');
        if (n < set.totalSlots) {
          var busy = [];
          for (var i = n; i < set.totalSlots; i++) if (db.slots[i] && db.slots[i].occupied) busy.push(i + 1);
          if (busy.length) fail('INPUT', 'Cannot reduce to ' + n + ' slots: these slots still have bikes: ' + busy.join(', ') + '. Unpark them first.');
          db.slots.length = n;
        }
        if (n !== set.totalSlots) { changes.push('Slots ' + set.totalSlots + ' → ' + n); }
        db.settings.totalSlots = n; set.totalSlots = n;
        ensureSlots(db, n);
        db.dirty.slots = true;
      }
      if (req.longParkHours != null && req.longParkHours !== '') {
        var h = parseFloat(req.longParkHours);
        if (!(h > 0 && h <= 720)) fail('INPUT', 'Long parking alert must be between 1 and 720 hours.');
        if (h !== set.longParkHours) changes.push('Long parking alert ' + set.longParkHours + 'h → ' + h + 'h');
        db.settings.longParkHours = h; set.longParkHours = h;
      }
      if (req.societyName != null && clean(req.societyName)) {
        if (clean(req.societyName) !== set.societyName) changes.push('Name → ' + clean(req.societyName));
        db.settings.societyName = clean(req.societyName).slice(0, 60); set.societyName = db.settings.societyName;
      }
      db.dirty.settings = true;
      if (changes.length) hist(db, env, 'SETTINGS', '', '', '', 'Admin', changes.join('; '));
      return { message: changes.length ? 'Saved: ' + changes.join('; ') : 'Nothing changed.' };
    }
  };

  /* ---------- entry point ---------- */
  function handle(db, req, env) {
    db.dirty = { slots: false, owners: [], settings: false };
    db.newHistory = [];
    req = req || {};
    try {
      var set = settingsOf(db);
      ensureSlots(db, set.totalSlots);
      var idx = buildIndex(db);
      if (req.action === 'login') {
        var r = doLogin(db, idx, set, req, env);
        r.ok = true;
        return r;
      }
      var user = auth(db, idx, set, req.token, env);
      if (user.mustSet && req.action !== 'setPassword' && req.action !== 'state') {
        fail('MUST_SET', 'Please set your own password first.');
      }
      var fn = ACTIONS[req.action];
      if (!fn) fail('INPUT', 'Unknown action.');
      var res = fn(db, idx, set, user, req, env) || {};
      if (!res.noState) res.state = buildState(db, idx, set, user, env);
      delete res.noState;
      res.ok = true;
      return res;
    } catch (e) {
      if (e && e.isParkError) {
        db.dirty = { slots: false, owners: [], settings: false };
        db.newHistory = [];
        var out = { ok: false, code: e.code, error: e.message };
        if (e.data) out.data = e.data;
        return out;
      }
      throw e;
    }
  }

  return {
    VERSION: VERSION, handle: handle, slotRows: slotRows, settingsOf: settingsOf,
    buildIndex: buildIndex, ensureSlots: ensureSlots, norm: norm, STATUS_LABEL: STATUS_LABEL
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ParkCore;
