// ── PROPAGATION PHYSICS ───────────────────────────────────────────────────────
// Pure geodesy + ionospheric hop model for the HF Field Antenna Calculator.
// No React, no DOM — everything here is unit-testable with `npm test`.
//
// Theory references:
//  - Curved-earth skip geometry: α = atan[(cos θ − R/(R+h)) / sin θ], θ = d/2R
//    (Davies, "Ionospheric Radio"). The flat-earth form α = atan(2h/d) is
//    within a few percent only for short, steep paths and is NOT used here —
//    see docs/VALIDATION.md, where replacing it cut takeoff-angle error from
//    7.0° to 1.2° against VOACAP.
//  - Layer heights: E ≈ 90–130 km, F1 ≈ 200 km, F2 ≈ 250–400 km true; the F2
//    entry below carries a calibrated VIRTUAL height of 360 km instead.
//  - Max single-hop range is the 0° launch limit, derived rather than quoted:
//    d_max = 2·R·acos(R/(R+h)). See maxHopKm().
//
// This module is part of the original work of Cpl Angeles-Gonzalez, Ezekiel S.,
// United States Marine Corps. Project signature: HFCALC-AG-EZK-USMC-v1
// ─────────────────────────────────────────────────────────────────────────────

export const EARTH_RADIUS_KM = 6371;
// Effective F2 virtual reflection height. THE single copy — antennaMath.js
// and freqAdvisor.js import it rather than declaring their own.
export const F2_HEIGHT_KM = 360;

// Initial great-circle bearing FROM point 1 TO point 2, degrees true (0-360).
// Direction convention for the whole app: point 1 is always YOUR station,
// point 2 is always the TARGET. Pinned by tests in propagation.test.js.
export function initialBearing(lat1, lon1, lat2, lon2) {
  var y = Math.sin((lon2 - lon1) * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180);
  var x = Math.cos(lat1 * Math.PI / 180) * Math.sin(lat2 * Math.PI / 180) -
    Math.sin(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.cos((lon2 - lon1) * Math.PI / 180);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

// Great-circle distance (haversine) + bearings on a spherical Earth.
//   bearing     — from YOUR station toward the TARGET (aim your antenna here)
//   backBearing — from the TARGET back toward YOU (what the distant station
//                 aims at). On a great circle this is NOT simply bearing+180
//                 except on meridians and the equator, so it is computed
//                 properly rather than assumed.
export function geodesics(lat1, lon1, lat2, lon2) {
  var R = EARTH_RADIUS_KM;
  var dLat = (lat2 - lat1) * Math.PI / 180;
  var dLon = (lon2 - lon1) * Math.PI / 180;
  var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  var c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  var distKm = R * c;
  var distMi = distKm * 0.621371;
  return {
    distKm: distKm,
    distMi: distMi,
    bearing: initialBearing(lat1, lon1, lat2, lon2),
    backBearing: initialBearing(lat2, lon2, lat1, lon1),
  };
}

// Great-circle midpoint — the ionospheric reflection point for a single hop,
// and therefore the place whose local solar time and magnetic latitude drive
// the propagation model. Computed on the sphere rather than by averaging the
// two coordinates: a plain average puts a path that crosses the antimeridian
// (e.g. Guam to Hawaii) on the opposite side of the planet, which silently
// shifts local solar time by twelve hours.
export function pathMidpoint(lat1, lon1, lat2, lon2) {
  var D = Math.PI / 180;
  var dLon = (lon2 - lon1) * D;
  var la1 = lat1 * D, la2 = lat2 * D;
  var bx = Math.cos(la2) * Math.cos(dLon);
  var by = Math.cos(la2) * Math.sin(dLon);
  var lat = Math.atan2(Math.sin(la1) + Math.sin(la2),
                       Math.sqrt((Math.cos(la1) + bx) * (Math.cos(la1) + bx) + by * by));
  var lon = lon1 * D + Math.atan2(by, Math.cos(la1) + bx);
  return { lat: lat / D, lon: ((lon / D + 540) % 360) - 180 };
}

// Point at `frac` along the great circle (0 = station 1, 1 = station 2).
// Spherical interpolation, so it follows the path the signal actually takes
// rather than a straight line on a flat map.
export function interpolatePath(lat1, lon1, lat2, lon2, frac) {
  var D = Math.PI / 180;
  var p1 = lat1 * D, l1 = lon1 * D, p2 = lat2 * D, l2 = lon2 * D;
  var d = 2 * Math.asin(Math.sqrt(
    Math.pow(Math.sin((p2 - p1) / 2), 2) +
    Math.cos(p1) * Math.cos(p2) * Math.pow(Math.sin((l2 - l1) / 2), 2)));
  if (d === 0) return { lat: lat1, lon: lon1 };
  var a = Math.sin((1 - frac) * d) / Math.sin(d);
  var b = Math.sin(frac * d) / Math.sin(d);
  var x = a * Math.cos(p1) * Math.cos(l1) + b * Math.cos(p2) * Math.cos(l2);
  var y = a * Math.cos(p1) * Math.sin(l1) + b * Math.cos(p2) * Math.sin(l2);
  var z = a * Math.sin(p1) + b * Math.sin(p2);
  return {
    lat: Math.atan2(z, Math.sqrt(x * x + y * y)) / D,
    lon: ((Math.atan2(y, x) / D + 540) % 360) - 180,
  };
}

// Where the signal actually touches the ionosphere. An n-hop path reflects at
// the middle of each hop, i.e. at fractions (2k-1)/(2n) along the great
// circle — for two hops that is 1/4 and 3/4, which is neither the midpoint nor
// either station. Each bounce is somewhere different, at a different local
// solar time and magnetic latitude, and on a long path in a different
// hemisphere and therefore a different season. The signal has to survive all
// of them.
export function reflectionPoints(lat1, lon1, lat2, lon2, hops) {
  var n = Math.max(1, Math.round(hops || 1));
  var out = [];
  for (var k = 1; k <= n; k++) {
    out.push(interpolatePath(lat1, lon1, lat2, lon2, (2 * k - 1) / (2 * n)));
  }
  return out;
}

// How far ground wave can be relied on, km (v1.69). It used to be 80 km on
// every path, which FM 24-18 gives as the IDEAL ceiling ("sometimes as little
// as 3 km" in the field). The same manual puts low-power manpack sets at 30 km;
// NEC2 models of a manpack whip pair at 20 W gave 20-25 km on average ground,
// about 10 on dry, and 50+ dB less loss over sea water (docs/VALIDATION.md
// Part 61). So: 30 km on average land, scaled by the ground's conductivity and
// held to 10-50, and 200 km on a path that is essentially all sea (100 above
// 10 MHz, where the surface wave dies off faster). Deliberately on the short
// side: past it the app says NVIS, which works at these distances too.
export const GROUNDWAVE_LAND_KM = 30;
export function groundWaveReachKm(terrain, freqMHz) {
  if (!terrain) return GROUNDWAVE_LAND_KM;
  if ((terrain.openSeaFrac || 0) >= 0.9) return freqMHz > 10 ? 100 : 200;
  var mult = terrain.condMSm > 0 ? groundWaveMultiplier(terrain.condMSm) : 1;
  return Math.max(10, Math.min(50, GROUNDWAVE_LAND_KM * mult));
}

export function propagationZone(distKm, terrain, freqMHz) {
  if (distKm < groundWaveReachKm(terrain, freqMHz)) return 'groundwave';
  if (distKm < 500) return 'nvis';
  if (distKm < 2000) return 'singlehop';
  if (distKm < 4000) return 'mediumdx';
  return 'longdx';
}

// The furthest NVIS can be made to reach. Beyond this a high angle simply
// falls short and the ridge has to be cleared at a low angle instead.
export const NVIS_MAX_KM = 500;

// ── TERRAIN MASKING ───────────────────────────────────────────────────────────
// Ground wave follows the surface, so a ridge between two stations puts the far
// one in DEAD SPACE — the shot does not get weaker, it stops. The doctrinal
// answer in complex terrain is NVIS: go nearly straight up, come nearly
// straight down, and the ridge stops mattering.
//
// Without this the app gave the exactly wrong answer in the dangerous case: a
// 48 km shot across the Gila Mountains out of MCAS Yuma was told "GROUND WAVE
// — keep the antenna low and horizontal", which is a guaranteed no-comms
// against 900 m of rock. Distance alone chose the mode; the rock in between
// was never consulted.
//
// Returns null when nothing is in the way, or when the path is too long for
// NVIS to be the answer (there the ridge is cleared by raising the angle —
// see calcTakeoffAngle).
export function terrainMaskAdvice(distKm, terrain) {
  if (!terrain || (!terrain.nearObstacle && !terrain.farObstacle)) return null;
  if (!(distKm > 0) || distKm > NVIS_MAX_KM) return null;
  // Either end. Relief is measured above the station it is scanned FROM, so
  // a far station down in a valley under a ridge is masked even when the
  // ridge is no higher than you are — which the near-end scan alone cannot
  // see (v1.56).
  var cands = [];
  if (terrain.nearObstacle) cands.push({ o: terrain.nearObstacle, end: 'near' });
  if (terrain.farObstacle) cands.push({ o: terrain.farObstacle, end: 'far' });
  var best = null;
  for (var i = 0; i < cands.length; i++) {
    var c = cands[i];
    // Only call it masking when the obstacle is actually BETWEEN the stations.
    if (c.o.distKm >= distKm) continue;
    if (!best || c.o.subtendedDeg > best.o.subtendedDeg) best = c;
  }
  if (!best) return null;
  return {
    name: best.o.name,
    reliefM: best.o.reliefM,
    distKm: best.o.distKm,
    subtendedDeg: best.o.subtendedDeg,
    end: best.end,
    recommend: 'nvis',
  };
}

export function bearingToCardinal(b) {
  var dirs = ['N','NNE','NE','ENE','E','ESE','SE','SSE','S','SSW','SW','WSW','W','WNW','NW','NNW'];
  return dirs[Math.round(b / 22.5) % 16];
}

// ── TERRAIN-ADJUSTED TAKEOFF ANGLE ────────────────────────────────────────────
//
// Baseline skywave takeoff angle: curved-earth mirror-reflection geometry.
// The ray travels in a straight line below the ionosphere; the Earth's
// surface curves away beneath it, so for a hop of ground distance d over a
// layer at virtual height h (Earth radius R, half-arc θ = d/2R):
//
//   α = atan[ (cos θ − R/(R+h)) / sin θ ]
//
// (Davies, "Ionospheric Radio"; equivalent to the ARRL curved-earth skip
// geometry. Reduces to the flat-earth atan(2h/d) for short paths.)
// Validated against VOACAP — see docs/VALIDATION.md.
//
// Reference values (F2 virtual height 360 km):
//   Single hop 500 km   => ~53° (steep, short range)
//   Single hop 1500 km  => ~22°
//   Single hop 3000 km  => ~6°
//   Near the geometric hop limit the angle approaches 0 (clamped below).
//
// Terrain adjustments:
//   1. Mountain barrier near TX: add clearance degrees so signal clears ridgeline
//      clearance_deg = atan(elev_m / (frac * distKm * 1000)) + 2° safety margin
//   2. Ocean reflection path (>50%): subtract 2-3° (flatter angles more efficient)
//   3. Desert path (>40%): add 1-2° (absorption, need stronger signal geometry)
//   4. CHORDAL HOP condition: distKm > 3000, oceanFrac > 0.5, freq 10-28 MHz
//      => angle reduced by ~30% (signal stays in ionosphere between hops)
//
export function calcTakeoffAngle(hopDistKm, freqMHz, layerKm, terrain, opts) {
  // hopDistKm drives the angle geometry (one bounce). fullDistKm and hops
  // are the WHOLE path — chordal propagation and obstacle positions are
  // properties of the path, not of a single hop. Default to a single hop
  // so callers that pass one number still get the old behaviour.
  var fullDistKm = (opts && typeof opts.fullDistKm === 'number') ? opts.fullDistKm : hopDistKm;
  var theta = hopDistKm / (2 * EARTH_RADIUS_KM); // half-arc angle
  var baseRad = Math.atan2(
    Math.cos(theta) - EARTH_RADIUS_KM / (EARTH_RADIUS_KM + layerKm),
    Math.sin(theta)
  );
  // Beyond the geometric hop limit the expression goes negative — floor at 0
  // (the 3° operational clamp below still applies to the final angle).
  var baseDeg = Math.max(0, baseRad * 180 / Math.PI);

  var adjustments = [];
  var finalDeg = baseDeg;
  var clearFloor = 0;          // the angle no later adjustment may go below

  // 1. Mountain barrier clearance
  //
  // The horizon a station has to shoot over is set by whatever subtends the
  // LARGEST ANGLE from where it stands — not by the tallest peak anywhere on
  // the path. This used to key off keyObstacle (the highest), which meant a
  // station at MCAS Yuma shooting east was told about the Rockies 987 km away
  // and never about the Gila Mountains 30 km off the end of the runway. The
  // Gila ridge is the one that actually blocks a low-angle shot (v1.52).
  //
  // Relief is measured ABOVE THE STATION, not above sea level: 962 m of ridge
  // is ~900 m of obstacle seen from Yuma at 65 m, and next to nothing seen
  // from a station already at 900 m in the Mojave.
  var txElev = (terrain && typeof terrain.txElevM === 'number') ? terrain.txElevM : 0;
  var blocker = terrain ? terrain.nearObstacle : null;
  if (!blocker && terrain && terrain.keyObstacle && terrain.keyObstacle.elev > 800) {
    // Callers that build a terrain object by hand (tests, the AI layer) may
    // not have run the near-field scan. Fall back to the old single-obstacle
    // reading so their behaviour is unchanged.
    var ko = terrain.keyObstacle;
    var koDist = ko.frac * fullDistKm;
    var koRelief = ko.elev - txElev;
    if (koDist > 1 && koDist < 200 && koRelief > 300) {
      blocker = { name: ko.name, reliefM: koRelief, distKm: koDist,
                  subtendedDeg: Math.atan2(koRelief / 1000, koDist) * 180 / Math.PI };
    }
  }
  if (blocker) {
    var clearDeg = blocker.subtendedDeg + 2;    // +2° safety over the crest
    clearFloor = clearDeg;
    if (clearDeg > finalDeg) {
      finalDeg = clearDeg;
      adjustments.push({
        type: 'mountain_clearance',
        delta: +(clearDeg - baseDeg).toFixed(1),
        note: blocker.name + ' (' + blocker.reliefM.toFixed(0) + ' m above you, '
          + blocker.distKm.toFixed(0) + ' km out) blocks the low angle — raised to clear the ridgeline'
      });
    }
  }
  // THE FAR END (v1.56). By reciprocity the ray arrives at the far antenna at
  // the same low angle it leaves yours, so a ridge beside the far station
  // blocks the path exactly as one beside you does. Only the transmitting end
  // used to be checked: a shot into a station tucked under a mountain was
  // told the low angle was fine. Raising the angle here is advice for BOTH
  // antennas — the far operator needs the same elevation to hear you.
  var far = terrain ? terrain.farObstacle : null;
  if (far) {
    var farClear = far.subtendedDeg + 2;
    if (farClear > finalDeg) {
      adjustments.push({
        type: 'far_end_clearance',
        delta: +(farClear - finalDeg).toFixed(1),
        note: far.name + ' rises ' + far.reliefM.toFixed(0) + ' m above the FAR station, '
          + far.distKm.toFixed(0) + ' km from it, on this path — the signal has to arrive '
          + 'over it, so the angle is raised for both ends'
      });
      finalDeg = farClear;
    }
    clearFloor = Math.max(clearFloor, farClear);
  }
  // INDEPENDENT of the clearance above: the local horizon and the scatter loss
  // of a path that spends its length in mountains are different mechanisms, and
  // a shot can suffer both. Making them exclusive meant a station with a ridge
  // on its doorstep silently stopped being charged for the range it crossed
  // 900 km later.
  if (terrain && terrain.keyObstacle && terrain.keyObstacle.elev > 800
      && terrain.mountainFrac > 0.2) {
    finalDeg += 3;
    adjustments.push({ type: 'mountain_path', delta: 3, note: 'Path crosses ' + terrain.keyObstacle.name + ' — +3° to compensate for terrain scatter and absorption' });
  }

  // 2. Ocean path advantage
  if (terrain && terrain.oceanFrac > 0.5) {
    var oceanBonus = terrain.oceanFrac > 0.8 ? -3 : -1.5;
    finalDeg = Math.max(3, finalDeg + oceanBonus);
    adjustments.push({ type: 'ocean', delta: oceanBonus, note: Math.round(terrain.oceanFrac * 100) + '% ocean path — flatter angle more efficient over high-conductivity surface' });
  }

  // 3. Desert path penalty
  if (terrain && terrain.desertFrac > 0.4) {
    finalDeg += 2;
    adjustments.push({ type: 'desert', delta: 2, note: Math.round(terrain.desertFrac * 100) + '% desert path — +2° to compensate for poor ground conductivity' });
  }

  // 4. Chordal hop
  // ONE definition of the condition, not two. This used to be spelled out
  // again here alongside the exported chordalHopPossible() below, agreeing
  // with it only by whoever edited them both last.
  var chordal = chordalHopPossible(fullDistKm, freqMHz, terrain ? terrain.oceanFrac : 0);
  if (chordal) {
    finalDeg *= 0.7; // shallower — signal stays in ionosphere
    finalDeg = Math.max(3, finalDeg);
    adjustments.push({ type: 'chordal', delta: null, note: 'Chordal hop possible — signal may stay within ionosphere, effective angle reduced ≈30%' });
  }

  // Clearing the ridge is not negotiable: the ocean and chordal terms above
  // LOWER the angle, and used to take back clearance already added — a 11.4°
  // ridge beside Kona ended at 7.3° with a note saying it was cleared (v1.69).
  if (clearFloor > finalDeg) {
    adjustments.push({ type: 'clearance_floor', delta: +(clearFloor - finalDeg).toFixed(1),
      note: 'Held at ' + clearFloor.toFixed(1) + '° — any lower and the ridge blocks the signal' });
    finalDeg = clearFloor;
  }

  finalDeg = Math.max(3, Math.min(85, finalDeg));

  return {
    baseDeg:     +baseDeg.toFixed(1),
    finalDeg:    +finalDeg.toFixed(1),
    // The angle the RAY actually needs in order to reach the target: pure
    // curved-earth geometry, clamped to the operational window, with no
    // terrain applied. This is the one the ionosphere sees, and therefore the
    // one the MUF must be computed from.
    //
    // finalDeg is a different thing — advice for the ANTENNA. If a ridgeline
    // forces you 3 deg steeper, the ray does not politely arrive at the same
    // target with a lower MUF; it lands short. Terrain changes what you can
    // build, not where the ionosphere is. Feeding finalDeg into the secant law
    // shifted the MUF by up to 8% on terrain paths and did not match anything
    // that was ever validated. See docs/VALIDATION.md Part 10.
    geoDeg:      +Math.max(3, Math.min(85, baseDeg)).toFixed(1),
    // The same geometry with NO 3 degree floor. That floor is an antenna
    // constraint — no field wire radiates at the horizon — and applying it
    // inside the MUF caps the secant factor at 3.06 where VOACAP measures up
    // to 3.25, under-predicting every long path by 3-6%. Part 13 tested the
    // clamp and called it immaterial, but that was measured when foF2 error
    // was 17% and swamped it; at 1.2% it shows. See docs/VALIDATION.md Part 16.
    mufDeg:      +Math.max(0, Math.min(85, baseDeg)).toFixed(2),
    adjustments: adjustments,
    chordal:     chordal,
  };
}

// ── GROUND WAVE MULTIPLIER ────────────────────────────────────────────────────
export function groundWaveMultiplier(condMSm) {
  return Math.sqrt(condMSm / 3); // vs average land baseline
}

// ── CHORDAL HOP ───────────────────────────────────────────────────────────────
export function chordalHopPossible(distKm, freqMHz, oceanFrac) {
  return distKm > 3000 && oceanFrac > 0.5 && freqMHz >= 10 && freqMHz <= 28;
}

// ── HOP ANALYSIS ──────────────────────────────────────────────────────────────

// Longest ground distance one hop can cover off a layer at virtual height h.
// The limiting ray leaves at 0° elevation — along the horizon — so the mirror
// geometry reduces to a right triangle at the reflection point:
//
//     cos θ = R / (R + h),   d_max = 2·R·θ
//
// A max-hop figure larger than this is not "optimistic", it is impossible: it
// would need the ray launched below the horizon. This is derived rather than
// typed because the table previously carried a hand-entered 4500 km for F2,
// which exceeds the limit for its own 360 km height (4186 km) and silently
// produced single-hop solutions the geometry cannot support. Pinned by
// propagation.test.js and measured against VOACAP in
// scripts/validation/studies/run_layer_study.py.
export function maxHopKm(hKm) {
  return 2 * EARTH_RADIUS_KM * Math.acos(EARTH_RADIUS_KM / (EARTH_RADIUS_KM + hKm));
}

export var HOP = {
  E:  { hKm: 110,  maxHopKm: maxHopKm(110), label: 'E Layer',  height: '90–130 km', note: 'Day only. Sporadic E.' },
  F1: { hKm: 200,  maxHopKm: maxHopKm(200), label: 'F1 Layer', height: '≈200 km',   note: 'Daytime, lower freq.' },
  // F2 hKm is the effective VIRTUAL reflection height used for angle
  // geometry — higher than the true layer height because ionospheric
  // refraction is gradual, not a mirror bounce. 360 km is the median of
  // VOACAP's own virtual-height output (295–466 km) across the validation
  // matrix; see docs/VALIDATION.md. The `height` string still describes
  // the true layer.
  F2: { hKm: F2_HEIGHT_KM,  maxHopKm: maxHopKm(F2_HEIGHT_KM), label: 'F2 Layer', height: '250–400 km', note: 'Day & night. Primary DX.' },
};

export function calcHops(distKm, freqMHz, terrain) {
  var results = [];
  var layers = freqMHz <= 10 ? [HOP.E, HOP.F2] : [HOP.F1, HOP.F2];
  var oceanFrac = terrain ? (terrain.oceanFrac || 0) : 0;

  layers.forEach(function(layer) {
    var hops = Math.ceil(distKm / layer.maxHopKm);
    if (hops < 1) hops = 1;
    var hopDist = distKm / hops;

    var toa = calcTakeoffAngle(hopDist, freqMHz, layer.hKm, terrain, { fullDistKm: distKm, hops: hops });
    var reflectFracs = [];
    for (var i = 1; i < hops; i++) reflectFracs.push(i / hops);

    // Per-bounce terrain note
    var bounceTerrainNote = null;
    if (hops > 1 && terrain) {
      if (oceanFrac > 0.7)       bounceTerrainNote = 'Bounce points likely ocean — ~3–5 dB less absorption vs land per reflection.';
      else if (oceanFrac > 0.3)  bounceTerrainNote = 'Mixed land/ocean path — bounce quality varies by hop.';
      else if (terrain.mountainFrac > 0.2) bounceTerrainNote = 'Bounces partly over mountains — expect extra scatter/absorption per hop.';
      else                       bounceTerrainNote = 'Bounce points over land — ~6 dB absorption per reflection.';
    }

    results.push({
      layer:             layer.label,
      height:            layer.height,
      note:              layer.note,
      hops:              hops,
      hopDistKm:         hopDist,
      hopDistMi:         hopDist * 0.621371,
      toa:               toa,
      reflectFracs:      reflectFracs,
      bounceTerrainNote: bounceTerrainNote,
    });
  });
  return results;
}
