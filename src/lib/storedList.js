// A list kept in local storage and shared safely between open copies (v1.69).
//
// Saved shots, the truth log and the SOI list each loaded once and then wrote
// their whole in-memory list back on every change. With the app open twice —
// a scanned QR opens a second tab — the older copy's next save erased
// everything the newer one had stored. Every change now starts from what is
// in storage at that moment, and a change made elsewhere shows up here.
//
// Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S., USMC.
// Project signature: HFCALC-AG-EZK-USMC-v1

import { useState, useRef, useCallback, useEffect } from 'react';

// load() -> array; persist(list) -> true when the write really happened.
// Returns [list, change, failed]; change(fn) applies fn to the current list.
export function useStoredList(key, load, persist) {
  var [list, setList] = useState(load);
  var [failed, setFailed] = useState(false);
  // When storage refuses writes, this session's list lives only in memory.
  var memRef = useRef(null);
  var fnRef = useRef({ load: load, persist: persist });

  var change = useCallback(function(fn) {
    var next = fn(memRef.current || fnRef.current.load());
    var ok = fnRef.current.persist(next) !== false;
    memRef.current = ok ? null : next;
    setFailed(!ok);
    setList(next);
    return next;
  }, []);

  useEffect(function() {
    function onStorage(e) {
      if (e.key !== null && e.key !== key) return;
      if (!memRef.current) setList(fnRef.current.load());
    }
    window.addEventListener('storage', onStorage);
    return function() { window.removeEventListener('storage', onStorage); };
  }, [key]);

  return [list, change, failed];
}
