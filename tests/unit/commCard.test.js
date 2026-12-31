// Unit tests for commCard.js — run with `npm test` (node --test).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dtg, fmtLatLon, formatCommCard, shotLabel, commCardFilename, shareUrl } from '../../src/lib/commCard.js';

var SHOT = {
  dtg: '271430Z JUL 26',
  p1: { lat: 34.23, lon: -116.05 },
  p2: { lat: 33.95, lon: -107.69 },
  distKm: 770.4, distMi: 478.7, bearing: 90.4, cardinal: 'E',
  backBearing: 274.9, backCardinal: 'W',
  magBearing: 101, declination: -10.6,
  freqMHz: 11.104, zoneName: 'SINGLE-HOP SKYWAVE (500-2000 km)', takeoffDeg: 40.5,
  wireLabel: 'STAINLESS 14 AWG', vf: 0.89,
  legEndM: 0.0762,
  antenna: {
    name: 'INVERTED-V DIPOLE', legFtIn: '19 ft 8 in', legM: 6.007,
    totalFtIn: '39 ft 5 in', totalM: 12.014,
    apexFt: 16.4, apexM: 5.0, feasible: false,
  },
  freqCheck: { luf: 5.5, muf: 15.7, fot: 13.4, verdictLabel: 'GOOD' },
  appVersion: '1.7.0',
};

test('dtg: standard military date-time group in UTC', function() {
  assert.equal(dtg(new Date(Date.UTC(2026, 6, 27, 14, 30))), '271430Z JUL 26');
  assert.equal(dtg(new Date(Date.UTC(2026, 0, 5, 3, 7))), '050307Z JAN 26');
});

test('fmtLatLon: hemisphere letters, four decimals', function() {
  assert.equal(fmtLatLon(34.23, -116.05), '34.2300N 116.0500W');
  assert.equal(fmtLatLon(-33.9, 151.2), '33.9000S 151.2000E');
});

test('formatCommCard: contains every operationally required field', function() {
  var t = formatCommCard(SHOT);
  ['HF ANTENNA PLAN', '271430Z JUL 26', '34.2300N 116.0500W', '33.9500N 107.6900W',
   '770.4 km', '90.4 deg E', '11.104 MHz', 'SINGLE-HOP', '~41 deg',
   '(you -> target)', 'BACK AZ', '274.9 deg W', '(target -> you)',
   'SET MAG', '101 deg on compass', '(var 10.6 W)',
   'STAINLESS 14 AWG', 'VF 0.890', 'INVERTED-V DIPOLE', '19 ft 9 in',
   '39 ft 5 in', '5.5 - 15.7 MHz', '13.4 MHz', 'HFCALC-AG-EZK-USMC-v1',
  ].forEach(function(frag) {
    assert.ok(t.indexOf(frag) !== -1, 'missing: ' + frag);
  });
});

test('formatCommCard: flags a buildable-max apex', function() {
  var t = formatCommCard(SHOT);
  assert.ok(/APEX\s+16 ft \(5\.0 m\)\s+\[buildable max\]/.test(t), t);
  // A feasible apex carries no flag
  var ok = JSON.parse(JSON.stringify(SHOT));
  ok.antenna.feasible = true;
  assert.ok(formatCommCard(ok).indexOf('[buildable max]') === -1);
});

test('formatCommCard: leg end height reported in inches', function() {
  assert.ok(formatCommCard(SHOT).indexOf('3.0 in above ground') !== -1);
});

test('formatCommCard: omits optional sections cleanly', function() {
  var bare = {
    dtg: '010000Z JAN 26',
    p1: { lat: 0, lon: 0 }, p2: { lat: 1, lon: 1 },
    distKm: 157.2, distMi: 97.7, bearing: 45, freqMHz: 5.3,
    wireLabel: 'COPPER 14 AWG', vf: 0.95, appVersion: '1.7.0',
  };
  var t = formatCommCard(bare);
  assert.ok(!/^ANTENNA\s/m.test(t), 'no antenna row');
  assert.ok(t.indexOf('LUF/MUF') === -1, 'no freq check block');
  assert.ok(t.indexOf('NOTE') === -1);
  assert.ok(t.indexOf('5.3 MHz') !== -1);
  // Never emits "undefined"/"null" text
  assert.ok(!/undefined|null|NaN/.test(t), t);
});

test('formatCommCard: fixed-width label column stays aligned', function() {
  formatCommCard(SHOT).split('\n').forEach(function(line) {
    if (/^[A-Z/ ]{2,9}\s{2,}\S/.test(line)) {
      assert.ok(line.length <= 78, 'line too wide for a comm card: ' + line);
    }
  });
});

test('formatCommCard: magnetic bearing omitted when declination is unknown', function() {
  var noMag = JSON.parse(JSON.stringify(SHOT));
  delete noMag.magBearing; delete noMag.declination;
  var t = formatCommCard(noMag);
  assert.ok(t.indexOf('SET MAG') === -1);
  assert.ok(t.indexOf('BEARING') !== -1, 'true bearing still present');
});

test('formatCommCard: easterly declination is labelled E', function() {
  var east = JSON.parse(JSON.stringify(SHOT));
  east.magBearing = 80; east.declination = 10.9;
  assert.ok(/SET MAG\s+80 deg on compass\s+\(var 10\.9 E\)/.test(formatCommCard(east)));
});

test('formatCommCard: back azimuth omitted when not supplied', function() {
  var noBack = JSON.parse(JSON.stringify(SHOT));
  delete noBack.backBearing; delete noBack.backCardinal;
  var t = formatCommCard(noBack);
  assert.ok(t.indexOf('BACK AZ') === -1);
  assert.ok(t.indexOf('(you -> target)') !== -1, 'primary bearing still labelled');
});

test('shotLabel and filename', function() {
  assert.equal(shotLabel(SHOT), '11.104 MHz · 770 km · INVERTED-V DIPOLE');
  assert.equal(commCardFilename(SHOT), 'HFPLAN_271430ZJUL26_11.104MHz.txt');
});


// ── Robustness against shots written by older app versions ──────────────────
// loadShots() returns anything that parsed as an array out of localStorage, so
// a plan saved months ago by an older build reaches the exporter with fields
// that did not exist then. It used to throw on the first missing one, and the
// operator lost the card with nothing on screen explaining why.

test('a shot from an older app version still exports', function() {
  const old = {
    p1: { lat: 34.9, lon: -76.88 }, p2: { lat: 26.35, lon: 127.77 },
    distKm: 12500, bearing: 310, freq: 7.3,
    // no distMi, no vf, no freqMHz, no freqCheck — none of these existed yet
  };
  const card = formatCommCard(old);
  assert.ok(typeof card === 'string' && card.length > 0);
  assert.match(card, /FROM/);
  assert.match(card, /12500\.0 km/);
  assert.match(card, /--/, 'missing fields should print as unknown, not vanish');
});

test('a completely empty shot does not take the exporter down', function() {
  const card = formatCommCard({});
  assert.ok(typeof card === 'string' && card.length > 0);
});

test('the card carries the settings its frequencies depend on', function() {
  // The LUF moves with transmit power and the MUF with the month. A card
  // quoting either without the setting behind it cannot be checked by whoever
  // receives it.
  const card = formatCommCard({
    p1: { lat: 34.9, lon: -76.88 }, p2: { lat: 26.35, lon: 127.77 },
    distKm: 12500, distMi: 7767, bearing: 310, freqMHz: 7.3, vf: 0.95,
    freqCheck: { luf: 6.2, muf: 18.4, fot: 14.2, txWatts: 20, month: 8 },
  });
  assert.match(card, /POWER\s+20 W/, 'the power that set the LUF must be on the card');
  assert.match(card, /MONTH\s+AUG/, 'the month that set the MUF must be on the card');
});


// ── Legacy-shot robustness in the LIST, not just the exporter (v1.36) ────────
// shotLabel is rendered per row in the Saved Shots card, so a throw here takes
// the whole list down. A shot saved by an older app version can be missing
// distKm or freqMHz.

test('shotLabel survives a shot missing distKm and freqMHz', function() {
  assert.doesNotThrow(function() { shotLabel({ antenna: { name: 'INVERTED-V' } }); });
  const label = shotLabel({ antenna: { name: 'INVERTED-V' } });
  assert.ok(typeof label === 'string' && label.length > 0);
  assert.match(label, /INVERTED-V/);
});

test('shotLabel shows real values when present', function() {
  assert.match(shotLabel({ freqMHz: 7.3, distKm: 1200, antenna: { name: 'DIPOLE' } }),
    /7\.3 MHz · 1200 km · DIPOLE/);
});

test('commCardFilename survives a shot with no frequency', function() {
  assert.doesNotThrow(function() { commCardFilename({}); });
  assert.match(commCardFilename({ dtg: '091200Z AUG 26', freqMHz: 7.3 }), /7\.3MHz\.txt$/);
});

// ── shareUrl: the QR handoff must carry the WHOLE plan (Iris round 2, C1) ────
// The LUF moves with transmit power and the MUF with the month. A handoff URL
// that drops them lets the receiver auto-calc at their own defaults and read
// the opposite verdict for "the same plan" — sender at 5 W sees PATH CLOSED,
// receiver at default 20 W sees GOOD.

test('shareUrl carries from/to/freq AND watts/month/wire', function() {
  const shot = {
    p1: { lat: 35.9, lon: 14.5 }, p2: { lat: 31.2, lon: 29.9 },
    freqMHz: 7.3, wireCore: 'copper_bare', wireGauge: '14', legEndM: 0.0762,
    freqCheck: { luf: 5.1, muf: 12.2, fot: 10.4, txWatts: 5, month: 12,
                 utcHour: 14, verdictLabel: 'GOOD' },
  };
  const url = new URL(shareUrl(shot));
  assert.equal(url.searchParams.get('from'), '35.90000,14.50000');
  assert.equal(url.searchParams.get('to'), '31.20000,29.90000');
  assert.equal(url.searchParams.get('freq'), '7.3');
  assert.equal(url.searchParams.get('core'), 'copper_bare');
  assert.equal(url.searchParams.get('gauge'), '14');
  assert.equal(url.searchParams.get('watts'), '5', 'power sets the LUF — must survive the handoff');
  assert.equal(url.searchParams.get('month'), '12', 'month sets the MUF — must survive the handoff');
  assert.equal(url.searchParams.get('auto'), '1');
});

test('shareUrl falls back to top-level txWatts/month and omits them when absent', function() {
  const top = new URL(shareUrl({ p1: { lat: 1, lon: 2 }, txWatts: 150, month: 3 }));
  assert.equal(top.searchParams.get('watts'), '150');
  assert.equal(top.searchParams.get('month'), '3');
  const bare = new URL(shareUrl({ p1: { lat: 1, lon: 2 } }));
  assert.equal(bare.searchParams.get('watts'), null);
  assert.equal(bare.searchParams.get('month'), null);
});

test('shareUrl rejects nonsense power and month rather than encoding them', function() {
  const u = new URL(shareUrl({ freqCheck: { txWatts: -5, month: 13 } }));
  assert.equal(u.searchParams.get('watts'), null);
  assert.equal(u.searchParams.get('month'), null);
});

// ── v1.69: the lengths belong to the antenna on the card ─────────────────────
test('formatCommCard: each antenna gets its own cut list', function() {
  const card = (key, extra) => formatCommCard({ ...SHOT, freqMHz: 14.2, vf: 0.95, ...extra,
    antenna: { name: key, key, legFtIn: '16 ft 5 in', legM: 5.01, totalFtIn: '32 ft 11 in', totalM: 10.03 } });
  const lw = card('longwire');
  // What went out before: a dipole's 32 ft 11 in for a wire meant to be 66-132 ft.
  assert.ok(!/EACH LEG|32 ft 11 in|LEG ENDS/.test(lw), lw);
  assert.match(lw, /WIRE CUT 65 ft 10 in {2}\(20\.06 m\)/);
  assert.match(lw, /to 131 ft 7 in/);
  assert.match(card('vertical'), /ELEMENT {2}16 ft 5 in[^\n]*\nRADIALS {2}4 x 16 ft 5 in/);
  assert.match(card('sloper'), /WIRE CUT 32 ft 11 in/);
  assert.match(card('delta_loop'), /LOOP[^\n]*66 ft/);
  assert.match(card('invertedv'), /EACH LEG 16 ft 5 in[\s\S]*TOTAL {4}32 ft 11 in[\s\S]*LEG ENDS/);
  assert.ok(!/LEG ENDS/.test(card('nvis_dipole')), 'an NVIS wire hangs well up; 3 in is another antenna\u2019s number');
});
