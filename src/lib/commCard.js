// ── COMM CARD EXPORT ──────────────────────────────────────────────────────────
// Turns a saved shot into a fixed-width text block an operator can copy onto a
// real comm card, paste into a message, or hand to the next shift. Pure
// functions only, so the format is unit-tested and cannot drift silently.
//
// This module is part of the original work of Cpl Angeles-Gonzalez,
// Ezekiel S., USMC. Project signature: HFCALC-AG-EZK-USMC-v1
// ─────────────────────────────────────────────────────────────────────────────

import { toLengths } from '../physics/antennaMath.js';

var MONTHS = ['JAN','FEB','MAR','APR','MAY','JUN','JUL','AUG','SEP','OCT','NOV','DEC'];

// DDHHMMZ MON YY — the standard military date-time group.
export function dtg(date) {
  var months = MONTHS;
  function pad(n) { return String(n).padStart(2, '0'); }
  return pad(date.getUTCDate()) + pad(date.getUTCHours()) + pad(date.getUTCMinutes()) + 'Z '
    + months[date.getUTCMonth()] + ' ' + String(date.getUTCFullYear()).slice(-2);
}

// Decimal degrees → fixed-width DD.dddd H  (H = N/S/E/W)
export function fmtLatLon(lat, lon) {
  function one(v, pos, neg) {
    return Math.abs(v).toFixed(4) + (v >= 0 ? pos : neg);
  }
  return one(lat, 'N', 'S') + ' ' + one(lon, 'E', 'W');
}

// What to cut, by antenna (v1.69). The card used to print a dipole's two legs
// for everything, so a LONG WIRE at 14.2 MHz went out as "TOTAL 32 ft 11 in"
// when the app's own build steps said 66-132 ft. Worked out here from the
// frequency and velocity factor, so a shot saved by an older version prints
// the right lengths too.
export function cutList(key, freqMHz, vf) {
  if (!(freqMHz > 0) || !(vf > 0)) return [];
  var wl = 299.792458 / freqMHz * vf;
  // The same rounding as the length tables on screen, so the two agree.
  var len = function(m) { return toLengths(m).ftIn + '  (' + m.toFixed(2) + ' m)'; };
  switch (key) {
    case 'longwire': return [['WIRE CUT', len(wl)], ['', 'to ' + len(2 * wl)]];
    case 'vertical': return [['ELEMENT', len(wl / 4)], ['RADIALS', '4 x ' + len(wl / 4)]];
    case 'sloper': case 'efhw': return [['WIRE CUT', len(wl / 2)]];
    case 'delta_loop': return [['LOOP', len(wl * 1.005)], ['SIDE', '3 x ' + len(wl * 1.005 / 3)]];
    default: return [['EACH LEG', len(wl / 4)], ['TOTAL', len(wl / 2)]];
  }
}

// A saved shot → the comm-card text block.
export function formatCommCard(shot) {
  var L = [];
  function row(label, value) {
    if (value === null || value === undefined || value === '') return;
    L.push((label.padEnd(9) + value).replace(/\s+$/, ''));
  }

  L.push('HF ANTENNA PLAN  ' + (shot.dtg || ''));
  L.push('='.repeat(46));
  // Saved shots outlive the app version that wrote them: loadShots() will
  // return anything that parsed as an array, so a plan saved before a field
  // existed used to make EXPORT throw and the operator lost the card with
  // nothing on screen to say why. Every field is now optional to PRINT; a
  // missing one prints as unknown rather than taking the card down with it.
  function num(v, digits, suffix) {
    return (typeof v === 'number' && isFinite(v))
      ? v.toFixed(digits) + (suffix || '') : '--';
  }
  row('FROM', shot.p1 ? fmtLatLon(shot.p1.lat, shot.p1.lon) : '--');
  row('TO', shot.p2 ? fmtLatLon(shot.p2.lat, shot.p2.lon) : '--');
  row('DIST', num(shot.distKm, 1, ' km') + ' / ' + num(shot.distMi, 1, ' mi'));
  row('BEARING', num(shot.bearing, 1, ' deg') + ' ' + (shot.cardinal || '') + '  (you -> target)');
  if (typeof shot.magBearing === 'number') {
    // The number to set on a lensatic compass — true bearing corrected for
    // local magnetic declination.
    row('SET MAG', shot.magBearing.toFixed(0) + ' deg on compass'
      + (typeof shot.declination === 'number'
        ? '  (var ' + Math.abs(shot.declination).toFixed(1) + ' ' + (shot.declination >= 0 ? 'E' : 'W') + ')'
        : ''));
  }
  if (typeof shot.backBearing === 'number') {
    row('BACK AZ', shot.backBearing.toFixed(1) + ' deg ' + (shot.backCardinal || '') + '  (target -> you)');
  }
  row('FREQ', (shot.freqMHz != null ? shot.freqMHz : '--') + ' MHz');
  row('MODE', shot.zoneName || '');
  if (typeof shot.takeoffDeg === 'number') row('TAKEOFF', '~' + shot.takeoffDeg.toFixed(0) + ' deg');
  L.push('-'.repeat(46));
  row('WIRE', (shot.wireLabel || '') + '  VF ' + num(shot.vf, 3));
  if (shot.antenna) {
    var a = shot.antenna;
    row('ANTENNA', a.name);
    var cuts = cutList(a.key, shot.freqMHz, shot.vf);
    if (cuts.length) cuts.forEach(function(c) { row(c[0], c[1]); });
    else {
      if (a.legFtIn) row('EACH LEG', a.legFtIn + (typeof a.legM === 'number' ? '  (' + a.legM.toFixed(2) + ' m)' : ''));
      if (a.totalFtIn) row('TOTAL', a.totalFtIn + (typeof a.totalM === 'number' ? '  (' + a.totalM.toFixed(2) + ' m)' : ''));
    }
    if (a.hang) row('HANG AT', a.hang);
    if (typeof a.apexFt === 'number') {
      row('APEX', a.apexFt.toFixed(0) + ' ft (' + a.apexM.toFixed(1) + ' m)'
        + (a.feasible === false ? '  [buildable max]' : ''));
    }
    // Only an inverted-V has leg ends near the ground.
    if (typeof shot.legEndM === 'number' && (!a.key || a.key === 'invertedv')) {
      row('LEG ENDS', (shot.legEndM / 0.0254).toFixed(1) + ' in above ground');
    }
  }
  if (shot.freqCheck) {
    L.push('-'.repeat(46));
    row('LUF/MUF', num(shot.freqCheck.luf, 1) + ' - ' + num(shot.freqCheck.muf, 1, ' MHz'));
    row('FOT', num(shot.freqCheck.fot, 1, ' MHz'));
    // The LUF moves with transmit power and the MUF moves with the month.
    // Quoting either without the setting that produced it hands the next
    // operator a number they cannot reproduce or check.
    if (typeof shot.freqCheck.txWatts === 'number') {
      row('POWER', shot.freqCheck.txWatts + ' W  (sets the LUF)');
    }
    if (typeof shot.freqCheck.month === 'number'
        && shot.freqCheck.month >= 1 && shot.freqCheck.month <= 12) {
      row('MONTH', MONTHS[shot.freqCheck.month - 1] + '  (sets the MUF)');
    }
    if (shot.freqCheck.verdictLabel) {
      // Name the hour the verdict is for — MUF/LUF move through the day, so a
      // card that just says GOOD is misread as good at all hours (Iris #12).
      var _h = shot.freqCheck.utcHour;
      var _hz = (typeof _h === 'number' && isFinite(_h))
        ? ' @ ' + String(Math.floor(((_h % 24) + 24) % 24)).padStart(2, '0') + 'Z' : '';
      row('CHECK', shot.freqCheck.verdictLabel + _hz);
    }
  }
  if (shot.note) {
    L.push('-'.repeat(46));
    row('NOTE', shot.note);
  }
  L.push('='.repeat(46));
  L.push('HFCALC v' + (shot.appVersion || '') + ' - HFCALC-AG-EZK-USMC-v1');
  return L.join('\n');
}

// Short one-line label for the saved-shots list.
export function shotLabel(shot) {
  if (!shot || typeof shot !== 'object') return 'unnamed shot';
  // Rendered per row in the Saved Shots list. A shot saved by an older app
  // version can be missing distKm or freqMHz, and a throw here takes the whole
  // list down, not just this row — same failure mode formatCommCard was
  // hardened against.
  var f = (shot.freqMHz != null) ? shot.freqMHz : '?';
  var d = (typeof shot.distKm === 'number' && isFinite(shot.distKm)) ? shot.distKm.toFixed(0) : '?';
  return f + ' MHz · ' + d + ' km · ' + (shot.antenna ? shot.antenna.name : 'no antenna');
}

// Filename-safe export name.
export function commCardFilename(shot) {
  var d = (shot.dtg || '').replace(/[^0-9A-Z]/gi, '');
  var f = (shot.freqMHz != null) ? shot.freqMHz : 'X';
  return 'HFPLAN_' + (d || 'SHOT') + '_' + f + 'MHz.txt';
}


// The app's own share URL for a shot — the ?from/?to/?freq params the URL
// channel already reads (src/ui/HFCalc.jsx). Encoding THIS in a QR means
// scanning it opens the calculator pre-filled on the other operator's phone,
// no typing grids under a poncho. base is the deployed origin+path.
export function shareUrl(shot, base) {
  shot = shot || {};
  var b = base || 'https://tzeke000.github.io/hfcal/';
  var p = [];
  function add(k, v) { if (v !== undefined && v !== null && v !== '') p.push(k + '=' + encodeURIComponent(v)); }
  if (shot.p1) add('from', shot.p1.lat.toFixed(5) + ',' + shot.p1.lon.toFixed(5));
  if (shot.p2) add('to', shot.p2.lat.toFixed(5) + ',' + shot.p2.lon.toFixed(5));
  if (shot.freqMHz != null) add('freq', shot.freqMHz);
  if (shot.wireCore) add('core', shot.wireCore);
  if (shot.wireGauge) add('gauge', shot.wireGauge);
  if (typeof shot.legEndM === 'number') add('legend', (shot.legEndM / 0.0254).toFixed(1));
  // The LUF moves with transmit power and the MUF moves with the month — the
  // same rule the comm card states. A handoff that drops them lets the
  // receiver auto-calc at defaults and read the OPPOSITE verdict for "the
  // same plan" (sender at 5 W: PATH CLOSED; receiver at 20 W: GOOD).
  var fc = shot.freqCheck || {};
  var w = (typeof fc.txWatts === 'number') ? fc.txWatts
        : (typeof shot.txWatts === 'number') ? shot.txWatts : null;
  if (w != null && isFinite(w) && w > 0) add('watts', w);
  var mo = (typeof fc.month === 'number') ? fc.month
         : (typeof shot.month === 'number') ? shot.month : null;
  if (mo != null && mo >= 1 && mo <= 12) add('month', Math.round(mo));
  add('auto', '1');
  return b + (p.length ? '?' + p.join('&') : '');
}
