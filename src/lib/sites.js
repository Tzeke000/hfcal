// Saved sites (v1.69): name a location once, pick it for either station.
//
// Asked for because retyping the same grids is where the time and the typos
// go. Stored on this device only, exactly as typed, and never sent anywhere:
// not in the user list, not in a QR unless the operator plans a shot from it.
//
// Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S., USMC.
// Project signature: HFCALC-AG-EZK-USMC-v1

import { parseCoords } from './coords.js';

export var SITES_KEY = 'hfcalc_sites_v1';
export var SITES_MAX = 60;

function cleanName(n) {
  return String(n == null ? '' : n).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

export function loadSites() {
  try {
    var a = JSON.parse(localStorage.getItem(SITES_KEY) || '[]');
    return Array.isArray(a) ? a.filter(function(s) {
      return s && typeof s.name === 'string' && s.name && typeof s.loc === 'string' && !isNaN(parseCoords(s.loc).lat);
    }) : [];
  } catch (e) { return []; }
}
export function persistSites(list) {
  try { localStorage.setItem(SITES_KEY, JSON.stringify(list.slice(0, SITES_MAX))); return true; }
  catch (e) { return false; }
}

// Add a site, or move an existing one of the same name (case ignored). Returns
// { list, status }: 'saved' | 'updated' | 'bad-name' | 'bad-location' | 'full'.
export function addSite(list, name, loc) {
  var n = cleanName(name), l = String(loc || '').trim();
  if (!n) return { list: list, status: 'bad-name' };
  if (!l || isNaN(parseCoords(l).lat)) return { list: list, status: 'bad-location' };
  var i = list.findIndex(function(s) { return s.name.toLowerCase() === n.toLowerCase(); });
  if (i === -1 && list.length >= SITES_MAX) return { list: list, status: 'full' };
  var next = list.filter(function(s, k) { return k !== i; }).concat({ name: n, loc: l });
  next.sort(function(a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
  return { list: next, status: i === -1 ? 'saved' : 'updated' };
}

export function removeSite(list, name) {
  return list.filter(function(s) { return s.name !== name; });
}

// The site whose location this text is — same place, whatever format it was
// typed in (within ~10 m) — or null.
export function siteAt(list, loc) {
  var p = parseCoords(loc || '');
  if (isNaN(p.lat)) return null;
  for (var i = 0; i < list.length; i++) {
    var q = parseCoords(list[i].loc);
    if (Math.abs(q.lat - p.lat) < 1e-4 && Math.abs(q.lon - p.lon) < 1e-4) return list[i];
  }
  return null;
}
