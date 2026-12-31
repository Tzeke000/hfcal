// The operator's own settings, kept between launches (v1.69): frequency, wire,
// power and leg-end height. The grids were already remembered; everything else
// went back to 7.3 MHz / 20 W / copper every time the app was reopened, so a
// plan reopened in the field quietly described a different shot.
//
// The MONTH is deliberately not kept: it follows the calendar.
//
// Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S., USMC.
// Project signature: HFCALC-AG-EZK-USMC-v1

export var PREFS_KEY = 'hfcalc_prefs_v1';

// Only values the inputs themselves would accept; anything else is dropped.
export function cleanPrefs(p, cores, gauges) {
  p = p && typeof p === 'object' ? p : {};
  var out = {};
  var f = parseFloat(p.freq);
  if (typeof p.freq === 'string' && f >= 1 && f <= 30) out.freq = p.freq;
  if (cores && Object.prototype.hasOwnProperty.call(cores, p.wireCore)) out.wireCore = p.wireCore;
  if (gauges && Object.prototype.hasOwnProperty.call(gauges, p.wireGauge)) out.wireGauge = p.wireGauge;
  if (typeof p.customGauge === 'string' && (p.customGauge === '' || isFinite(parseFloat(p.customGauge)))) out.customGauge = p.customGauge.slice(0, 6);
  if (typeof p.legEndStr === 'string' && parseFloat(p.legEndStr) >= 0) out.legEndStr = p.legEndStr.slice(0, 8);
  if (p.legEndUnit === 'in' || p.legEndUnit === 'ft') out.legEndUnit = p.legEndUnit;
  if (typeof p.txWatts === 'number' && p.txWatts > 0 && p.txWatts <= 10000) out.txWatts = p.txWatts;
  return out;
}
export function loadPrefs(cores, gauges) {
  try { return cleanPrefs(JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'), cores, gauges); }
  catch (e) { return {}; }
}
export function savePrefs(p) { try { localStorage.setItem(PREFS_KEY, JSON.stringify(p)); } catch (e) { /* not kept */ } }
export function clearPrefs() { try { localStorage.removeItem(PREFS_KEY); } catch (e) { /* ignore */ } }
