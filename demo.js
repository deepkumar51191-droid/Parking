/* Demo mode: runs the same rules (core.js) with sample data stored on this device only. */
var Demo = (function () {
  var KEY = 'bikeParkingDemoDb_v1';
  var mem = null;
  function h(s) { // small non-cryptographic hash – fine for a demo
    var a = 0x811c9dc5, b = 0x9747b28c, out = '';
    s = String(s);
    for (var r = 0; r < 4; r++) {
      for (var i = 0; i < s.length; i++) {
        a ^= s.charCodeAt(i); a = Math.imul(a, 16777619) >>> 0;
        b ^= s.charCodeAt(i) + r; b = Math.imul(b, 2246822507) >>> 0;
      }
      out += a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
    }
    return out;
  }
  function sample() {
    var names = ['Ravi Patil', 'Sunita Rao', 'Imran Shaikh', 'Priya Nair', 'Amit Joshi', 'Neha Kulkarni', 'Vikram Singh', 'Anjali Desai',
      'Rahul Mehta', 'Kavita Iyer', 'Suresh Pawar', 'Meena Gupta', 'Arjun Reddy', 'Pooja Shah', 'Nitin Jadhav', 'Farah Khan', 'Deepak More', 'Sneha Bhat'];
    var owners = names.map(function (n, i) {
      var wing = 'ABC'[i % 3], flat = wing + '-' + (101 + Math.floor(i / 3) * 100 + (i % 2));
      return { row: i + 2, name: n, flat: flat, mobile: String(9800000001 + i), vehicle: 'MH12' + String.fromCharCode(65 + i) + 'B' + String(1001 + i * 37), pwHash: '' };
    });
    var now = Date.now(), slots = [];
    for (var i = 0; i < 83; i++) slots.push({ n: i + 1, occupied: false, vehicle: '', flat: '', name: '', by: '', since: 0, note: '' });
    function put(n, o, veh, hrs, note) {
      var s = slots[n - 1]; s.occupied = true; s.vehicle = veh || (o ? o.vehicle : ''); s.flat = o ? o.flat : ''; s.name = o ? o.name : '';
      s.by = o ? o.flat + ' (' + o.name + ')' : 'Guard Ramesh (G-0001)'; s.since = now - hrs * 3600000; s.note = note || '';
    }
    [3, 4, 5, 6, 8, 9, 10, 11, 12, 15].forEach(function (n, k) { put(n, owners[k + 1], null, 1 + k); });
    put(20, owners[11], null, 30);                                   // long parked
    put(22, owners[12], null, 2); put(40, owners[12], 'MH12XY4321', 1, 'Unregistered vehicle'); // double park
    put(33, null, 'KA05MN2468', 3, 'Unregistered vehicle');          // unknown bike
    return {
      settings: { societyName: 'Demo Society', totalSlots: 83, adminId: 'ADMIN', adminPassword: 'Admin@123', longParkHours: 24 },
      owners: owners, guards: [{ name: 'Ramesh', id: 'G-0001', password: 'G#0001' }], slots: slots, history: []
    };
  }
  function load() {
    if (mem) return mem;
    try { var raw = localStorage.getItem(KEY); if (raw) mem = JSON.parse(raw); } catch (e) {}
    if (!mem) mem = sample();
    return mem;
  }
  function save() { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch (e) {} }
  function call(req) {
    var db = JSON.parse(JSON.stringify(load()));
    db.readHistory = function (limit) { return db.history.slice(-limit).reverse(); };
    var res = ParkCore.handle(db, req, { now: Date.now(), hash: h, sign: function (s) { return h('demo-secret|' + s); } });
    if (res.ok) {
      db.history = db.history.concat(db.newHistory).slice(-500);
      delete db.dirty; delete db.newHistory; delete db.readHistory;
      mem = db; save();
    }
    return new Promise(function (ok) { setTimeout(function () { ok(JSON.parse(JSON.stringify(res))); }, 150); });
  }
  function reset() { mem = sample(); save(); }
  return { call: call, reset: reset };
})();
