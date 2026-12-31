// Saved sites on screen (v1.69): the pick/save row under each location box,
// and the list in TOOLS. Storage and rules: src/lib/sites.js.
//
// Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S., USMC.
// Project signature: HFCALC-AG-EZK-USMC-v1

import { useState } from 'react';
import { T } from './theme.js';
import { addSite, removeSite, siteAt } from '../lib/sites.js';

var SAY = {
  saved: 'Saved.', updated: 'Updated — that name now points here.',
  'bad-name': 'Give it a name first.', 'bad-location': 'Enter a valid location above first.',
  full: 'The list is full. Delete one in TOOLS → Saved Sites.',
};

export function SitePicker({ label, value, sites, changeSites, onPick }) {
  var [naming, setNaming] = useState(false);
  var [name, setName] = useState('');
  var [msg, setMsg] = useState(null);
  var here = siteAt(sites, value);

  function save() {
    var status = null;
    changeSites(function(cur) { var r = addSite(cur, name, value); status = r.status; return r.list; });
    setMsg(SAY[status]);
    if (status === 'saved' || status === 'updated') { setNaming(false); setName(''); }
  }
  var btn = { background: T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '9px 12px', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.05em', cursor: 'pointer' };
  return (
    <div data-site-picker style={{ marginTop: -6 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        <select aria-label={'Pick a saved site for ' + label} value={here ? here.name : ''} disabled={!sites.length}
          onChange={function(e) {
            var s = sites.find(function(x) { return x.name === e.target.value; });
            if (s) { onPick(s.loc); setMsg(null); setNaming(false); }
          }}
          style={{ flex: 1, minWidth: 0, padding: '9px 10px', background: T.bg, color: sites.length ? T.textPrim : T.textMute, border: '1.5px solid ' + T.border, borderRadius: 6, fontSize: '0.8rem' }}>
          <option value="">{sites.length ? 'Pick a saved site…' : 'No saved sites yet'}</option>
          {sites.map(function(s) { return <option key={s.name} value={s.name}>{s.name}</option>; })}
        </select>
        {!here && (
          <button onClick={function() { setNaming(!naming); setMsg(null); }} aria-label={'Save ' + label + ' as a site'} style={btn}>
            {naming ? 'CANCEL' : 'SAVE SITE'}
          </button>
        )}
      </div>
      {naming && !here && (
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <input className="usmc-input" style={{ flex: 1, minWidth: 0 }} value={name} maxLength={40} autoComplete="off"
            aria-label="Name for this site" placeholder="Name it, e.g. Cherry Point"
            onChange={function(e) { setName(e.target.value); }}
            onKeyDown={function(e) { if (e.key === 'Enter') save(); }} />
          <button onClick={save} style={{ ...btn, background: T.accent, color: '#0e1409', border: 'none' }}>SAVE</button>
        </div>
      )}
      {msg && <div role="status" style={{ color: T.accentText, fontSize: '0.72rem', marginTop: 6 }}>{msg}</div>}
    </div>
  );
}

export function SitesCard({ sites, changeSites, failed }) {
  var [open, setOpen] = useState(false);
  return (
    <div className="usmc-card" style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div>
          <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.84rem', letterSpacing: '0.04em' }}>Saved Sites</div>
          <div style={{ color: T.textMute, fontSize: '0.72rem', marginTop: 2 }}>
            {sites.length ? sites.length + ' saved · pick them on PLAN' : 'Name a location once, then pick it on PLAN'}
          </div>
        </div>
        <button onClick={function() { setOpen(!open); }}
          style={{ background: open ? T.accentDim : T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '6px 16px', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.06em', cursor: 'pointer', flexShrink: 0 }}>
          {open ? 'CLOSE' : 'OPEN'}
        </button>
      </div>
      {open && (
        <div style={{ marginTop: 12 }}>
          {failed && <div style={{ color: T.warn, fontSize: '0.74rem', marginBottom: 8 }}>Storage is full or blocked — these sites will be gone when you close the app.</div>}
          {!sites.length && <div style={{ color: T.textBody, fontSize: '0.76rem', lineHeight: 1.55 }}>On PLAN, enter a location and tap SAVE SITE under it.</div>}
          {sites.map(function(s) {
            return (
              <div key={s.name} style={{ display: 'flex', alignItems: 'center', gap: 8, background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '9px 11px', marginBottom: 7 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ color: T.textPrim, fontSize: '0.8rem', fontWeight: 600, overflowWrap: 'anywhere' }}>{s.name}</div>
                  <div style={{ color: T.textMute, fontSize: '0.68rem', fontFamily: 'monospace', overflowWrap: 'anywhere' }}>{s.loc}</div>
                </div>
                <button aria-label={'Delete site ' + s.name}
                  onClick={function() { changeSites(function(cur) { return removeSite(cur, s.name); }); }}
                  style={{ background: 'transparent', border: '1px solid ' + T.border, borderRadius: 6, color: T.textDim, padding: '6px 10px', cursor: 'pointer' }}>✕</button>
              </div>
            );
          })}
          <div style={{ color: T.textDim, fontSize: '0.62rem', lineHeight: 1.45, marginTop: 6 }}>Kept on this device only and never sent. CLEAR SAVED DATA in Saved Shots removes them too.</div>
        </div>
      )}
    </div>
  );
}
