// Saved sites and remembered settings (v1.69).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addSite, removeSite, siteAt, loadSites, persistSites, SITES_KEY, SITES_MAX } from '../../src/lib/sites.js';
import { cleanPrefs } from '../../src/lib/prefs.js';

const CP = '34.9008,-76.8806';

test('sites: add, sort, update by name, remove', function() {
  let r = addSite([], '  MCAS Yuma ', 'N 32:39:00 W 114:36:00');
  assert.equal(r.status, 'saved');
  r = addSite(r.list, 'Cherry Point', CP);
  assert.deepEqual(r.list.map(s => s.name), ['Cherry Point', 'MCAS Yuma']);
  r = addSite(r.list, 'cherry POINT', '35,-77');
  assert.equal(r.status, 'updated');
  assert.equal(r.list.length, 2, 'the same name twice is one site');
  assert.equal(removeSite(r.list, 'MCAS Yuma').length, 1);
});

test('sites: bad names and locations are refused with a reason, and the list is capped', function() {
  assert.equal(addSite([], '   ', CP).status, 'bad-name');
  assert.equal(addSite([], 'X', 'nowhere').status, 'bad-location');
  const full = Array.from({ length: SITES_MAX }, (_, i) => ({ name: 's' + i, loc: CP }));
  assert.equal(addSite(full, 'one more', CP).status, 'full');
  assert.equal(addSite(full, 's3', '1,1').status, 'updated', 'updating is allowed when full');
});

test('sites: the same place is recognised in another format', function() {
  const l = addSite([], 'CP', 'N 34:54:03 W 076:52:50').list;
  assert.equal(siteAt(l, 'N 34:54.05 W 076:52.8333').name, 'CP');
  assert.equal(siteAt(l, '35,-77'), null);
  assert.equal(siteAt(l, ''), null);
});

test('sites: junk in storage is dropped, not crashed on', function() {
  const store = new Map();
  global.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
  try {
    store.set(SITES_KEY, '{bad'); assert.deepEqual(loadSites(), []);
    store.set(SITES_KEY, JSON.stringify([null, 5, { name: 'a' }, { name: 'b', loc: 'zzz' }, { name: 'ok', loc: CP }]));
    assert.deepEqual(loadSites().map(s => s.name), ['ok']);
    assert.equal(persistSites([{ name: 'ok', loc: CP }]), true);
  } finally { delete global.localStorage; }
});

test('settings: only values the inputs would accept come back', function() {
  const C = { copper_bare: 1 }, G = { 14: 1 };
  const good = { freq: '14.2', wireCore: 'copper_bare', wireGauge: '14', customGauge: '', legEndStr: '6', legEndUnit: 'ft', txWatts: 150 };
  assert.deepEqual(cleanPrefs(good, C, G), good);
  assert.deepEqual(cleanPrefs({ freq: '99', wireCore: 'toString', wireGauge: 'x', legEndStr: '-3', legEndUnit: 'm', txWatts: -1 }, C, G), {});
  for (const junk of [null, 7, 'x', []]) assert.deepEqual(cleanPrefs(junk, C, G), {});
});
