import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import {
  WIRE_GAUGES, WIRE_CORES, computeVF,
  wavelength, toLengths, apexHeightPlan,
  nvisHeightFt,
} from "../physics/antennaMath.js";
import {
  geodesics, propagationZone, terrainMaskAdvice, bearingToCardinal, HOP, calcHops,
  pathMidpoint, reflectionPoints, groundWaveMultiplier, groundWaveReachKm,
} from "../physics/propagation.js";
import {
  SWPC_FLUX_URL, SWPC_KINDEX_URL,
  parseFluxPayload, parseKIndexPayload,
  interpretSFI, interpretKp, spaceWxAdvice,
  usableReading, mergeReading, ageLabel,
} from "../lib/spacewx.js";
import { assessFrequency, frequencyForecast, bestBlocks, DEFAULT_TX_WATTS, DEFAULT_SSN,
         FOT_DAYS_IN_10, MUF_DAYS_IN_10, foF2Source, nextOpenWindow,
         FOF2_SIGMA_TABLE, MFACTOR_ACCURACY_PCT,
         cosZenith, solarDeclination } from "../physics/freqAdvisor.js";
import { loadFoF2Table, foF2TableReady } from "../data/fof2Table.js";
import { loadElevationGrid, elevationGridReady, ensureChunks, elevResolution } from "../data/elevationGrid.js";
import { dtg, shareUrl } from "../lib/commCard.js";
import { parseCoords, looksLikeMGRS } from "../lib/coords.js";
import { declination, magneticLatitude, modip, trueToMagnetic,
         isDeclinationModelCurrent } from "../physics/magnetic.js";
// Single source of truth for the app version (also drives the icon badge —
// regenerate icons with scripts/generate-icons.py after bumping it).
import { version as APP_VERSION } from "../../package.json";
import { T, USMCStyleInjector } from "./theme.js";
import { pathTerrainAnalysis, terrainPointsForPath } from "../physics/terrain.js";
import { CompassCard } from "./CompassCard.jsx";
import { WhatsNew } from './WhatsNew.jsx';
import { recordVersionSeen } from '../lib/versionsSeen.js';
import { OfflineStatus } from './OfflineStatus.jsx';
import { AndroidSwitchNotice } from './AndroidSwitchNotice.jsx';
import { SitePicker, SitesCard } from './Sites.jsx';
import { SITES_KEY, loadSites, persistSites } from '../lib/sites.js';
import { useStoredList } from '../lib/storedList.js';
import { loadPrefs, savePrefs, clearPrefs } from '../lib/prefs.js';
import { RosterPrompt, RosterHelpCard } from './Roster.jsx';
import { isRosterConfigured } from '../lib/roster.js';
import { isNativeApp, isInstalledApp, isDesktopApp, SITE_URL, appDownloadUrl, WINDOWS_DOWNLOAD_URL } from '../lib/platform.js';
import { Device } from '@capacitor/device';
import { TruthLog } from "./TruthLog.jsx";
import { isAutoReportConfigured, getAutoReportConfig } from '../lib/autoReport.js';
import { SoiPanel } from "./SoiPanel.jsx";
import {
  SavedShots, ExportTextBox, DEFAULT_LOC1, DEFAULT_LOC2,
  loadCachedLocs, saveCachedLocs, clearCachedLocs,
} from "./SavedShots.jsx";

// The palette and stylesheet now live in theme.js (imported above).

// ── WIRE PHYSICS ──────────────────────────────────────────────────────────────
// At HF frequencies, RF current flows almost entirely on the surface of a
// conductor (skin effect). This means:
//   - Wire diameter (gauge) matters for losses, not much for resonant length
//   - Core material matters most: copper conducts beautifully, steel less so,
//     iron poorly. But field-expedient antennas use "whatever you got."
//
// Velocity factor (VF) here represents the standard amateur-radio "K factor"
// used to multiply 468/freq for dipole length. Values come from ARRL Antenna
// Book tables, MIL-HDBK-419A, and field-test data for steel/CCS lines.
//
// IMPORTANT: VF varies slightly with gauge (thicker = lower VF for same core
// because d/λ is bigger → more end effect). The gauge-correction term is
// small but real (~1-2% over the AWG range we care about).

// WIRE_GAUGES, WIRE_CORES, gaugeCorrection, and computeVF now live in
// antennaMath.js (imported above) so they can be unit-tested with npm test.

// (The VELOCITY_FACTOR proxy shim was removed in v1.7 — every caller now
// passes an explicit velocity factor computed by computeVF().)

// ── ATTRIBUTION ───────────────────────────────────────────────────────────────
// This application is the original work of Cpl Angeles-Gonzalez, Ezekiel S.,
// United States Marine Corps. Unauthorized redistribution, repackaging, or
// claiming authorship of this work is prohibited.
//
// Project signature: HFCALC-AG-EZK-USMC-v1
// SHA-256 fingerprint: a7f9c3e2b1d4f8a6c5e9b2d7f4a1c8e3 (truncated)
// First published: 2026-05 by Tzeke000 on GitHub
//
// Removing or altering these notices does not transfer ownership of this work.
const AUTHOR_NAME = 'Cpl Angeles-Gonzalez, Ezekiel S.';
const AUTHOR_BRANCH = 'USMC';
const AUTHOR_LINE = AUTHOR_NAME + ' \u00b7 ' + AUTHOR_BRANCH;
const APP_SIGNATURE = 'HFCALC-AG-EZK-USMC-v1';

// Console banner shown when developer tools are opened. The styling makes it
// hard to miss for anyone digging into the code.
function _emitConsoleAttribution() {
  if (typeof console === 'undefined' || !console.log) return;
  try {
    var bigStyle = 'font-size: 18px; font-weight: 700; color: #5a9e4b; padding: 8px 0;';
    var subStyle = 'font-size: 12px; color: #c8d4c0; padding: 2px 0;';
    var warnStyle = 'font-size: 11px; color: #c87c3a; padding: 4px 0;';
    console.log('%cHF Field Antenna Calculator', bigStyle);
    console.log('%cMade by ' + AUTHOR_NAME + ' \u00b7 ' + AUTHOR_BRANCH, subStyle);
    console.log('%cSignature: ' + APP_SIGNATURE, subStyle);
    console.log('%cThis application is the original work of the named author.', warnStyle);
    console.log('%cUnauthorized redistribution or claim of authorship is prohibited.', warnStyle);
  } catch (e) { /* noop */ }
}
if (typeof window !== 'undefined') {
  // Defer so it runs after React mounts; also persist a marker on window so
  // anyone inspecting can confirm authorship.
  setTimeout(_emitConsoleAttribution, 100);
  try { window.__HFCALC_AUTHOR__ = AUTHOR_LINE; window.__HFCALC_SIG__ = APP_SIGNATURE; } catch (e) {}
}


// ── EMBEDDED IMAGES (base64) ──────────────────────────────────────────────────
// Images are embedded directly so the app works fully offline.

// App icon for the in-app header. Served from public/ (regenerated with the
// version badge by scripts/generate-icons.py) rather than embedded base64.
const ICON_192 = import.meta.env.BASE_URL + 'icon-192.png';

// Antenna reference photos live in public/antenna/ (extracted from the
// bundle in v1.7 by scripts/extract-images.py). Paths resolve against
// BASE_URL so they work at both '/' (Tauri, dev) and '/hfcal/' (Pages),
// and the service worker precaches them so offline use is unchanged.
const ANTENNA_IMG_BASE = import.meta.env.BASE_URL + 'antenna/';
const ANTENNA_IMAGES = {
  dipole: [
    { url: ANTENNA_IMG_BASE + 'dipole-1.jpg', caption: "Side view — wire, supports, center feed point, coax to radio" },
    { url: ANTENNA_IMG_BASE + 'dipole-2.jpg', caption: "Perspective view — full field setup with Harris radio" },
    { url: ANTENNA_IMG_BASE + 'dipole-3.jpg', caption: "Overhead view — wire span, center feed point, end insulators, coax drop to radio" },
  ],
  invertedv: [
    { url: ANTENNA_IMG_BASE + 'invertedv-1.jpg', caption: "Side view — apex angle, leg slopes, stakes, coax" },
    { url: ANTENNA_IMG_BASE + 'invertedv-2.jpg', caption: "Perspective view — center pole, wire legs to stakes, radio" },
    { url: ANTENNA_IMG_BASE + 'invertedv-3.jpg', caption: "Front-on view — apex feed point, 45° leg angles, stakes at each side" },
  ],
  sloper: [
    { url: ANTENNA_IMG_BASE + 'sloper-1.jpg', caption: "Side view — slope angle, center feed, low end toward target" },
    { url: ANTENNA_IMG_BASE + 'sloper-2.jpg', caption: "Perspective view — tree support, slope direction, Harris radio" },
    { url: ANTENNA_IMG_BASE + 'sloper-3.jpg', caption: "Rear 3/4 view — high support, feed point, wire slope toward target bearing" },
  ],
  nvis_dipole: [
    { url: ANTENNA_IMG_BASE + 'nvis_dipole-1.jpg', caption: "Side view — wire very low (3-6 ft), vertical radiation, center feed" },
    { url: ANTENNA_IMG_BASE + 'nvis_dipole-2.jpg', caption: "Perspective view — low wire, signal radiates straight up" },
    { url: ANTENNA_IMG_BASE + 'nvis_dipole-3.jpg', caption: "Overhead view — wire 3-6 ft above ground, NVIS radiation pattern firing straight up" },
  ],
  nvis_invertedv: [
    { url: ANTENNA_IMG_BASE + 'nvis_invertedv-1.jpg', caption: "Side view — low center height, legs slope to ground stakes" },
    { url: ANTENNA_IMG_BASE + 'nvis_invertedv-2.jpg', caption: "Perspective view — single center support, legs to stakes" },
    { url: ANTENNA_IMG_BASE + 'nvis_invertedv-3.jpg', caption: "Front-on low view — short apex (~8-10 ft), steep leg drop, NVIS vertical radiation" },
  ],
  efhw: [
    { url: ANTENNA_IMG_BASE + 'efhw-1.jpg', caption: "Side view — 49:1 UNUN at feed end, full wire, end insulator" },
    { url: ANTENNA_IMG_BASE + 'efhw-2.jpg', caption: "Perspective view — Inverted-L config, UNUN at base, coax to radio" },
    { url: ANTENNA_IMG_BASE + 'efhw-3.jpg', caption: "Overhead view — Inverted-L wire layout, UNUN feed, horizontal and vertical runs" },
  ],
  vertical: [
    { url: ANTENNA_IMG_BASE + 'vertical-1.jpg', caption: "Side view — vertical element, 4 ground radials, feed point, coax" },
    { url: ANTENNA_IMG_BASE + 'vertical-2.jpg', caption: "Perspective 3/4 view — vertical element, radials, omnidirectional radiation pattern" },
    { url: ANTENNA_IMG_BASE + 'vertical-3.jpg', caption: "Overhead view — vertical element top, 4 radials in cross pattern, omnidirectional coverage" },
  ],
  longwire: [
    { url: ANTENNA_IMG_BASE + 'longwire-1.jpg', caption: "Side view — ATU at feed end, intermediate supports, termination resistor" },
    { url: ANTENNA_IMG_BASE + 'longwire-2.jpg', caption: "Overhead view — wire aimed at target bearing, full length layout" },
    { url: ANTENNA_IMG_BASE + 'longwire-3.jpg', caption: "Front perspective view — looking down wire toward target, ATU at near end, termination at far end" },
  ],
  delta_loop: [
    { url: ANTENNA_IMG_BASE + 'delta_loop-1.jpg', caption: "Apex up — full-wave delta loop, horizontal polarization, low takeoff for DX" },
    { url: ANTENNA_IMG_BASE + 'delta_loop-2.jpg', caption: "Apex down — vertical polarization, high takeoff angle for short-range NVIS" },
    { url: ANTENNA_IMG_BASE + 'delta_loop-3.jpg', caption: "Feed point detail — corner insulator, 4:1 balun, SO-239, coax to radio" },
  ],
};

// MGRS/DMS/decimal coordinate parsing now lives in coords.js (imported above).

function extractCoordFromOCR(text) {
  var lines = text.split('\n');
  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    if (looksLikeMGRS(line)) return line;
    var result = parseCoords(line);
    if (!isNaN(result.lat) && !isNaN(result.lon)) return line;
  }
  var combined = text.replace(/\n/g, ' ').replace(/\s+/g, ' ');
  var result2 = parseCoords(combined);
  if (!isNaN(result2.lat) && !isNaN(result2.lon)) return combined.trim();
  return '';
}

// ── PHYSICS ────────────────────────────────────────────────────────────────────
// geodesics() now lives in propagation.js (imported above).

// wavelength() and toLengths() now live in antennaMath.js (imported above).

// propagationZone() now lives in propagation.js (imported above).

// bearingToCardinal() now lives in propagation.js (imported above).

// Terrain lookup and path sampling now live in terrain.js (imported above).

// ── ANTENNA DIRECTIVE ENGINE ──────────────────────────────────────────────────
// Given path analysis, produces a plain-English antenna setup directive
function antennaDirective(distKm, freqMHz, bearing, terrain, hopResults) {
  var cardinal = bearingToCardinal(bearing);
  var zone = propagationZone(distKm, terrain, freqMHz);
  var terrainMask = terrainMaskAdvice(distKm, terrain);
  if (terrainMask && zone === 'groundwave') zone = 'nvis';
  var oceanFrac = terrain.oceanFrac || 0;
  var mountainFrac = terrain.mountainFrac || 0;

  // Best hop result (prefer F2)
  var bestHop = hopResults[hopResults.length - 1];
  var toa = bestHop.toa;
  var finalAngle = toa.finalDeg;

  // Antenna type recommendation based on zone + terrain
  var antennaType, whichWay, physGeometry, whyAngle;

  // The terrain database carries major ranges plus a few areas surveyed in
  // detail. Where it has nothing it must NOT be read as "clear ground" — on a
  // short shot a ridge nobody mapped is the difference between comms and
  // silence, so the app says which of the two it actually knows.
  var survey = terrain && terrain.nearSurvey;
  var coverageNote = '';
  if (!terrainMask && survey) {
    if (survey.status === 'local_relief') {
      coverageNote = ' TERRAIN CHECK: the ground right around you is broken — the'
        + ' elevation data shows high points well above your area\u2019s average'
        + ' within a few km. That is closer than the data can resolve (~'
        + (survey.resolutionKm || 28) + ' km cells), so walk the ground and site by eye.';
    } else if (survey.status === 'clear') {
      coverageNote = ' Elevation data shows nothing rising more than 300 m above'
        + ' you on this path (data resolution ~' + (survey.resolutionKm || 28) + ' km — a small hill'
        + ' closer than that will not show).';
    } else if (survey.status === 'in_range') {
      coverageNote = ' TERRAIN CHECK: you are inside ' + survey.txTerrain
        + '. The model carries one elevation for a whole range, so it cannot'
        + ' resolve your local horizon — walk the ground and site by eye.';
    } else if (survey.status === 'none_mapped') {
      coverageNote = ' TERRAIN CHECK: nothing mapped rises above you on this'
        + ' path — which is not the same as clear. The database holds major'
        + ' ranges and a few surveyed areas, so a local ridge may simply be'
        + ' unmapped. Check your own horizon before you commit to this.';
    }
  }

  if (zone === 'groundwave') {
    // Vertical at BOTH ends (v1.69). This said "low horizontal wire, broadside"
    // for years. The ground shorts out a horizontal field, so a low wire puts
    // almost nothing along the surface, and broadside is its dead direction
    // toward a whip. MCRP 3-40.3C and the ITU ground-wave handbook say the
    // same; the numbers are in docs/VALIDATION.md Part 61.
    antennaType = 'Vertical \u2014 the radio\u2019s whip, or a quarter-wave vertical';
    whichWay = 'A vertical works in every direction. The other station needs a vertical too \u2014 tell them. If one of you only has a wire, point the END of it at the other station (' + cardinal + ' from you), never the side.';
    physGeometry = 'Stand the whip straight up, clear of vehicles and wet brush. Lay out radials or a ground stake, and get as high as the ground allows.';
    // What the ground under the wire is worth. On a ground-wave shot this is
    // the biggest single factor in how far you get, and the app has always
    // known the conductivity along the path without ever saying so.
    var gwMult = groundWaveMultiplier(terrain.condMSm);
    var gwNote = gwMult >= 1.6
      ? ' Water or wet ground on this path carries ground wave better than average land. Set up as close to the water as you can.'
      : gwMult <= 0.7
        ? ' The ground here is dry and carries ground wave poorly. Move toward damp ground, a stream or a coast if you can, or lay out more radials.'
        : '';
    whyAngle = 'Ground wave \u2014 the signal travels along the Earth\u2019s surface, which only a vertical antenna feeds well. Good to about '
      + Math.round(groundWaveReachKm(terrain, freqMHz)) + ' km on this ground with a manpack at 20 W (more power reaches somewhat farther). If you cannot raise them, switch both ends to a horizontal NVIS wire.' + gwNote + coverageNote;
  } else if (zone === 'nvis') {
    antennaType = 'NVIS horizontal dipole';
    whichWay = 'Wire orientation does not matter \u2014 NVIS is omnidirectional';
    var nvisFt = nvisHeightFt(freqMHz);
    physGeometry = 'Hang the wire ' + nvisFt.lo + '\u2013' + nvisFt.hi + ' ft above ground (0.1\u20130.25\u03bb at this frequency). Signal fires straight up at ~80\u201390\u00b0. If you cannot get that high, go as high as you can: a wire at 3\u20136 ft still goes straight up but loses most of its power into the ground.';
    whyAngle = terrainMask
      ? 'NVIS \u2014 CHOSEN BECAUSE OF THE TERRAIN, not the distance. '
        + terrainMask.name + ' rises ' + terrainMask.reliefM.toFixed(0)
        + (terrainMask.end === 'far'
            ? ' m above the FAR station, ' + terrainMask.distKm.toFixed(0) + ' km from it on this path. '
            : ' m above you ' + terrainMask.distKm.toFixed(0) + ' km along this path. ')
        + 'A ground wave does not get weaker against that \u2014 it stops, and the '
        + 'far station sits in dead space behind it. NVIS goes nearly straight '
        + 'up and comes nearly straight down, so the ridge stops mattering. '
        + 'Keep the wire at or below a quarter wave (' + nvisFt.hi + ' ft) so it keeps firing upward.'
      : 'NVIS \u2014 signal goes nearly vertical, bounces off ionosphere. The other station needs a horizontal wire too: a whip has a dead spot straight up.' + coverageNote;
  } else {
    // Skywave \u2014 use takeoff angle geometry
    if (zone === 'singlehop' || zone === 'mediumdx') {
      antennaType = oceanFrac > 0.5 ? 'Sloper or inverted-V aimed toward coast' : 'Inverted-V dipole or sloper';
    } else {
      // The chordal flag lives on toa (from calcTakeoffAngle), not on terrain —
      // terrain has no such field, so this branch never fired and every long-DX
      // path got 'Sloper or longwire' even with the CHORDAL badge lit (Iris #10).
      antennaType = toa.chordal ? 'Low horizontal dipole or vertical' : 'Sloper or longwire aimed toward target';
    }

    whichWay = 'From your station, point antenna (or sloper low end) toward ' + bearing.toFixed(0) + '\u00b0 (' + cardinal + ') \u2014 the bearing to the target';

    // HEIGHT sets the angle, not leg slope (v1.69). This told the operator to
    // steepen the legs to 90 minus the takeoff angle, which contradicted the
    // card below it (legs no steeper than 55\u00b0) and its own build steps (30-45\u00b0).
    physGeometry = 'Takeoff angle: ' + finalAngle + '\u00b0. Height sets it: a higher feed point gives a lower angle. '
      + 'Inverted-V: use the apex height on its card below, legs sloping about 45\u00b0. '
      + 'Sloper: slope the wire 30\u201345\u00b0, low end toward the target, high end as high as you can get it.';

    // Why this angle
    var parts = ['Baseline for ' + distKm.toFixed(0) + ' km path: ' + toa.baseDeg + '\u00b0'];
    toa.adjustments.forEach(function(a) {
      if (a.delta !== null) {
        parts.push((a.delta > 0 ? '+' + a.delta : a.delta) + '\u00b0: ' + a.note);
      } else {
        parts.push(a.note);
      }
    });
    parts.push('\u2192 Final recommended angle: ' + finalAngle + '\u00b0');
    whyAngle = parts.join('\n');
  }

  // Terrain path summary
  var terrainParts = [];
  if (oceanFrac > 0.05) terrainParts.push(Math.round(oceanFrac * 100) + '% ocean');
  if ((terrain.landFrac || 0) > 0.05) terrainParts.push(Math.round((terrain.landFrac) * 100) + '% land');
  if (mountainFrac > 0.05) terrainParts.push(Math.round(mountainFrac * 100) + '% mountains');
  if ((terrain.desertFrac || 0) > 0.05) terrainParts.push(Math.round((terrain.desertFrac || 0) * 100) + '% desert');
  var pathSummary = terrainParts.join(', ');

  return {
    bearing:      bearing,
    cardinal:     cardinal,
    takeoffDeg:   finalAngle,
    // Pure path geometry, no terrain — what the MUF must be computed from.
    // takeoffDeg above is antenna advice and may differ; see propagation.js.
    geoTakeoffDeg: toa.geoDeg,
    // ...and without the 3 degree antenna floor, for the secant law.
    mufTakeoffDeg: toa.mufDeg,
    antennaType:  antennaType,
    whichWay:     whichWay,
    physGeometry: physGeometry,
    whyAngle:     whyAngle,
    pathSummary:  pathSummary,
    chordal:      toa.chordal,
    adjustments:  toa.adjustments,
    zone:         zone,
    nvisFt:       nvisHeightFt(freqMHz),
  };
}

// ── PATH TERRAIN SVG MAP ──────────────────────────────────────────────────────
// Renders a color-coded horizontal strip showing terrain along the path
var TERRAIN_COLORS = {
  ocean:    '#1a3a6a',
  lake:     '#1a4a6a',
  mountain: '#6a4a1a',
  desert:   '#8a6a20',
  highland: '#4a4a2a',
  land:     '#1a2e10',
  irrigated:'#2f6a24',
};

function TerrainStripSVG({ pts }) {
  var W = 320, H = 24;
  var n = pts.length;
  if (!n) return null;
  return (
    <svg viewBox={'0 0 ' + W + ' ' + H} style={{ width: '100%', display: 'block', borderRadius: 4 }}>
      {pts.map(function(p, i) {
        if (i >= n - 1) return null;
        var x1 = (i / (n - 1)) * W;
        var x2 = ((i + 1) / (n - 1)) * W;
        var color = TERRAIN_COLORS[p.terrain.type] || TERRAIN_COLORS.land;
        return <rect key={i} x={x1} y={0} width={Math.max(1, x2 - x1)} height={H} fill={color} />;
      })}
      {/* TX label */}
      <text x={4} y={H - 4} fontSize="8" fill="#7dc86b" fontWeight="700">TX</text>
      <text x={W - 4} y={H - 4} fontSize="8" fill="#c87c3a" fontWeight="700" textAnchor="end">RX</text>
    </svg>
  );
}

function TerrainLegend() {
  var items = [
    { color: TERRAIN_COLORS.ocean,    label: 'Ocean/Sea' },
    { color: TERRAIN_COLORS.lake,     label: 'Lake' },
    { color: TERRAIN_COLORS.mountain, label: 'Mountains' },
    { color: TERRAIN_COLORS.desert,   label: 'Desert' },
    { color: TERRAIN_COLORS.highland, label: 'Highlands' },
    { color: TERRAIN_COLORS.irrigated,label: 'Irrigated' },
    { color: TERRAIN_COLORS.land,     label: 'Land' },
  ];
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 12px', marginTop: 6 }}>
      {items.map(function(item) {
        return (
          <div key={item.label} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <div style={{ width: 12, height: 8, borderRadius: 2, background: item.color, border: '1px solid rgba(255,255,255,0.1)' }} />
            <span style={{ fontSize: '0.62rem', color: T.textMute }}>{item.label}</span>
          </div>
        );
      })}
    </div>
  );
}

// ── HOP ARC SVG ───────────────────────────────────────────────────────────────
function HopArcSVG({ hops, pts }) {
  var W = 300, H = 80, padX = 18, groundY = H - 14, arcH = 44;
  var innerW = W - 2 * padX;

  // Terrain underlay from pts
  var terrainSegs = [];
  if (pts && pts.length > 1) {
    for (var i = 0; i < pts.length - 1; i++) {
      var x1t = padX + (i / (pts.length - 1)) * innerW;
      var x2t = padX + ((i + 1) / (pts.length - 1)) * innerW;
      terrainSegs.push({ x1: x1t, x2: x2t, color: TERRAIN_COLORS[pts[i].terrain.type] || TERRAIN_COLORS.land });
    }
  }

  var arcs = [];
  for (var j = 0; j < hops; j++) {
    var ax1 = padX + (j / hops) * innerW;
    var ax2 = padX + ((j + 1) / hops) * innerW;
    arcs.push({ x1: ax1, x2: ax2, mx: (ax1 + ax2) / 2, topY: groundY - arcH });
  }

  return (
    <svg viewBox={'0 0 ' + W + ' ' + H} style={{ width: '100%', display: 'block' }}>
      {terrainSegs.map(function(s, i) {
        return <rect key={i} x={s.x1} y={groundY} width={Math.max(0.5, s.x2 - s.x1)} height={5} fill={s.color} />;
      })}
      <line x1={padX} y1={groundY} x2={W - padX} y2={groundY} stroke="#2e4422" strokeWidth="1" />
      <line x1={padX} y1={arcs[0].topY} x2={W - padX} y2={arcs[0].topY} stroke="#2e4422" strokeWidth="1" strokeDasharray="3 3" />
      <text x={W - padX - 2} y={arcs[0].topY - 4} textAnchor="end" fontSize="7" fill="#3a5030">IONOSPHERE</text>
      <circle cx={padX} cy={groundY} r="3.5" fill="#5a9e4b" />
      <text x={padX} y={groundY + 11} textAnchor="middle" fontSize="7" fill="#7dc86b">TX</text>
      <circle cx={W - padX} cy={groundY} r="3.5" fill="#7a5230" />
      <text x={W - padX} y={groundY + 11} textAnchor="middle" fontSize="7" fill="#c87c3a">RX</text>
      {arcs.map(function(arc, i) {
        var d = 'M ' + arc.x1 + ' ' + groundY + ' Q ' + arc.mx + ' ' + arc.topY + ' ' + arc.x2 + ' ' + groundY;
        return (
          <g key={i}>
            <path d={d} fill="none" stroke="#5a9e4b" strokeWidth="1.5" opacity="0.9" />
            {i > 0 && <circle cx={arc.x1} cy={groundY} r="3" fill="#0e1510" stroke="#5a9e4b" strokeWidth="1.2" />}
          </g>
        );
      })}
    </svg>
  );
}

// ── HOP DIAGRAM COMPONENT ──────────────────────────────────────────────────────
function HopDiagram({ distKm, freqMHz, lat1, lon1, lat2, lon2 }) {
  if (distKm < 500) return null;
  var terrain = pathTerrainAnalysis(lat1, lon1, lat2, lon2, 32);
  var hops    = calcHops(distKm, freqMHz, terrain);
  var distMi  = distKm * 0.621371;

  return (
    <div className="usmc-card" style={{ marginBottom: 14 }}>
      <div className="usmc-section-label">Ionosphere Hop Analysis</div>
      <div style={{ color: T.textSec, fontSize: '0.78rem', marginBottom: 10, lineHeight: 1.55 }}>
        {'Signal path: ' + distKm.toFixed(0) + ' km (' + distMi.toFixed(0) + ' mi). Ground strip shows actual terrain.'}
      </div>
      <TerrainStripSVG pts={terrain.pts} />
      <TerrainLegend />

      {hops.map(function(h, hi) {
        return (
          <div key={h.layer} style={{ marginTop: 16, paddingTop: 16, borderTop: '1px solid ' + T.border }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <div style={{ background: T.accentDim, border: '1px solid ' + T.borderHi, borderRadius: 5, padding: '3px 10px', fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.08em', color: T.accentText }}>{h.layer}</div>
              <div style={{ color: T.textMute, fontSize: '0.68rem' }}>{h.height + '  \u00b7  ' + h.note}</div>
            </div>

            <HopArcSVG hops={h.hops} pts={terrain.pts} />

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginTop: 10 }}>
              <div className="usmc-stat" style={{ padding: '7px 10px' }}>
                <div className="usmc-stat-label">Hops</div>
                <div className="usmc-stat-val">{h.hops}</div>
              </div>
              <div className="usmc-stat" style={{ padding: '7px 10px' }}>
                <div className="usmc-stat-label">Per-Hop</div>
                <div className="usmc-stat-val">{h.hopDistKm.toFixed(0) + ' km'}</div>
              </div>
              <div className="usmc-stat" style={{ padding: '7px 10px' }}>
                <div className="usmc-stat-label">Takeoff Angle</div>
                <div className="usmc-stat-val" style={{ color: T.accentText }}>{'~' + h.toa.finalDeg + '\u00b0'}</div>
                {h.toa.finalDeg !== h.toa.baseDeg && <div className="usmc-stat-sub">{'base ' + h.toa.baseDeg + '\u00b0'}</div>}
              </div>
            </div>

            {/* Angle adjustments */}
            {h.toa.adjustments.length > 0 && (
              <div style={{ marginTop: 8, background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '8px 12px' }}>
                <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 5 }}>Terrain Adjustments</div>
                {h.toa.adjustments.map(function(a, ai) {
                  return (
                    <div key={ai} style={{ fontSize: '0.73rem', color: T.textSec, paddingBottom: 4, lineHeight: 1.45 }}>
                      {a.delta !== null ? <span style={{ color: a.delta > 0 ? T.warn : '#4a8aaa', fontWeight: 700, marginRight: 6 }}>{a.delta > 0 ? '+' + a.delta + '\u00b0' : a.delta + '\u00b0'}</span> : null}
                      {a.note}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Chordal hop */}
            {h.toa.chordal && (
              <div style={{ marginTop: 8, background: '#0a1420', border: '1px solid #1a3a5a', borderRadius: 6, padding: '8px 12px' }}>
                <div style={{ color: '#4a8aaa', fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 3 }}>CHORDAL HOP POSSIBLE</div>
                <div style={{ color: T.textSec, fontSize: '0.74rem', lineHeight: 1.5 }}>High ocean fraction + this distance + frequency allows signal to stay within ionosphere between hops. Less ground-reflection loss. Effective angle reduced ~30%.</div>
              </div>
            )}

            {/* Bounce terrain */}
            {h.bounceTerrainNote && h.hops > 1 && (
              <div style={{ marginTop: 8, background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '7px 10px', color: T.textSec, fontSize: '0.74rem', lineHeight: 1.5 }}>
                {h.bounceTerrainNote}
              </div>
            )}

            {/* Bounce points */}
            {h.reflectFracs.length > 0 && (
              <div style={{ marginTop: 8, background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '8px 12px' }}>
                <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 6 }}>Ground Reflection Points</div>
                {h.reflectFracs.map(function(frac, i) {
                  var km = frac * distKm;
                  var mi = km * 0.621371;
                  var bPt = terrain.pts[Math.round(frac * (terrain.pts.length - 1))];
                  var bTerrain = bPt ? bPt.terrain : { type: 'land', name: null };
                  return (
                    <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.74rem', paddingBottom: 3 }}>
                      <span style={{ color: T.textSec }}>{'Bounce ' + (i + 1)}</span>
                      <span style={{ color: T.textBody }}>{km.toFixed(0) + ' km / ' + mi.toFixed(0) + ' mi'}</span>
                      <span style={{
                        color: bTerrain.type === 'ocean' ? '#4a8aaa' : bTerrain.type === 'mountain' ? T.warn : T.textMute,
                        fontSize: '0.67rem', fontWeight: 600
                      }}>{bTerrain.name || bTerrain.type}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

// ── ANTENNA DIRECTIVE CARD ────────────────────────────────────────────────────
function AntennaDirectiveCard({ directive }) {
  if (!directive) return null;
  var d = directive;
  return (
    <div className="usmc-card" style={{ marginBottom: 14, borderLeft: '3px solid ' + T.accentText }}>
      <div className="usmc-section-label" style={{ color: T.accentText }}>Antenna Directive</div>

      {/* Big bearing + angle */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
        <div style={{ background: T.bg, border: '1px solid ' + T.borderHi, borderRadius: 8, padding: '12px 14px', textAlign: 'center' }}>
          <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: 4 }}>Point Toward Target</div>
          <div style={{ color: T.accentText, fontWeight: 900, fontSize: '1.6rem', lineHeight: 1 }}>{d.bearing.toFixed(0) + '\u00b0'}</div>
          <div style={{ color: T.textSec, fontWeight: 700, fontSize: '0.85rem', marginTop: 3 }}>{d.cardinal + ' \u00b7 TRUE'}</div>
          {typeof d.magBearing === 'number' && (
            <div style={{ color: T.accent, fontWeight: 800, fontSize: '0.76rem', marginTop: 4, borderTop: '1px solid ' + T.border, paddingTop: 4 }}>
              {d.magBearing.toFixed(0) + '\u00b0 MAG'}
            </div>
          )}
        </div>
        <div style={{ background: T.bg, border: '1px solid ' + T.borderHi, borderRadius: 8, padding: '12px 14px', textAlign: 'center' }}>
          <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', marginBottom: 4 }}>{d.zone === 'groundwave' ? 'Antenna' : d.zone === 'nvis' ? 'Wire Height' : 'Takeoff Angle'}</div>
          <div style={{ color: T.warn, fontWeight: 900, fontSize: '1.6rem', lineHeight: 1 }}>
            {d.zone === 'groundwave' ? 'VERTICAL' : d.zone === 'nvis' ? d.nvisFt.lo + '\u2013' + d.nvisFt.hi + ' ft' : d.takeoffDeg + '\u00b0'}
          </div>
          <div style={{ color: T.textSec, fontWeight: 400, fontSize: '0.72rem', marginTop: 3 }}>
            {d.zone === 'groundwave' ? 'both ends' : d.zone === 'nvis' ? 'above ground' : 'from horizontal'}
          </div>
        </div>
      </div>

      {/* Antenna type */}
      <div style={{ background: T.surfaceHi, border: '1px solid ' + T.border, borderRadius: 6, padding: '10px 12px', marginBottom: 10 }}>
        <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 4 }}>Recommended Antenna</div>
        <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.88rem' }}>{d.antennaType}</div>
      </div>

      {/* Direction */}
      <div style={{ background: T.surfaceHi, border: '1px solid ' + T.border, borderRadius: 6, padding: '10px 12px', marginBottom: 10 }}>
        <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 4 }}>Direction</div>
        <div style={{ color: T.textBody, fontSize: '0.82rem', lineHeight: 1.55 }}>{d.whichWay}</div>
      </div>

      {/* Physical geometry */}
      <div style={{ background: T.surfaceHi, border: '1px solid ' + T.border, borderRadius: 6, padding: '10px 12px', marginBottom: 10 }}>
        <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 4 }}>Setup Geometry</div>
        <div style={{ color: T.textBody, fontSize: '0.82rem', lineHeight: 1.55 }}>{d.physGeometry}</div>
      </div>

      {/* Why this angle */}
      <div style={{ background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '10px 12px', marginBottom: 10 }}>
        <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 6 }}>Why This Angle (Terrain Math)</div>
        {d.whyAngle.split('\n').map(function(line, i) {
          return <div key={i} style={{ color: T.textSec, fontSize: '0.76rem', lineHeight: 1.5, paddingBottom: 3 }}>{line}</div>;
        })}
      </div>

      {/* Path summary */}
      <div style={{ color: T.textMute, fontSize: '0.68rem', marginTop: 4 }}>
        {'Path terrain: ' + d.pathSummary}
        {d.chordal && <span style={{ color: '#4a8aaa', marginLeft: 8, fontWeight: 700 }}>· CHORDAL HOP POSSIBLE</span>}
      </div>
    </div>
  );
}

// ── LONGWIRE GEOMETRY ──────────────────────────────────────────────────────────
// For a longwire strung horizontally at height H over length L:
//   takeoff angle = atan(H / (L/2)) in degrees  (main lobe approx)
//   max intermediate support spacing for <X ft sag under wire weight:
//     sag = (w * s^2) / (8 * T)  => s = sqrt(8*T*sag/w)  -- simplified to rule of thumb
//   In field conditions: intermediate supports every 50-100 ft to keep wire taut
// Support heights:
//   Feed end (near radio): min 15 ft (Army FM / MCRP 3-40.3C)
//   End support (far end): same height for horizontal; can be slightly lower
//   For directional gain: keep wire level ±2 ft across its length
function calcLongwireGeo(wireLenMeters, feedHeightFt) {
  var wireLenFt = wireLenMeters * 3.28084;
  var feedHeightM = feedHeightFt / 3.28084;
  // Takeoff angle — main radiation lobe (broadside to wire axis, elevation)
  // For horizontal wire at height H, main lobe elevation = arcsin(lambda/2H) -- simplified
  // More practical: low-angle broadside. Use atan(H / half-wire-length) for end-fire
  var takeoffDeg = Math.atan2(feedHeightM, wireLenMeters / 2) * 180 / Math.PI;
  // Intermediate supports: every ~75 ft (23 m) is field-practical
  var supportSpacingFt = 75;
  var numIntermediate = Math.max(0, Math.floor(wireLenFt / supportSpacingFt) - 1);
  // Each intermediate support same height as feed end
  return {
    wireLenFt: wireLenFt,
    feedHeightFt: feedHeightFt,
    feedHeightM: feedHeightM,
    endHeightFt: feedHeightFt, // keep level
    endHeightM: feedHeightM,
    takeoffDeg: takeoffDeg,
    supportSpacingFt: supportSpacingFt,
    supportSpacingM: supportSpacingFt / 3.28084,
    numIntermediate: numIntermediate,
    totalSupports: numIntermediate + 2,
  };
}

// ── LONGWIRE GEO COMPONENT ─────────────────────────────────────────────────────
function LongwireGeoCalc({ wireLenMeters }) {
  var wireLenFt = wireLenMeters * 3.28084;
  var minFeedFt = 15;
  var recFeedFt = Math.min(30, Math.max(15, Math.round(wireLenFt / 20)));
  var [feedFtStr, setFeedFtStr] = useState(String(recFeedFt));
  var feedFt = parseFloat(feedFtStr);
  var valid = !isNaN(feedFt) && feedFt >= 8 && feedFt <= 60;
  var geo = valid ? calcLongwireGeo(wireLenMeters, feedFt) : null;

  var cellStyle = { background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '9px 11px' };

  var statusColor = valid
    ? (feedFt < 15 ? T.warn : T.accentText)
    : T.textMute;
  var statusMsg = !valid
    ? 'Enter height 8–60 ft'
    : feedFt < 15
      ? 'WARNING: Below 15 ft minimum. Low gain, increased interference risk.'
      : 'GOOD — wire at ' + feedFt + ' ft clears terrain. Takeoff angle ≈' + geo.takeoffDeg.toFixed(1) + '°.';

  return (
    <div style={{ borderTop: '1px solid ' + T.border, padding: '16px 18px 18px', background: T.bg }}>
      <div style={{ fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: T.textMute, marginBottom: 12 }}>
        Wire Support Geometry
      </div>

      <div style={{ marginBottom: 12 }}>
        <div style={{ color: T.textSec, fontSize: '0.7rem', fontWeight: 600, letterSpacing: '0.08em', marginBottom: 6, textTransform: 'uppercase' }}>
          Feed-End Support Height (ft)
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input
            type="number" min="8" max="60"
            value={feedFtStr}
            onChange={function(e) { setFeedFtStr(e.target.value); }}
            className="usmc-input"
            style={{ maxWidth: 110 }}
            placeholder={String(recFeedFt)}
          />
          {valid && <div style={{ color: T.textSec, fontSize: '0.78rem' }}>{'= ' + geo.feedHeightM.toFixed(2) + ' m'}</div>}
        </div>
        <div style={{ fontSize: '0.7rem', marginTop: 5, color: statusColor, lineHeight: 1.5 }}>{statusMsg}</div>
      </div>

      {geo && (
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
            <div style={cellStyle}>
              <div style={{ color: T.textMute, fontSize: '0.6rem', fontWeight: 600, letterSpacing: '0.1em', marginBottom: 4, textTransform: 'uppercase' }}>Feed-End Height</div>
              <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.95rem' }}>{geo.feedHeightFt.toFixed(0) + ' ft'}</div>
              <div style={{ color: T.textSec, fontSize: '0.78rem', marginTop: 2 }}>{geo.feedHeightM.toFixed(2) + ' m'}</div>
            </div>
            <div style={cellStyle}>
              <div style={{ color: T.textMute, fontSize: '0.6rem', fontWeight: 600, letterSpacing: '0.1em', marginBottom: 4, textTransform: 'uppercase' }}>End Support Height</div>
              <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.95rem' }}>{geo.endHeightFt.toFixed(0) + ' ft'}</div>
              <div style={{ color: T.textSec, fontSize: '0.78rem', marginTop: 2 }}>{geo.endHeightM.toFixed(2) + ' m (match feed)'}</div>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
            <div style={cellStyle}>
              <div style={{ color: T.textMute, fontSize: '0.6rem', fontWeight: 600, letterSpacing: '0.1em', marginBottom: 4, textTransform: 'uppercase' }}>Takeoff Angle</div>
              <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.95rem' }}>{'~' + geo.takeoffDeg.toFixed(1) + '°'}</div>
              <div style={{ color: T.textSec, fontSize: '0.78rem', marginTop: 2 }}>elevation above horizon</div>
            </div>
            <div style={cellStyle}>
              <div style={{ color: T.textMute, fontSize: '0.6rem', fontWeight: 600, letterSpacing: '0.1em', marginBottom: 4, textTransform: 'uppercase' }}>Total Supports Needed</div>
              <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.95rem' }}>{geo.totalSupports}</div>
              <div style={{ color: T.textSec, fontSize: '0.78rem', marginTop: 2 }}>feed + end + {geo.numIntermediate} intermediate</div>
            </div>
          </div>
          <div style={cellStyle}>
            <div style={{ color: T.textMute, fontSize: '0.6rem', fontWeight: 600, letterSpacing: '0.1em', marginBottom: 4, textTransform: 'uppercase' }}>Intermediate Support Spacing</div>
            <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.95rem' }}>{geo.supportSpacingFt + ' ft'}</div>
            <div style={{ color: T.textSec, fontSize: '0.78rem', marginTop: 2 }}>{geo.supportSpacingM.toFixed(1) + ' m  ·  same height as feed end  ·  keep wire level'}</div>
          </div>
        </div>
      )}
    </div>
  );
}

// ── ANTENNA RECOMMENDATIONS ────────────────────────────────────────────────────

function getAntennaRecommendations(distKm, freqMHz, vf, terrain) {
  var zone = propagationZone(distKm, terrain, freqMHz);
  // A ridge between the stations puts the far end in dead space for ground
  // wave. NVIS goes over it, so the mode is chosen by the rock as well as the
  // distance — not by distance alone.
  var mask = terrainMaskAdvice(distKm, terrain);
  if (mask && zone === 'groundwave') zone = 'nvis';
  // Use the caller's effective velocity factor so the cut lengths quoted in
  // build steps match the wire-length tables shown on the same card.
  var wl = wavelength(freqMHz, vf === undefined ? 1 : vf);
  var qwFt = (wl / 4) * 3.28084;
  var qwM = wl / 4;
  var hwFt = (wl / 2) * 3.28084;

  var zoneNames = {
    groundwave: 'GROUND WAVE (short range)',
    nvis: 'NVIS (up to 500 km)',
    singlehop: 'SINGLE-HOP SKYWAVE (500-2000 km)',
    mediumdx: 'MEDIUM DX (2000-4000 km)',
    longdx: 'LONG DX (4000+ km)',
  };

  var zoneNotes = {
    groundwave: 'Signal travels along the earth surface. Use 2-10 MHz; lower goes farther. Vertical antennas at BOTH ends.',
    nvis: 'Signal goes nearly straight up, bounces off ionosphere. Use 2-10 MHz (lower at night). Horizontal wire at both ends, 0.1-0.25 wavelength above ground.',
    singlehop: 'Signal bounces off the F-layer once: steep (about 50 degrees) near 500 km, shallow (about 15) near 2000. Shorter shots need lower frequencies \u2014 use the Frequency Check for this path, not a rule of thumb.',
    mediumdx: 'Need lower takeoff angles (10-20 deg). Use 14-21 MHz during day. NVIS will NOT reach this distance.',
    longdx: 'Need very low takeoff angles (3-10 deg) and multi-hop. Use 14-28 MHz day, 7-14 MHz night.',
  };

  var nv = nvisHeightFt(freqMHz);

  var allAntennas = {
    // The fallback when one end has no whip or mast (v1.69). A wire radiates
    // vertical polarization off its ENDS: NEC2 puts it 3-7 dB behind a whip
    // that way on land, and effectively deaf broadside.
    gw_wire: {
      name: 'WIRE, POINTED AT THEM (FALLBACK)',
      imageKey: 'dipole',
      noImage: true,
      isGwWire: true,
      description: 'No whip? An ordinary half-wave dipole can still work a ground-wave shot if its END points at the other station.',
      pros: 'Uses wire you already have. A few dB behind a whip on land when pointed end-on.',
      cons: 'Works off the ends only. Turned broadside it cannot hear a whip. Poor choice over water.',
      angleNote: 'Point the END of the wire at the target. This is the opposite of a normal skywave dipole.',
      height: hwFt.toFixed(1) + ' ft (' + (wl / 2).toFixed(2) + ' m) total — each element ' + qwFt.toFixed(1) + ' ft, as high as you can get it',
      buildSteps: [
        'Cut two elements each ' + qwFt.toFixed(1) + ' ft. Total wire = ' + hwFt.toFixed(1) + ' ft.',
        'Connect to a center SO-239 feed point.',
        'Run the wire in line with the target bearing, so one END points at the other station.',
        'Get it as high as your supports allow.',
        'Run coax down from the center to the radio. Tune ATU if SWR > 2:1.',
      ],
    },
    invertedv: {
      name: 'INVERTED-V DIPOLE',
      imageKey: 'invertedv',
      description: 'Center-fed dipole with legs sloping down at ~45 deg from a single center support. Compact, easy to erect with one mast or tree.',
      pros: 'Easy single-support setup. Good all-around radiation. Works well for skywave.',
      cons: 'Requires a center support (height computed below for your path). Reduced bandwidth vs flat dipole.',
      angleNote: 'Legs slope ~45 deg from apex. Signal radiates upward and outward from both sides.',
      height: qwFt.toFixed(1) + ' ft (' + qwM.toFixed(2) + ' m) per leg — center support height computed per path',
      buildSteps: [
        'Cut two wire legs each ' + qwFt.toFixed(1) + ' ft long. Use copper or steel wire.',
        'Connect both legs to center SO-239 feed point. Attach balun if available.',
        'Run coax from feed point down mast to Harris radio.',
        'Raise center support (tree, mast, or pole) to the apex height shown in the Optimal Apex Height box above.',
        'Stake both leg ends to ground using insulators. Aim legs away from each other.',
        'Trim legs for best SWR. Check with radio before transmitting.',
      ],
    },
    dipole: {
      name: 'HALF-WAVE DIPOLE',
      imageKey: 'dipole',
      description: 'Classic horizontal wire dipole suspended between two supports. Each element is 1/4 wavelength. Fed at center with coax via balun.',
      pros: 'Simple construction. Predictable broadside radiation. Good for fixed stations.',
      cons: 'Requires two support points. Needs balun for best performance.',
      angleNote: 'Radiates broadside (perpendicular to wire). Orient wire 90 deg from target.',
      height: hwFt.toFixed(1) + ' ft (' + (wl / 2).toFixed(2) + ' m) total — each element ' + qwFt.toFixed(1) + ' ft',
      buildSteps: [
        'Cut two elements each ' + qwFt.toFixed(1) + ' ft. Total wire = ' + hwFt.toFixed(1) + ' ft.',
        'Connect to center SO-239 feed point. Use 1:1 balun to reduce feed line radiation.',
        'String wire between two trees or poles at equal height.',
        'Run coax down from center feed to Harris radio.',
        'Add end insulators to prevent detuning from supports.',
        'Orient the dipole wire 90 degrees toward your target for best signal.',
      ],
    },
    sloper: {
      name: 'SLOPER (SLANT DIPOLE)',
      imageKey: 'sloper',
      description: '1/2-wave wire fed at top of a high support, sloping down at 30-45 deg toward target. Low takeoff angle favors DX.',
      pros: 'Low radiation angle for DX. One high support only. Directional toward low end.',
      cons: 'Needs tall support (≥¼ λ = ' + qwFt.toFixed(0) + ' ft). Directional — aim low end at target.',
      angleNote: 'Wire slopes 30-45 deg. Low end points toward target. Low-angle radiation pattern.',
      height: hwFt.toFixed(1) + ' ft (' + (wl / 2).toFixed(2) + ' m) wire — high end ≥¼ λ ≈ ' + qwFt.toFixed(0) + ' ft (higher is better), aim toward target',
      buildSteps: [
        'Cut wire to ' + hwFt.toFixed(1) + ' ft total.',
        'Attach SO-239 feed point at top of tree or mast — at least ¼ λ up (' + qwFt.toFixed(0) + ' ft); higher gives a lower takeoff angle.',
        'Run coax down the mast to Harris radio at base.',
        'Slope wire at 30-45 deg toward target bearing.',
        'Stake low end with end insulator.',
        'Aim the low end of the wire toward target. Low end = beam direction.',
      ],
    },
    nvis_dipole: {
      name: 'NVIS DIPOLE',
      imageKey: 'nvis_dipole',
      description: 'Horizontal dipole hung low for its wavelength (' + nv.lo + '-' + nv.hi + ' ft at this frequency). Signal shoots straight up, bounces off ionosphere for regional coverage 50-500 km.',
      pros: 'Excellent regional coverage 50-500 km. Hard to DF. Simple build.',
      cons: 'Useless beyond 500 km. Raised past a quarter wave it stops firing straight up.',
      angleNote: 'Hang it ' + nv.lo + '-' + nv.hi + ' ft up (0.1-0.25 wavelength). Signal radiates STRAIGHT UP (NVIS). Lower still works but wastes power in the ground.',
      height: hwFt.toFixed(1) + ' ft (' + (wl / 2).toFixed(2) + ' m) total — hung ' + nv.lo + '-' + nv.hi + ' ft above ground',
      buildSteps: [
        'Cut two elements each ' + qwFt.toFixed(1) + ' ft.',
        'Connect to SO-239 center feed. No balun required for NVIS.',
        'Hang the wire between two supports ' + nv.lo + ' to ' + nv.hi + ' ft up. No higher. If you cannot reach ' + nv.lo + ' ft, go as high as you can.',
        'Run coax horizontally from center to Harris radio.',
        'Orient wire in any direction — NVIS is omnidirectional.',
        'Use 2-10 MHz. Lower freq at night. Confirm ionosphere supports NVIS before transmitting.',
      ],
    },
    nvis_invertedv: {
      name: 'NVIS INVERTED-V',
      imageKey: 'nvis_invertedv',
      description: 'Low inverted-V variant for NVIS. Center raised slightly, legs slope to ground stakes. Keeps wire low enough for vertical radiation.',
      pros: 'Single center support. Compact footprint. Good NVIS performance.',
      cons: 'Slightly weaker straight up than a flat wire at the same height. Raised past a quarter wave it stops firing straight up.',
      angleNote: 'Center height ' + nv.lo + '-' + nv.hi + ' ft. Legs slope toward the ground. Signal radiates upward for ionosphere bounce.',
      height: qwFt.toFixed(1) + ' ft per leg — center ' + nv.lo + '-' + nv.hi + ' ft up',
      buildSteps: [
        'Cut two legs each ' + qwFt.toFixed(1) + ' ft.',
        'Connect to SO-239 center feed point.',
        'Raise the center support to ' + nv.lo + '-' + nv.hi + ' ft (0.1-0.25 wavelength). No higher.',
        'Stake both legs to ground with insulators.',
        'Run coax from center feed to Harris radio.',
        'Use 2-10 MHz. Confirm target is within 500 km for NVIS to work.',
      ],
    },
    efhw: {
      name: 'END-FED HALF WAVE (EFHW)',
      imageKey: 'efhw',
      description: 'Single wire half-wavelength antenna fed at one end via 49:1 UNUN impedance transformer. No balun. Can be configured as sloper, inverted-L, or horizontal.',
      pros: 'Single feed point. No balun. Flexible deployment (sloper, L, horizontal). No counterpoise needed.',
      cons: 'Requires 49:1 UNUN. High impedance at feed — sensitive to routing.',
      angleNote: 'Deploy as inverted-L (up then out) or sloper toward target. UNUN at base, coax to radio.',
      height: hwFt.toFixed(1) + ' ft (' + (wl / 2).toFixed(2) + ' m) total wire — 49:1 UNUN at feed end',
      buildSteps: [
        'Cut wire to ' + hwFt.toFixed(1) + ' ft.',
        'Attach 49:1 UNUN transformer at one end (feed end).',
        'Run coax from UNUN to Harris radio.',
        'Deploy wire as inverted-L: run up tree/mast then horizontally, or as sloper toward target.',
        'Add end insulator at far end. No ground radials required.',
        'Tune with ATU if available. Use 3-30 MHz.',
      ],
    },
    vertical: {
      name: 'QUARTER-WAVE VERTICAL',
      imageKey: 'vertical',
      description: 'Vertical radiating element 1/4 wave tall with 4 ground radials. Omnidirectional.' + (zone === 'groundwave'
        ? ' On a ground-wave shot this is the antenna to have, at both ends. The radio\u2019s own whip is a short version of it.'
        : ' Low-angle radiation for DX.'),
      pros: zone === 'groundwave' ? 'Omnidirectional. Feeds the ground wave, which horizontal wires do not.' : 'Omnidirectional. Low takeoff angle. Good for DX when elevation is limited.',
      cons: 'Requires 4 ground radials. Vertical orientation — visible and tall.',
      angleNote: 'Radiates omnidirectionally at low angle. Ground radials are critical — no radials = poor performance.',
      height: qwFt.toFixed(1) + ' ft (' + qwM.toFixed(2) + ' m) vertical element + 4 radials each ' + qwFt.toFixed(1) + ' ft',
      buildSteps: [
        'Cut vertical element to ' + qwFt.toFixed(1) + ' ft.',
        'Cut 4 radials each ' + qwFt.toFixed(1) + ' ft. Lay flat on ground, 90 deg apart.',
        'Connect vertical element and radials to SO-239 feed at base.',
        'Run coax to Harris radio.',
        'Keep vertical element straight up — use guy wires if needed.',
        'Radials are critical. At minimum, use 2 radials. 4 is optimal.',
      ],
    },
    longwire: {
      name: 'LONG WIRE',
      imageKey: 'longwire',
      description: 'Single wire 1–2+ wavelengths long, fed at one end via ATU. Strung horizontally between supports aimed at target. Low takeoff angle for DX.',
      pros: 'High directional gain toward target. Excellent for DX and multi-hop. Uses available trees and terrain.',
      cons: 'Requires ATU. Wire up to 300 ft. Multiple supports needed. Must be aimed at target bearing.',
      angleNote: 'Aim wire directly at target bearing. ATU at feed end (near radio). Support heights determine takeoff angle. Use geometry planner below.',
      height: 'Wire 1–2 full wavelengths: ' + (wl * 3.28084).toFixed(0) + '–' + (wl * 2 * 3.28084).toFixed(0) + ' ft (' + wl.toFixed(2) + '–' + (wl * 2).toFixed(2) + ' m)',
      buildSteps: [
        'Cut wire to at least 1 full wavelength: ' + (wl * 3.28084).toFixed(0) + ' ft (' + wl.toFixed(1) + ' m). Two wavelengths preferred: ' + (wl * 2 * 3.28084).toFixed(0) + ' ft.',
        'Set up feed-end support (tree, mast) — minimum 15 ft, 25–30 ft preferred. Connect ATU at base of this support.',
        'Run wire from ATU up to feed-end support, then horizontally toward target bearing.',
        'Place intermediate supports every ~75 ft (23 m) at the same height as the feed end. Keep wire level.',
        'Set far-end support at same height as feed end. Stake wire with end insulator.',
        'Optional: connect 300–600 ohm resistor from far end to ground to make antenna unidirectional.',
        'Connect coax from ATU to Harris radio. Tune ATU for minimum SWR before transmitting.',
      ],
    },
    delta_loop: {
      name: 'DELTA LOOP (FULL WAVE)',
      imageKey: 'delta_loop',
      // Full-wave loop: total perimeter = 1 wavelength × 1.005 (loop correction factor)
      // Each side of equilateral triangle = perimeter / 3
      description: 'Closed full-wave loop in equilateral triangle shape. Apex up = horizontal polarization, low takeoff (DX). Apex down = vertical pol, even lower angle. Quiet on receive — rejects local QRM well.',
      pros: 'Very low noise (closed loop rejects local interference). Wide bandwidth. Bidirectional. Good for both DX and NVIS depending on orientation. Forgiving of geometry.',
      cons: 'Three support points needed. Total wire is more than dipole. Slightly tricky to feed (75-ohm match or 4:1 balun + 50 ohm coax).',
      angleNote: 'Apex up + corner-fed = horizontal polarization, low takeoff for DX. Apex up + side-fed = vertical pol. Apex down = strong NVIS performance. Each side = 1/3 of full wavelength × 1.005 loop factor.',
      // Equilateral triangle: apex sits side × sin(60°) above the bottom corners
      height: 'Apex ≈ ' + (wl * 1.005 / 3 * Math.sin(Math.PI / 3) * 3.28084 + 5).toFixed(0) + '–' + (wl * 1.005 / 3 * Math.sin(Math.PI / 3) * 3.28084 + 10).toFixed(0) + ' ft (corners at 5–10 ft), base ' + (wl * 1.005 / 3 * 3.28084).toFixed(0) + ' ft per side · total wire ' + (wl * 1.005 * 3.28084).toFixed(0) + ' ft',
      buildSteps: [
        'Cut total wire = perimeter of full-wave loop: ' + (wl * 1.005 * 3.28084).toFixed(1) + ' ft (' + (wl * 1.005).toFixed(2) + ' m). This is the full wavelength × 1.005 loop correction.',
        'Each side of the equilateral triangle = ' + (wl * 1.005 / 3 * 3.28084).toFixed(1) + ' ft (' + (wl * 1.005 / 3).toFixed(2) + ' m).',
        'Choose orientation: APEX UP (most common, one support) or APEX DOWN (two supports). The feed point below sets the polarization.',
        'Hoist apex point to ≈' + (wl * 1.005 / 3 * Math.sin(Math.PI / 3) * 3.28084 + 5).toFixed(0) + '–' + (wl * 1.005 / 3 * Math.sin(Math.PI / 3) * 3.28084 + 10).toFixed(0) + ' ft (side length × sin 60° above the bottom corners) using a single tall support (tree, mast).',
        'Anchor the two bottom corners to ground stakes spaced ' + (wl * 1.005 / 3 * 3.28084).toFixed(1) + ' ft apart, each ~5–10 ft above ground.',
        'Form the triangle. Use insulators at all 3 corners.',
        'Feed point options (apex up): middle of the bottom side = horizontal polarization, fires upward, good for NVIS. A bottom corner = mostly vertical polarization, lower angle, good for DX.',
        'Use 4:1 balun (loop impedance ~120 ohms) → 50 ohm coax. Or use 75-ohm coax direct with 1:1 choke balun.',
        'Connect coax from balun to Harris radio. Tune ATU if SWR > 2:1.',
      ],
    },
  };

  var zoneAntennas = {
    groundwave: ['vertical', 'gw_wire'],
    nvis: ['nvis_dipole', 'nvis_invertedv', 'delta_loop'],
    singlehop: ['invertedv', 'dipole', 'sloper', 'efhw', 'delta_loop'],
    mediumdx: ['sloper', 'efhw', 'longwire', 'delta_loop'],
    longdx: ['longwire', 'vertical', 'efhw', 'delta_loop'],
  };

  var keys = zoneAntennas[zone] || [];
  var antennas = keys.map(function(k) { return allAntennas[k]; });

  return {
    zone: zone,
    zoneName: zoneNames[zone],
    propagationNote: zoneNotes[zone],
    antennas: antennas,
  };
}

// ── PWA HOOK ───────────────────────────────────────────────────────────────────
function usePWA() {
  var [deferredPrompt, setDeferredPrompt] = useState(null);
  // The Android and Windows apps ARE installed — no install prompt, no INSTALL chip.
  var [isInstalled, setIsInstalled] = useState(isInstalledApp);
  var isIOS = /iphone|ipad|ipod/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');
  var isAndroid = /android/i.test(typeof navigator !== 'undefined' ? navigator.userAgent : '');

  useEffect(function() {
    function handler(e) { e.preventDefault(); setDeferredPrompt(e); }
    window.addEventListener('beforeinstallprompt', handler);
    if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) setIsInstalled(true);
    return function() { window.removeEventListener('beforeinstallprompt', handler); };
  }, []);

  function install() {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      // userChoice resolves on BOTH outcomes. This used to mark the app
      // installed when the user dismissed the prompt, hiding the install card
      // after a "no".
      deferredPrompt.userChoice.then(function(choice) {
        setDeferredPrompt(null);
        if (choice && choice.outcome === 'accepted') setIsInstalled(true);
      });
    }
  }

  return { isIOS: isIOS, isAndroid: isAndroid, deferredPrompt: deferredPrompt, isInstalled: isInstalled, install: install };
}




// USMCStyleInjector now lives in theme.js (imported above).

// ── INSTALL BANNER ─────────────────────────────────────────────────────────────
// Always-visible install card (unless app is already installed). Tries the
// native browser install prompt first, falls back to clear instructions when
// the browser won't auto-prompt (already-dismissed prompts, Firefox, etc.)
function InstallBanner({ pwa }) {
  var [showInstructions, setShowInstructions] = useState(false);

  if (pwa.isInstalled) return null;

  // Detect platform / browser to give the right instructions
  var ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  // iPadOS 13+ reports a desktop-Safari 'Macintosh' UA, so /ipad/ misses it
  // and the operator got Mac 'File > Add to Dock' steps that do not exist
  // on iPad (Iris #14). A Mac UA with a touchscreen is an iPad.
  var isIpadOS = /Macintosh/i.test(ua) && typeof navigator !== 'undefined'
    && navigator.maxTouchPoints > 1;
  var isIOS = /iphone|ipad|ipod/i.test(ua) || isIpadOS;
  var isAndroid = /android/i.test(ua);
  var isMobile = isIOS || isAndroid || /Mobi/i.test(ua);
  var isFirefox = /firefox/i.test(ua);
  var isSafari = /safari/i.test(ua) && !/chrome|chromium|edg/i.test(ua);
  var isChromeOrEdge = /chrome|chromium|edg/i.test(ua) && !isFirefox;
  var isDesktop = !isMobile;

  // Click handler: try native prompt, fall back to instructions
  function handleInstallClick() {
    if (pwa.deferredPrompt) {
      pwa.install();
    } else {
      setShowInstructions(true);
    }
  }

  // Build the right "how to install" text for this user's situation
  function instructionsFor() {
    if (isIOS) {
      return [
        'Tap the Share button at the bottom of Safari (square with up arrow)',
        'Scroll down in the share menu',
        'Tap "Add to Home Screen"',
        'Tap "Add" in the top right'
      ];
    }
    if (isAndroid && isChromeOrEdge) {
      return [
        'Tap the three-dot menu in the top right of Chrome',
        'Tap "Install app" or "Add to Home Screen"',
        'Confirm install'
      ];
    }
    if (isAndroid && isFirefox) {
      return [
        'Tap the three-dot menu in Firefox',
        'Tap "Install" or "Add to Home Screen"'
      ];
    }
    if (isDesktop && isChromeOrEdge) {
      return [
        'Look at the right end of your address bar (next to the bookmark star)',
        'Click the install icon — it looks like a small monitor with a down arrow',
        'Click "Install" in the popup',
        'OR: click the three-dot menu (top right) → "Install HF Field Antenna..."'
      ];
    }
    if (isDesktop && isFirefox) {
      return [
        'Firefox does not support PWA install on desktop',
        'Open this page in Chrome or Edge instead',
        'Or use the bookmark — Firefox can still run the app, just not install it'
      ];
    }
    if (isDesktop && isSafari) {
      return [
        'On Safari for Mac: File menu → "Add to Dock"',
        'The app installs as a real Mac app',
        'Or use Chrome/Edge for a more standard install'
      ];
    }
    return [
      'Use your browser menu to find "Install app" or "Add to Home Screen"',
      'If your browser does not support this, try Chrome or Edge'
    ];
  }

  var instructions = instructionsFor();
  var icon = isMobile ? '\uD83D\uDCF1' : '\uD83D\uDCBB'; // phone or laptop emoji
  var titleText = isMobile ? 'INSTALL ON YOUR PHONE' : 'INSTALL ON DESKTOP';
  var subText = isMobile
    ? 'Get a real app icon. Works offline in the field. No app store needed.'
    : 'Get a real desktop app icon. Works offline. Opens in its own window.';

  return (
    <div style={{ marginBottom: 16, background: T.surface, border: '2px solid ' + T.accent, borderRadius: 10, padding: '14px 16px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
        <div style={{ fontSize: '1.6rem', flexShrink: 0 }}>{icon}</div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.86rem', letterSpacing: '0.04em', marginBottom: 2 }}>{titleText}</div>
          <div style={{ color: T.textSec, fontSize: '0.74rem', lineHeight: 1.4 }}>{subText}</div>
        </div>
        <button onClick={handleInstallClick} style={{ background: T.accent, color: '#fff', border: 'none', borderRadius: 6, padding: '10px 18px', fontWeight: 700, fontSize: '0.78rem', letterSpacing: '0.08em', cursor: 'pointer', flexShrink: 0 }}>
          INSTALL
        </button>
      </div>

      {showInstructions && (
        <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid ' + T.border }}>

          {/* Visual arrow callout for desktop Chrome/Edge — the most common case */}
          {isDesktop && isChromeOrEdge && (
            <div style={{ background: '#0d1409', border: '1px solid ' + T.accent, borderRadius: 8, padding: '12px 14px', marginBottom: 14 }}>
              <div style={{ color: T.accentText, fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 8 }}>
                LOOK AT YOUR ADDRESS BAR
              </div>
              <div style={{ color: T.textBody, fontSize: '0.78rem', lineHeight: 1.5, marginBottom: 10 }}>
                Find the install icon at the right end of the address bar (next to the bookmark star). It looks like a small monitor with a down arrow:
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', background: '#000', border: '1px solid ' + T.borderHi, borderRadius: 6 }}>
                <div style={{ flex: 1, fontFamily: 'monospace', color: '#aab', fontSize: '0.74rem', overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis' }}>
                  tzeke000.github.io/hfcal/
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <div style={{ color: T.accentText, fontSize: '1.4rem', fontWeight: 700, animation: 'usmcArrowPulse 1.5s ease-in-out infinite' }}>{'\u2192'}</div>
                  <div style={{ width: 26, height: 26, borderRadius: 4, border: '2px solid ' + T.accentText, display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#1a2410' }}>
                    <span style={{ fontSize: '1rem' }}>{'\u2B73'}</span>
                  </div>
                  <div style={{ color: T.textMute, fontSize: '0.68rem' }}>{'\u2606'}</div>
                </div>
              </div>
              <div style={{ color: T.textMute, fontSize: '0.7rem', marginTop: 10, fontStyle: 'italic' }}>
                Click that icon → click "Install" in the popup.
              </div>
              <div style={{ color: T.textMute, fontSize: '0.7rem', marginTop: 4, fontStyle: 'italic' }}>
                Don't see the icon? Try the three-dot menu (top right) → look for "Install HF Field Antenna...".
              </div>
            </div>
          )}

          {/* Windows .exe download alternative for desktop users */}
          {isDesktop && (
            <div style={{ background: '#0d1409', border: '1px solid ' + T.borderHi, borderRadius: 8, padding: '12px 14px', marginBottom: 14 }}>
              <div style={{ color: T.accentText, fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 6 }}>
                OR DOWNLOAD THE WINDOWS INSTALLER
              </div>
              <div style={{ color: T.textBody, fontSize: '0.76rem', lineHeight: 1.5, marginBottom: 8 }}>
                Get a real <code style={{ background: '#000', padding: '1px 5px', borderRadius: 3, fontFamily: 'monospace', fontSize: '0.75rem' }}>.exe</code> installer that installs HF Field Antenna as a standalone Windows app. No browser needed after install.
              </div>
              <a href={WINDOWS_DOWNLOAD_URL} target="_blank" rel="noopener" style={{ display: 'inline-block', background: T.accent, color: '#fff', textDecoration: 'none', padding: '8px 14px', borderRadius: 5, fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.06em' }}>
                DOWNLOAD .EXE FROM GITHUB
              </a>
              <div style={{ color: T.textMute, fontSize: '0.66rem', marginTop: 8, fontStyle: 'italic' }}>
                Heads-up: the installer is unsigned. Windows may show "Windows protected your PC" — click "More info" → "Run anyway".
              </div>
            </div>
          )}

          {/* Numbered fallback instructions, always shown */}
          <div style={{ color: T.accentText, fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 8 }}>
            STEP-BY-STEP
          </div>
          <ol style={{ margin: 0, paddingLeft: 20, color: T.textBody, fontSize: '0.78rem', lineHeight: 1.6 }}>
            {instructions.map(function(step, i) {
              return <li key={i} style={{ marginBottom: 4 }}>{step}</li>;
            })}
          </ol>
          <div style={{ marginTop: 10, color: T.textMute, fontSize: '0.68rem', fontStyle: 'italic' }}>
            Already installed? You can close this and just launch the app from your {isMobile ? 'home screen' : 'Start menu / Dock'}.
          </div>
          <button onClick={function() { setShowInstructions(false); }} style={{ marginTop: 10, background: 'transparent', color: T.textMute, border: '1px solid ' + T.border, borderRadius: 4, padding: '4px 10px', fontSize: '0.68rem', cursor: 'pointer' }}>
            HIDE
          </button>
        </div>
      )}
    </div>
  );
}

// ── ABOUT / ATTRIBUTION BANNER ────────────────────────────────────────────────
// Always-visible attribution card. Expandable to show full credits and license.
// True when semver string `remote` is newer than `local` (major.minor.patch).
function isNewerVersion(remote, local) {
  var r = String(remote).split('.').map(function(x) { return parseInt(x, 10) || 0; });
  var l = String(local).split('.').map(function(x) { return parseInt(x, 10) || 0; });
  for (var i = 0; i < 3; i++) {
    if ((r[i] || 0) > (l[i] || 0)) return true;
    if ((r[i] || 0) < (l[i] || 0)) return false;
  }
  return false;
}

// Whether automatic field reports are live. The About screen's network-
// footprint statement adds the fourth fetch ONLY when it can actually happen
// — the statement is "in full", and an inert feature is not a fetch.
var AUTO_REPORTS_LIVE = isAutoReportConfigured(getAutoReportConfig());
// The optional user list (v1.66) — disclosed only once it is live.
var ROSTER_LIVE = isRosterConfigured();

// ── EMBED-HOST ALLOWLIST ──────────────────────────────────────────────────────
// Origins the OPERATOR has approved to read data over the postMessage bridge.
// The cross-origin-frame refusal killed the drive-by iframe, but a popup
// variant survived it: a hostile page window.open()s the app with ?embed=1 —
// the popup is top-level, so the framing check passes — and postMessages
// getInputs from the opener (Iris round 2, B2). The parameter is attacker-
// supplied, so the only party who can authorize a cross-origin host is the
// operator, on screen. Same-origin senders need no approval: they already run
// our code.
var EMBED_ALLOW_KEY = 'hfcalc_embed_allow_v1';
// Denials persist too (Iris R3-2): a DENY that only dismissed the card let a
// hostile popup re-ask in a loop — prompt fatigue is a real path to a
// mistaken ALLOW when the card sits at the top of the app. An origin denied
// once stays denied (and never re-raises the card) until the hfcalc_ wipe.
var EMBED_DENY_KEY = 'hfcalc_embed_deny_v1';
function loadOriginList(key) {
  try {
    var a = JSON.parse(localStorage.getItem(key) || '[]');
    return Array.isArray(a) ? a.filter(function(s) { return typeof s === 'string'; }) : [];
  } catch (e) { return []; }
}
function addOriginTo(key, origin) {
  try {
    var list = loadOriginList(key);
    if (list.indexOf(origin) === -1) localStorage.setItem(key, JSON.stringify(list.concat(origin)));
  } catch (e) { /* ignore */ }
}
function loadEmbedAllow() { return loadOriginList(EMBED_ALLOW_KEY); }

// ── UPDATE BANNER ─────────────────────────────────────────────────────────────
// Checks the server's version.json (emitted at build time) against the
// version baked into this bundle. If the server is ahead, shows an alert at
// the top with a one-tap update plus DAGR-style manual steps. Offline or
// same-version → renders nothing; never interferes with field use.
var NATIVE_APP = isInstalledApp();

function UpdateBanner() {
  var [remoteVer, setRemoteVer] = useState(null);
  var [stepsOpen, setStepsOpen] = useState(false);
  var [busy, setBusy] = useState(false);
  var [offline, setOffline] = useState(false);

  useEffect(function() {
    var cancelled = false;
    function check() {
      try {
        // Inside the Android app the local version.json is the APK's own copy
        // and can never be newer — ask the website what is current instead.
        fetch((NATIVE_APP ? SITE_URL : import.meta.env.BASE_URL) + 'version.json?t=' + Date.now(), { cache: 'no-store' })
          .then(function(r) { return r.ok ? r.json() : null; })
          .then(function(j) { if (!cancelled && j && j.version) setRemoteVer(String(j.version)); })
          .catch(function() { /* offline — stay quiet */ });
      } catch (e) { /* no fetch available — stay quiet */ }
    }
    check();
    function onVis() { if (document.visibilityState === 'visible') check(); }
    document.addEventListener('visibilitychange', onVis);
    return function() { cancelled = true; document.removeEventListener('visibilitychange', onVis); };
  }, []);

  if (!remoteVer || !isNewerVersion(remoteVer, APP_VERSION)) return null;

  // An installed app (Android APK, Windows .exe) updates by installing the
  // new version. The web update (clear the stored copy, reload) would only
  // reload the same installed files.
  if (NATIVE_APP) {
    return (
      <div className="usmc-card" style={{ marginBottom: 16, borderLeft: '3px solid ' + T.warn }}>
        <div style={{ color: T.warn, fontWeight: 700, fontSize: '0.7rem', letterSpacing: '0.12em' }}>UPDATE AVAILABLE</div>
        <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.9rem', marginTop: 3 }}>
          {'v' + APP_VERSION + ' → v' + remoteVer}
        </div>
        <div style={{ color: T.textBody, fontSize: '0.76rem', lineHeight: 1.55, marginTop: 5 }}>
          {isDesktopApp()
            ? 'This Windows app updates by running the new installer over it. The version you have keeps working until you do.'
            : 'This Android app updates by installing the new APK over it. The version you have keeps working until you do.'}
        </div>
        <a href={appDownloadUrl()} target="_blank" rel="noopener noreferrer"
          style={{ display: 'inline-block', marginTop: 10, background: T.accent, color: '#0e1409', borderRadius: 6, padding: '9px 16px', fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.06em', textDecoration: 'none' }}>
          {isDesktopApp() ? 'GET THE NEW INSTALLER' : 'GET THE NEW APK'}
        </a>
      </div>
    );
  }

  // Never delete the copy that works (v1.69). This used to prove the server
  // answered, then unregister the worker, delete every cache and reload — and
  // if signal dropped in the second after the check, the phone was left with
  // no app at all. The browser already knows how to do this safely: it
  // downloads the whole new version alongside the old one and only offers it
  // once every file is in. So: ask it to look, wait for the complete copy, tell
  // that copy to take over, reload. Any failure leaves the current version
  // exactly as it was.
  function doUpdate() {
    if (busy) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) { setOffline(true); return; }
    setOffline(false);
    setBusy(true);
    var done = false;
    var fail = function() { if (!done) { done = true; setBusy(false); setOffline(true); } };
    var reload = function() { if (!done) { done = true; try { window.location.reload(); } catch (e) { /* ignore */ } } };
    // Prove the real site answers first: a captive portal returns 200 with its
    // login page for anything, so only a parsed version.json counts.
    fetch(import.meta.env.BASE_URL + 'version.json?t=' + Date.now(), { cache: 'no-store' })
      .then(function(r) { return r.ok ? r.json() : null; })
      .then(function(j) {
        if (!j || !j.version) { fail(); return null; }
        var sw = navigator.serviceWorker;
        // No offline copy on this browser: nothing to protect, just reload.
        if (!sw || !sw.getRegistration) { reload(); return null; }
        return sw.getRegistration().then(function(reg) {
          if (!reg || !reg.active) { reload(); return null; }
          sw.addEventListener('controllerchange', reload);
          var takeOver = function(w) { w.postMessage({ type: 'SKIP_WAITING' }); };
          var follow = function(w) {
            if (!w) return false;
            if (w.state === 'installed') { takeOver(w); return true; }
            w.addEventListener('statechange', function() {
              if (w.state === 'installed') takeOver(w);
              else if (w.state === 'redundant') fail();
              else if (w.state === 'activated') reload();
            });
            return true;
          };
          setTimeout(fail, 10 * 60 * 1000);       // a hung download, on a very slow link
          if (follow(reg.waiting) || follow(reg.installing)) return null;
          return reg.update().then(function() {
            if (!follow(reg.waiting) && !follow(reg.installing)) reload();   // already current
          });
        });
      })
      .catch(fail);
  }

  var stepRow = function(n, bold, desc, key) {
    return (
      <div key={key} style={{ display: 'flex', gap: 12, marginBottom: 10 }}>
        <div style={{ minWidth: 22, height: 22, background: T.accentDim, border: '1px solid ' + T.borderHi, borderRadius: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', color: T.accentText, fontWeight: 700, fontSize: '0.68rem', flexShrink: 0 }}>{n}</div>
        <div style={{ paddingTop: 2 }}>
          <span style={{ color: T.textPrim, fontWeight: 600, fontSize: '0.82rem' }}>{bold}</span>
          <span style={{ color: T.textBody, fontSize: '0.82rem' }}>{' — ' + desc}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="usmc-card" style={{ marginBottom: 16, borderLeft: '3px solid ' + T.warn }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <div>
          <div style={{ color: T.warn, fontWeight: 700, fontSize: '0.7rem', letterSpacing: '0.12em' }}>UPDATE AVAILABLE</div>
          <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.9rem', marginTop: 3 }}>
            {'v' + APP_VERSION + ' → v' + remoteVer}
          </div>
          <div style={{ color: T.textMute, fontSize: '0.72rem', marginTop: 2 }}>You are running an older version of this app.</div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button onClick={doUpdate} disabled={busy} style={{ background: T.accent, color: '#0e1409', border: 'none', borderRadius: 6, padding: '9px 16px', fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.06em', cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
            {busy ? 'DOWNLOADING…' : 'UPDATE NOW'}
          </button>
          <button onClick={function() { setStepsOpen(!stepsOpen); }} style={{ background: stepsOpen ? T.accentDim : T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '9px 12px', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.06em', cursor: 'pointer' }}>
            {stepsOpen ? 'HIDE STEPS' : 'STEPS'}
          </button>
        </div>
        {offline && (
          <div style={{ color: T.warn, fontSize: '0.72rem', marginTop: 8, lineHeight: 1.5, flexBasis: '100%' }}>
            {'Can\u2019t reach the update server, or the download did not finish. You may be offline, on a captive portal, or on a link with no internet behind it. Nothing was changed: the version you have keeps working. Try again on a better link.'}
          </div>
        )}
      </div>

      {stepsOpen && (
        <div style={{ marginTop: 14 }}>
          {stepRow(1, 'Tap UPDATE NOW', 'the app downloads the whole new version, then switches to it. The one you have stays until the new one is complete.', 'u1')}
          {stepRow(2, 'Verify', 'this banner disappears and the footer shows v' + remoteVer + '. If so — done.', 'u2')}
          {stepRow(3, 'Still old? Refresh the actual website', 'open https://tzeke000.github.io/hfcal/ in your phone browser (Safari / Chrome) and pull down to refresh the page.', 'u3')}
          {stepRow(4, 'Remove the old app icon', 'press and hold the HF Antenna icon on your home screen → Remove App / Uninstall. Your data is not affected.', 'u4')}
          {stepRow(5, 'Save the refreshed page as the app', 'in the browser: iPhone — Share → Add to Home Screen. Android — menu ⋮ → Install app / Add to Home screen. The refreshed page becomes the new app, new icon included.', 'u5')}
        </div>
      )}
    </div>
  );
}

// Read the last space-weather reading the app cached (written by SpaceWxCard).
// Returns null when the app has never been online — callers fall back to the
// documented default solar activity so everything still works offline.
function cachedWx() {
  try { return usableReading(JSON.parse(localStorage.getItem(SPACEWX_CACHE_KEY) || 'null'), Date.now()); }
  catch (e) { return usableReading(null, 0); }
}
function cachedSFI() { return cachedWx().sfi; }

// The planetary K-index from the same cache — it drives auroral absorption on
// high-latitude paths. Null (never been online) means the advisor assumes
// quiet and adds no auroral term, which is the pre-v1.50 behaviour exactly.
function cachedKp() { return cachedWx().kp; }

// ── SEASON / MONTH SELECTOR ───────────────────────────────────────────────────
// The ionosphere is seasonal, and the season that matters is the one at each
// REFLECTION POINT, not the calendar month in some reference time zone. July
// is summer in Finland and winter in New Zealand, and the mid-latitude
// "winter anomaly" means daytime foF2 is actually HIGHER in local winter. On a
// long shot the bounces land in different hemispheres, so one month means two
// opposite seasons along the same path. The advisor works all of that out from
// the month plus each bounce's magnetic latitude — the operator only has to
// say which month it is.
var MONTH_ABBR = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

function MonthWheel({ month, onMonth }) {
  var railRef = useRef(null);
  // Keep the selected month in view when the panel opens on, say, DEC.
  useEffect(function() {
    var rail = railRef.current;
    if (!rail) return;
    var chip = rail.children[month - 1];
    if (chip && chip.scrollIntoView) chip.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [month]);

  return (
    <div>
      <label style={{ color: T.textSec, fontWeight: 600, fontSize: '0.68rem', display: 'block', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
        Month (season at each bounce)
      </label>
      <div
        ref={railRef}
        style={{ display: 'flex', gap: 5, overflowX: 'auto', paddingBottom: 4, marginBottom: 4, WebkitOverflowScrolling: 'touch' }}
      >
        {MONTH_ABBR.map(function(name, i) {
          var m = i + 1;
          var active = m === month;
          return (
            <button
              key={name}
              onClick={function() { onMonth(m); }}
              style={{
                flex: '0 0 auto', minWidth: 46, padding: '7px 0',
                background: active ? T.accentDim : T.bg,
                color: active ? T.accentText : T.textMute,
                border: '1px solid ' + (active ? T.accent : T.border),
                borderRadius: 5, fontSize: '0.64rem', fontWeight: 700,
                letterSpacing: '0.06em', cursor: 'pointer',
              }}
            >
              {name}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// One-line plain-language read of what the season term is doing, so the
// operator can sanity-check the number instead of trusting it blindly.
function seasonNote(month, magLatDeg) {
  if (typeof magLatDeg !== 'number' || !isFinite(magLatDeg)) return null;
  var abs = Math.abs(magLatDeg);
  if (abs < 20) return MONTH_ABBR[month - 1] + ' · near-equatorial path — little seasonal swing, high daytime MUF';
  var south = magLatDeg < 0;
  // Local winter runs Nov-Feb in the north, May-Aug in the south.
  var northWinter = (month >= 11 || month <= 2);
  var winter = south ? (month >= 5 && month <= 8) : northWinter;
  var summer = south ? northWinter : (month >= 5 && month <= 8);
  var season = winter ? 'local winter' : summer ? 'local summer' : 'near equinox';
  var effect = winter ? 'higher daytime MUF, much lower at night (winter anomaly)'
             : summer ? 'lower daytime MUF, higher at night'
             : 'seasonal peak — daytime MUF near its annual high';
  return MONTH_ABBR[month - 1] + ' · ' + season + ' at ' + abs.toFixed(0) + '° magnetic '
       + (south ? 'south' : 'north') + ' — ' + effect;
}

// ── TRANSMIT POWER ────────────────────────────────────────────────────────────
// Power moves the LUF and nothing else. It cannot raise the MUF — above the
// MUF the signal leaves the ionosphere and more watts follow it into space —
// but below the LUF the D layer is eating the signal, and there power is
// exactly the right answer.
//
// Labelled exactly as the radio menu reads, because that is what the operator
// is selecting. The manpack values are OPERATOR-REPORTED from an AN/PRC-160(V)
// rather than taken from a datasheet — the published sheets give only the
// 20 W HF maximum and never break out the presets. GLOBAL is the top setting
// and matches that published maximum, which is a good consistency check.
//
// USER is the radio's operator-programmable level, so it has no fixed wattage
// here: type the actual figure into the field instead.
//
// VRC is the RF-5833H series power amplifier, 150 W, published.
var TX_POWERS = [
  { w: 2,   label: 'LOW',    note: 'PRC-160 LOW' },
  { w: 5,   label: 'MED',    note: 'PRC-160 MED' },
  { w: 10,  label: 'HIGH',   note: 'PRC-160 HIGH' },
  { w: 20,  label: 'GLOBAL', note: 'PRC-160 GLOBAL — 20 W, the manpack maximum' },
  { w: 150, label: 'VRC',    note: 'RF-5833H vehicle amplifier — 150 W' },
];

function PowerSelector({ watts, onWatts }) {
  var [customStr, setCustomStr] = useState('');
  var preset = TX_POWERS.find(function(p) { return p.w === watts; });

  function applyCustom(v) {
    setCustomStr(v);
    var n = parseFloat(v);
    if (!isNaN(n) && n > 0 && n <= 10000) onWatts(n);
  }

  return (
    <div style={{ marginTop: 10 }}>
      <label style={{ color: T.textSec, fontWeight: 600, fontSize: '0.68rem', display: 'block', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
        Transmit Power (sets the LUF)
      </label>
      <div style={{ display: 'flex', gap: 5 }}>
        {TX_POWERS.map(function(p) {
          var active = p.w === watts;
          return (
            <button
              key={p.w}
              onClick={function() { setCustomStr(''); onWatts(p.w); }}
              title={p.note}
              style={{
                flex: '1 1 0', minWidth: 0, padding: '7px 1px',
                background: active ? T.accentDim : T.bg,
                color: active ? T.accentText : T.textMute,
                border: '1px solid ' + (active ? T.accent : T.border),
                borderRadius: 5, fontSize: '0.58rem', fontWeight: 700,
                letterSpacing: '0.02em', cursor: 'pointer',
              }}
            >
              <div>{p.label}</div>
              <div style={{ fontSize: '0.55rem', fontWeight: 400, opacity: 0.85 }}>{p.w + ' W'}</div>
            </button>
          );
        })}
      </div>

      <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 6 }}>
        <input
          type="number"
          min="0.1"
          max="10000"
          step="1"
          value={customStr}
          onChange={function(e) { applyCustom(e.target.value); }}
          placeholder="USER / other — type watts"
          style={{ flex: 1, padding: '6px 8px', background: T.bg, color: T.textPrim, border: '1.5px solid ' + (preset ? T.border : T.accent), borderRadius: 5, fontSize: '0.72rem' }}
        />
        <div style={{ color: T.textDim, fontSize: '0.6rem', flexShrink: 0 }}>{'using ' + watts + ' W'}</div>
      </div>

      <div style={{ color: T.textDim, fontSize: '0.6rem', marginTop: 4, lineHeight: 1.45 }}>
        {preset ? preset.note : 'operator-entered power'}
        {' · manpack figures are as read off an AN/PRC-160. Different set, different fill, or the radio\u2019s USER level — type the actual watts.'}
      </div>
      <div style={{ color: T.textDim, fontSize: '0.6rem', marginTop: 3, lineHeight: 1.45 }}>
        More power lowers the LUF, never raises the MUF. Going manpack GLOBAL to the 150 W amp buys roughly a third off the LUF, not seven and a half times.
      </div>
    </div>
  );
}

// ── FREQUENCY CHECK PANEL ─────────────────────────────────────────────────────
// Units are normally ASSIGNED their frequencies, so this is a check rather
// than a picker: "will the frequency I was given actually close this path at
// this time?" Collapsed by default — it is an aid, not part of the main flow.
// Runs entirely offline (see freqAdvisor.js).
// The verdict for a shot that travels along the ground (v1.69).
export function groundWaveVerdict(freqMHz) {
  if (!(freqMHz > 0)) return null;
  return freqMHz <= 10
    ? { ok: true, code: 'good', label: 'GROUND WAVE — OK',
        note: 'This shot runs along the ground, so the sky does not limit it. Lower goes farther. Vertical antennas at both ends.' }
    : { ok: true, code: 'low', label: 'GROUND WAVE — LOWER IS BETTER',
        note: 'This shot runs along the ground, so the MUF does not limit it, but ground wave fades fast above 10 MHz. If you have a lower assigned frequency, use it.' };
}

function FreqCheckPanel({ results, freqStr, month, onMonth, pathCtx, txWatts, onWatts }) {
  var [open, setOpen] = useState(false);
  var [hourMode, setHourMode] = useState('now');
  // "Now" used to be captured at render and never refreshed — leave the panel
  // open and the assessment silently ages while still saying "Now". Tick once
  // a minute while the panel is open so the clock the numbers are computed
  // from is the clock on the wall.
  var [, setClockTick] = useState(0);
  useEffect(function() {
    if (!open || hourMode !== 'now') return;
    var id = setInterval(function() { setClockTick(function(t) { return t + 1; }); }, 60000);
    return function() { clearInterval(id); };
  }, [open, hourMode]);

  var freqMHz = parseFloat(freqStr);
  var nowUTC = new Date().getUTCHours() + new Date().getUTCMinutes() / 60;
  var utcHour = hourMode === 'now' ? nowUTC : parseFloat(hourMode);

  var assess = null;
  if (results && pathCtx) {
    assess = assessFrequency({
      takeoffDeg: results.directive.mufTakeoffDeg,
      layerKm: HOP.F2.hKm,
      midLon: pathCtx.midLon,
      latDeg: pathCtx.midLat,
      magLatDeg: pathCtx.magLatDeg,
      modipDeg: pathCtx.modipDeg,
      ends: pathCtx.ends,
      bounces: pathCtx.bounces,
      hops: pathCtx.hops,
      distKm: results.geo.distKm,
      txWatts: txWatts,
      month: month,
      utcHour: utcHour,
      sfi: cachedSFI(), kp: cachedKp(),
      freqMHz: isNaN(freqMHz) ? null : freqMHz,
    });
  }

  // MUF and LUF are limits on SKYWAVE. A ground-wave shot never touches the
  // ionosphere, and used to be told "ABOVE MUF" and "PATH CLOSED" (v1.69).
  var isGW = !!(results && results.directive.zone === 'groundwave');
  var v = assess && (isGW ? groundWaveVerdict(freqMHz) : assess.verdict);
  var statusColor = !v ? T.textMute : (v.ok ? (v.code === 'good' ? T.accent : '#c8a24a') : T.warn);

  var hourOpts = [{ v: 'now', l: 'Now (' + String(Math.floor(nowUTC)).padStart(2, '0') + 'Z)' }];
  for (var h = 0; h < 24; h++) hourOpts.push({ v: String(h), l: String(h).padStart(2, '0') + '00Z' });

  function hhmm(h) {
    var m = Math.round(h * 60) % 1440;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }

  var cell = { background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '8px 10px', textAlign: 'center' };
  var cellLbl = { color: T.textMute, fontSize: '0.55rem', fontWeight: 700, letterSpacing: '0.08em' };
  var cellVal = { color: T.textPrim, fontWeight: 700, fontSize: '0.95rem', marginTop: 2 };

  return (
    <div style={{ marginTop: 14, borderTop: '1px solid ' + T.border, paddingTop: 12 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div>
          <div style={{ color: T.textSec, fontWeight: 600, fontSize: '0.72rem', textTransform: 'uppercase', letterSpacing: '0.1em' }}>
            Frequency Check
          </div>
          <div style={{ color: T.textMute, fontSize: '0.66rem', marginTop: 2 }}>
            {v ? 'Assigned freq vs path conditions — ' : 'Optional — '}
            {v ? <span style={{ color: statusColor, fontWeight: 700 }}>{v.label}</span> : 'will this frequency close the path?'}
          </div>
        </div>
        <button onClick={function() { setOpen(!open); }} style={{ background: open ? T.accentDim : T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '6px 14px', fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.06em', cursor: 'pointer', flexShrink: 0 }}>
          {open ? 'CLOSE' : 'OPEN'}
        </button>
      </div>

      {open && (
        <div style={{ marginTop: 12 }}>
          <label style={{ color: T.textSec, fontWeight: 600, fontSize: '0.68rem', display: 'block', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.08em' }}>
            Time of Day (UTC / Zulu)
          </label>
          <select
            aria-label="Time of day (UTC)"
            value={hourMode}
            onChange={function(e) { setHourMode(e.target.value); }}
            style={{ width: '100%', padding: '9px 10px', background: T.bg, color: T.textPrim, border: '1.5px solid ' + T.border, borderRadius: 5, fontSize: '0.8rem', marginBottom: 10 }}
          >
            {hourOpts.map(function(o) { return <option key={o.v} value={o.v}>{o.l}</option>; })}
          </select>

          <MonthWheel month={month} onMonth={onMonth} />
          <PowerSelector watts={txWatts} onWatts={onWatts} />

          {!assess && (
            <div style={{ color: T.textMute, fontSize: '0.74rem', lineHeight: 1.5 }}>
              Enter both locations and press CALCULATE — the check needs the path geometry.
            </div>
          )}

          {assess && (
            <div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginBottom: 10 }}>
                <div style={cell}>
                  <div style={cellLbl}>LUF</div>
                  <div style={cellVal}>{assess.luf.toFixed(1)}</div>
                  <div style={{ color: T.textDim, fontSize: '0.55rem' }}>{'MHz floor · ' + assess.txWatts + ' W'}</div>
                  <div style={{ color: '#8a7a4a', fontSize: '0.5rem', marginTop: 1 }}>least certain</div>
                </div>
                <div style={{ ...cell, borderColor: T.accent }}>
                  <div style={{ ...cellLbl, color: T.accentText }}>FOT</div>
                  <div style={cellVal}>{assess.fot.toFixed(1)}</div>
                  <div style={{ color: T.accentText, fontSize: '0.55rem' }}>{'MHz · works ' + FOT_DAYS_IN_10 + ' days in 10'}</div>
                </div>
                <div style={cell}>
                  <div style={cellLbl}>MUF</div>
                  <div style={cellVal}>{assess.muf.toFixed(1)}</div>
                  <div style={{ color: T.textDim, fontSize: '0.55rem' }}>{'MHz · only ' + MUF_DAYS_IN_10 + ' days in 10'}</div>
                </div>
              </div>

              {isGW && (
                <div style={{ color: T.textBody, fontSize: '0.74rem', lineHeight: 1.55, marginBottom: 8 }}>
                  The LUF, FOT and MUF above are for bouncing off the sky. They only matter here if you switch both ends to NVIS.
                </div>
              )}

              {!isGW && assess.auroral && (
                <div style={{ background: '#2a1a10', border: '1px solid #7a5528', borderLeft: '3px solid #c48a2e', borderRadius: 6, padding: '10px 12px', marginBottom: 8 }}>
                  <div style={{ color: '#e0c063', fontWeight: 700, fontSize: '0.74rem', letterSpacing: '0.06em', marginBottom: 3 }}>
                    {'AURORAL ABSORPTION — Kp ' + assess.auroral.kp.toFixed(1)}
                  </div>
                  <div style={{ color: '#f0e0c0', fontSize: '0.76rem', lineHeight: 1.55 }}>
                    {'The geomagnetic field is disturbed and the auroral oval has reached down to '
                      + assess.auroral.ovalBoundaryDeg.toFixed(0) + '° geomagnetic latitude. '
                      + assess.auroral.crossingsAffected + ' of ' + assess.auroral.crossingsSampled
                      + ' points where this path crosses the absorbing layer '
                      + (assess.auroral.crossingsAffected === 1 ? 'is' : 'are') + ' inside it, '
                      + 'which raises this path’s floor from '
                      + assess.auroral.lufQuiet.toFixed(1) + ' to ' + assess.luf.toFixed(1) + ' MHz. '
                      + 'Go higher in frequency, or route the path to lower latitude — '
                      + 'a relay further south beats fighting the oval.'}
                  </div>
                  <div style={{ color: '#a08850', fontSize: '0.62rem', lineHeight: 1.45, marginTop: 5 }}>
                    {'Softest number in the app: the oval position comes from NOAA’s published Kp table and the frequency dependence is measured, but the absolute severity rests on one anchor from riometer literature. VOACAP cannot check it — it has no storm term at all. Treat it as "expect trouble here", not as a figure.'}
                  </div>
                </div>
              )}

              {!isGW && assess.pathClosed && (
                <div style={{ background: '#2a1410', border: '1px solid #7a3428', borderLeft: '3px solid #c4442e', borderRadius: 6, padding: '10px 12px', marginBottom: 8 }}>
                  <div style={{ color: '#ff9b86', fontWeight: 700, fontSize: '0.74rem', letterSpacing: '0.06em', marginBottom: 3 }}>
                    PATH CLOSED AT THIS POWER
                  </div>
                  <div style={{ color: '#ffd9d0', fontSize: '0.76rem', lineHeight: 1.55 }}>
                    {'The LUF (' + assess.luf.toFixed(1) + ' MHz) is above the MUF (' + assess.muf.toFixed(1)
                      + ' MHz) — absorption eats everything the ionosphere would still reflect. No frequency closes this path right now at '
                      + assess.txWatts + ' W. Turn the power up, wait for the D layer to thin after dark, or shorten the path. '
                      + 'This warning has been checked against VOACAP over 6,912 cases and never once fired on a path VOACAP could close.'}
                  </div>
                  {(function() {
                    // When it opens — read straight off the forward scan so the
                    // operator does not have to eyeball the 24-hour table.
                    if (!pathCtx) return null;
                    var w = nextOpenWindow({
                      takeoffDeg: results.directive.mufTakeoffDeg, layerKm: HOP.F2.hKm,
                      midLon: pathCtx.midLon, latDeg: pathCtx.midLat,
                      magLatDeg: pathCtx.magLatDeg, modipDeg: pathCtx.modipDeg,
                      ends: pathCtx.ends, bounces: pathCtx.bounces, hops: pathCtx.hops,
                      distKm: results.geo.distKm, txWatts: txWatts, month: month, sfi: cachedSFI(), kp: cachedKp(),
                    }, utcHour);
                    var msg = w
                      ? 'Opens \u2248' + hhmm(w.utcHour).replace(':', '') + 'Z \u2014 in about '
                        + (w.inHours === 1 ? '1 hour' : w.inHours + ' hours') + ' at this power.'
                      : 'Stays closed all day at ' + assess.txWatts + ' W \u2014 more power or a shorter path is the only fix.';
                    return (
                      <div style={{ color: '#ffd9d0', fontWeight: 700, fontSize: '0.76rem', marginTop: 6 }}>{msg}</div>
                    );
                  })()}
                </div>
              )}

              {v && (
                <div style={{ background: T.bg, border: '1px solid ' + T.border, borderLeft: '3px solid ' + statusColor, borderRadius: 6, padding: '10px 12px', marginBottom: 8 }}>
                  <div style={{ color: statusColor, fontWeight: 700, fontSize: '0.74rem', letterSpacing: '0.06em', marginBottom: 3 }}>
                    {freqMHz + ' MHz — ' + v.label}
                  </div>
                  <div style={{ color: T.textBody, fontSize: '0.76rem', lineHeight: 1.55 }}>{v.note}</div>
                  {!v.ok && (
                    <div style={{ color: T.accentText, fontSize: '0.76rem', marginTop: 5 }}>
                      {assess.pathClosed
                        ? 'Nothing closes this path right now (see above). When conditions lift, ≈' + assess.suggestedMHz.toFixed(1) + ' MHz is the first frequency to try.'
                        : 'Best available right now: ≈' + assess.suggestedMHz.toFixed(1) + ' MHz. Request an alternate near this if the assigned frequency fails.'}
                    </div>
                  )}
                </div>
              )}

              {assess.bounceDetail && assess.bounceDetail.length > 1 && (function() {
                var worst = assess.bounceDetail.reduce(function(a, b) { return b.foF2 < a.foF2 ? b : a; });
                return (
                  <div style={{ background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '9px 10px', marginBottom: 8 }}>
                    <div style={{ ...cellLbl, marginBottom: 5 }}>
                      {'IONOSPHERIC BOUNCES (' + assess.bounceDetail.length + ' HOPS)'}
                    </div>
                    {assess.bounceDetail.map(function(b, i) {
                      var limiting = b === worst;
                      // Sun actually above the horizon HERE, not a 6-to-18
                      // clock rule — which showed daylight in polar night.
                      var lit = cosZenith(b.lat, b.localSolarHour, solarDeclination(month)) > 0;
                      return (
                        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6, padding: '3px 0', color: limiting ? T.warn : T.textMute, fontSize: '0.66rem' }}>
                          <span style={{ fontWeight: limiting ? 700 : 400 }}>
                            {(i + 1) + '. ' + Math.abs(b.lat).toFixed(1) + (b.lat >= 0 ? '°N ' : '°S ')
                              + Math.abs(b.lon).toFixed(1) + (b.lon >= 0 ? '°E' : '°W')}
                          </span>
                          <span style={{ flexShrink: 0 }}>
                            {hhmm(b.localSolarHour) + (lit ? ' ☀' : ' ☾') + '  foF2 ' + b.foF2.toFixed(1)
                              + (limiting ? '  ← LIMITS PATH' : '')}
                          </span>
                        </div>
                      );
                    })}
                    <div style={{ color: T.textDim, fontSize: '0.6rem', marginTop: 4, lineHeight: 1.45 }}>
                      The signal has to reflect at every one of these. The weakest bounce caps the whole path — on a long shot that can be a different hemisphere, and a different season, from where you are standing.
                    </div>
                  </div>
                );
              })()}

              {assess.endSolarHours && (
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6, marginBottom: 8 }}>
                  {[['YOU', assess.endSolarHours[0], pathCtx && pathCtx.ends ? pathCtx.ends[0].lat : null],
                    ['MIDPOINT', assess.localSolarHour, pathCtx ? pathCtx.midLat : null],
                    ['TARGET', assess.endSolarHours[1], pathCtx && pathCtx.ends ? pathCtx.ends[1].lat : null]].map(function(e) {
                    // Real solar geometry, same as the physics — a fixed
                    // 6-to-18 rule is wrong through polar night and midnight sun.
                    var lit = typeof e[2] === 'number'
                      ? cosZenith(e[2], e[1], solarDeclination(month)) > 0
                      : (e[1] >= 6 && e[1] < 18);
                    return (
                      <div key={e[0]} style={{ ...cell, borderColor: lit ? '#5a6b3a' : T.border }}>
                        <div style={cellLbl}>{e[0]}</div>
                        <div style={{ ...cellVal, fontSize: '0.82rem' }}>{hhmm(e[1])}</div>
                        <div style={{ color: lit ? '#c8d9a0' : T.textDim, fontSize: '0.55rem' }}>
                          {lit ? '☀ daylight' : '☾ dark'}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              <div style={{ color: T.textMute, fontSize: '0.66rem', lineHeight: 1.5 }}>
                {'Sun times are LOCAL SOLAR time, not your watch. The MUF is taken where the signal reflects — every bounce above, capped by the weakest. The LUF comes from both ends, where the signal crosses the absorbing D layer.'}
              </div>
              <div style={{ color: T.textMute, fontSize: '0.66rem', lineHeight: 1.5, marginTop: 4 }}>
                {'foF2 ≈ ' + assess.foF2.toFixed(1) + ' MHz · SSN '
                  + assess.ssn + (assess.usingDefaultSolar ? ' (default — connect once to refine)' : ' (from NOAA)')}
              </div>
              {(function() {
                // Describe the bounce that is actually limiting the path, not
                // the midpoint — on a long shot they can be in opposite seasons.
                var lim = (assess.bounceDetail && assess.bounceDetail.length)
                  ? assess.bounceDetail.reduce(function(a, b) { return b.foF2 < a.foF2 ? b : a; })
                  : null;
                var magLat = lim ? lim.magLatDeg : (pathCtx ? pathCtx.magLatDeg : null);
                var note = seasonNote(month, magLat);
                if (!note) return null;
                var multi = assess.bounceDetail && assess.bounceDetail.length > 1;
                return (
                  <div style={{ color: T.textMute, fontSize: '0.66rem', marginTop: 4, lineHeight: 1.5 }}>
                    {(multi ? 'Limiting bounce — ' : '') + note}
                  </div>
                );
              })()}
              <div style={{ color: T.textDim, fontSize: '0.62rem', marginTop: 6, lineHeight: 1.45 }}>
                {(function() {
                  // Which ionosphere is actually behind this number. The
                  // precached table is measured at 1.2%; the coefficient map
                  // it falls back to before the asset arrives is 7.4%. The app
                  // has silently used whichever was available since v1.20 —
                  // foF2Source() existed for exactly this and was never wired.
                  var full = foF2Source() === 'table';
                  return (
                    <div style={{ color: full ? T.textDim : T.warn, fontSize: '0.62rem', marginBottom: 6, lineHeight: 1.45 }}>
                      {full
                        ? 'Full ionospheric table loaded \u2014 critical frequency good to about 1%.'
                        : 'Running on the built-in fallback model \u2014 critical frequency good to about 7% instead of 1%. The full table is a one-time download: open the app once with a connection and it is cached for good. Everything still works meanwhile.'}
                    </div>
                  );
                })()}
                {'Aim at the FOT, not the MUF. The MUF is a MEDIAN — at it the path works only ' + MUF_DAYS_IN_10 + ' days in 10. MUF and FOT are measured against VOACAP (within about 11% nine times out of ten); the LUF is now measured too — its absorption law, its swing with daylight, and how much more a long shot absorbs than a short one all come from VOACAP\u2019s own loss curves. Its absolute level still rests on an assumed power margin, so treat it as a firm shape on a soft scale. Your SOI/JCEOI assignment governs.'}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── SPACE WEATHER CARD ────────────────────────────────────────────────────────
// Optional live solar/geomagnetic conditions from NOAA SWPC. Fetches when
// online (throttled to 30 min), caches to localStorage, shows cached data
// with an age label when offline, renders nothing when no data has ever
// been fetched. Advisory only — no core calculation depends on it.
var SPACEWX_CACHE_KEY = 'hfcalc_spacewx_v1';
var SPACEWX_FRESH_MS = 30 * 60 * 1000;
// Fired when a new reading is stored. Everything that grades a frequency reads
// the reading from storage while it renders, and nothing used to re-render
// when one arrived — so the verdicts kept using the old (or default) solar
// flux and Kp until some unrelated input changed. HFCalc listens and re-renders.
var SPACEWX_EVENT = 'hfcalc-spacewx';

function SpaceWxCard({ freqMHz, zone }) {
  var [wx, setWx] = useState(function() {
    try {
      var raw = localStorage.getItem(SPACEWX_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  });

  useEffect(function() {
    var cancelled = false;
    function refresh() {
      try {
        var raw = localStorage.getItem(SPACEWX_CACHE_KEY);
        var cached = raw ? JSON.parse(raw) : null;
        // Fresh only if BOTH are: a missing flux must keep being asked for.
        if (cached && cached.v === 2 && Date.now() - cached.sfiAt < SPACEWX_FRESH_MS
            && Date.now() - cached.kpAt < SPACEWX_FRESH_MS) return;
      } catch (e) { /* cache unreadable — fetch anyway */ }
      if (typeof fetch !== 'function') return;
      Promise.allSettled([
        fetch(SWPC_FLUX_URL, { cache: 'no-store' }).then(function(r) { return r.ok ? r.json() : null; }),
        fetch(SWPC_KINDEX_URL, { cache: 'no-store' }).then(function(r) { return r.ok ? r.json() : null; }),
      ]).then(function(res) {
        if (cancelled) return;
        var flux = res[0].status === 'fulfilled' ? parseFluxPayload(res[0].value) : null;
        var kidx = res[1].status === 'fulfilled' ? parseKIndexPayload(res[1].value) : null;
        if (!flux && !kidx) return; // offline/blocked — keep whatever we had
        var prev = null;
        try { prev = JSON.parse(localStorage.getItem(SPACEWX_CACHE_KEY) || 'null'); } catch (e) { /* none */ }
        // An old-format flux cannot be dated, so it is not carried forward.
        if (prev && prev.v !== 2) prev = { kp: prev.kp, kpAt: prev.fetchedAt };
        var next = mergeReading(prev, flux, kidx, Date.now());
        // Store first, then announce: listeners re-read storage when they render.
        try { localStorage.setItem(SPACEWX_CACHE_KEY, JSON.stringify(next)); } catch (e) { /* card still shows it */ }
        setWx(next);
        try { window.dispatchEvent(new Event(SPACEWX_EVENT)); } catch (e) { /* no listeners */ }
      });
    }
    refresh();
    function onVis() { if (document.visibilityState === 'visible') refresh(); }
    document.addEventListener('visibilitychange', onVis);
    return function() { cancelled = true; document.removeEventListener('visibilitychange', onVis); };
  }, []);

  // With no reading this used to render NOTHING — no card, no explanation. On
  // an app whose whole premise is working offline, the one card that depends on
  // the network silently vanishing is the wrong answer: the operator never
  // learns the feature exists, or that the advisor is running on an assumed
  // solar figure rather than a measured one. Say so instead.
  // Only what is still worth using (v1.69): flux up to one solar rotation old,
  // Kp up to 12 hours. The verdicts read the same function, so the card can
  // never show one number while the answers use another.
  var use = usableReading(wx, Date.now());
  if (use.sfi == null && use.kp == null) {
    return (
      <div className="usmc-card" style={{ marginBottom: 14, borderLeft: '3px solid ' + T.border }}>
        <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.84rem', letterSpacing: '0.04em' }}>
          Space Weather
        </div>
        <div style={{ color: T.textMute, fontSize: '0.72rem', marginTop: 2 }}>NO CURRENT READING</div>
        <div style={{ color: T.textBody, fontSize: '0.76rem', lineHeight: 1.55, marginTop: 8 }}>
          {'Running on an assumed mid-cycle solar figure (SSN ' + DEFAULT_SSN + '), which is what keeps '
            + 'every number on this screen working with no connection. Connect once and the app '
            + 'stores the real figure for later — it never needs the network again to use it.'}
        </div>
      </div>
    );
  }

  var sfiInfo = use.sfi != null ? interpretSFI(use.sfi) : null;
  var kpInfo = use.kp != null ? interpretKp(use.kp) : null;
  var advice = spaceWxAdvice({ sfi: use.sfi, kp: use.kp, freqMHz: freqMHz, zone: zone });
  var degraded = (kpInfo && kpInfo.degraded) || advice.length > 0;

  // Each reading states its own age: the two feeds fail separately, and one
  // shared label called a months-old flux LIVE because Kp had just arrived.
  var now = Date.now();
  var ageStyle = { color: T.textMute, fontSize: '0.56rem', fontWeight: 700, letterSpacing: '0.06em', marginTop: 3 };

  var cellStyle = { background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '9px 12px' };

  return (
    <div className="usmc-card" style={{ marginBottom: 14, borderLeft: '3px solid ' + (degraded ? T.warn : T.accent) }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 6 }}>
        <div className="usmc-section-label" style={{ marginBottom: 8 }}>Space Weather</div>
        <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 700, letterSpacing: '0.1em' }}>NOAA SWPC</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 10 }}>
        {use.sfi != null && (
          <div style={cellStyle}>
            <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 3 }}>Solar Flux (SFI)</div>
            <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '1.05rem' }}>{Math.round(use.sfi)}</div>
            <div style={{ color: T.accentText, fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.06em' }}>{sfiInfo.label}</div>
            <div style={ageStyle}>{ageLabel(use.sfiAt, now)}</div>
          </div>
        )}
        {use.kp != null && (
          <div style={cellStyle}>
            <div style={{ color: T.textMute, fontSize: '0.58rem', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 3 }}>Geomagnetic (Kp)</div>
            <div style={{ color: kpInfo.degraded ? T.warn : T.textPrim, fontWeight: 700, fontSize: '1.05rem' }}>{use.kp.toFixed(1)}</div>
            <div style={{ color: kpInfo.degraded ? T.warn : T.accentText, fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.06em' }}>{kpInfo.label}</div>
            <div style={ageStyle}>{ageLabel(use.kpAt, now)}</div>
          </div>
        )}
      </div>
      <div style={{ color: T.textBody, fontSize: '0.78rem', lineHeight: 1.55 }}>
        {sfiInfo && <div>{sfiInfo.note}</div>}
        {!sfiInfo && <div>{'No current solar flux reading — using the assumed mid-cycle sun (SSN ' + DEFAULT_SSN + ') for the MUF.'}</div>}
        {kpInfo && <div style={{ marginTop: 3, color: kpInfo.degraded ? T.warn : T.textBody }}>{kpInfo.note}</div>}
      </div>
      {advice.map(function(a, i) {
        return (
          <div key={i} style={{ marginTop: 8, background: T.bg, border: '1px solid ' + T.border, borderLeft: '3px solid ' + T.warn, borderRadius: 6, padding: '9px 12px', color: T.warn, fontSize: '0.76rem', lineHeight: 1.55 }}>
            {a}
          </div>
        );
      })}
      <div style={{ color: T.textDim, fontSize: '0.6rem', marginTop: 8, letterSpacing: '0.04em' }}>
        Advisory only — antenna calculations do not depend on this data. Card is hidden when no data is available.
      </div>
    </div>
  );
}

function AboutBanner() {
  var [open, setOpen] = useState(false);
  var [tab, setTab] = useState(0);

  var tabBtn = function(label, idx) {
    return (
      <button onClick={function() { setTab(idx); }} style={{ flex: 1, padding: '10px 2px', background: tab === idx ? T.accent : T.bg, color: tab === idx ? '#0e1409' : T.textSec, border: '1.5px solid ' + (tab === idx ? T.accent : T.borderHi), borderRadius: 5, fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
        {label}
      </button>
    );
  };
  var box = { background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '10px 12px', marginBottom: 10 };
  var boxLabel = { color: T.textMute, fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 6 };
  var body = { color: T.textBody, fontSize: '0.78rem', lineHeight: 1.6 };

  // Feature line: name, a connectivity tag, then what it does for the operator.
  // The tag is on every single line deliberately — "works offline" is the
  // central claim of this app, so it should be provable feature by feature
  // rather than asserted once and taken on trust.
  var TAG = {
    offline: { label: 'OFFLINE', bg: '#16280f', fg: '#8fce7c', bd: '#3d6b32' },
    online:  { label: 'UPDATES ONLINE', bg: '#2e2610', fg: '#e0c063', bd: '#6b5622' },
  };
  var feat = function(name, desc, key, mode) {
    var t = mode === 'none' ? null : (TAG[mode] || TAG.offline);
    return (
      <div key={key} style={{ display: 'flex', gap: 9, marginBottom: 10 }}>
        <div style={{ color: T.accent, fontWeight: 700, flexShrink: 0, lineHeight: 1.5 }}>▸</div>
        <div style={{ fontSize: '0.78rem', lineHeight: 1.6 }}>
          <span style={{ color: T.textPrim, fontWeight: 700 }}>{name}</span>
          {t && (
            <span style={{ display: 'inline-block', marginLeft: 6, padding: '1px 6px', borderRadius: 3, background: t.bg, color: t.fg, border: '1px solid ' + t.bd, fontSize: '0.54rem', fontWeight: 800, letterSpacing: '0.07em', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>{t.label}</span>
          )}
          <span style={{ color: T.textBody }}>{' — ' + desc}</span>
        </div>
      </div>
    );
  };

  // Comparison row: what exists, and the gap this fills
  var cmp = function(what, isWhat, gap, key) {
    return (
      <div key={key} style={{ ...box, borderLeft: '3px solid ' + T.borderHi }}>
        <div style={{ color: T.accentText, fontSize: '0.74rem', fontWeight: 700, marginBottom: 3 }}>{what}</div>
        <div style={{ color: T.textMute, fontSize: '0.72rem', lineHeight: 1.5, marginBottom: 5 }}>{isWhat}</div>
        <div style={{ color: T.textBody, fontSize: '0.74rem', lineHeight: 1.55 }}>
          <span style={{ color: T.textSec, fontWeight: 700 }}>{'Gap this fills: '}</span>{gap}
        </div>
      </div>
    );
  };

  return (
    <div className="usmc-card" style={{ marginBottom: 16, borderLeft: '3px solid ' + T.accent }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ color: T.accentText, fontWeight: 700, fontSize: '0.78rem', letterSpacing: '0.06em' }}>MADE BY {AUTHOR_NAME.toUpperCase()}</div>
          <div style={{ color: T.textMute, fontSize: '0.68rem', marginTop: 3, letterSpacing: '0.06em' }}>{AUTHOR_BRANCH} · ORIGINAL WORK · {APP_SIGNATURE}</div>
        </div>
        <button onClick={function() { setOpen(!open); }} style={{ background: open ? T.accentDim : T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '6px 14px', fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.06em' }}>
          {open ? 'CLOSE' : 'ABOUT'}
        </button>
      </div>

      {open && (
        <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid ' + T.border }}>
          <div style={{ display: 'flex', gap: 5, marginBottom: 14 }}>
            {tabBtn('About', 0)}
            {tabBtn('What It Does', 1)}
            {tabBtn('Vs. Fielded Tools', 2)}
          </div>

          {tab === 0 && (
            <div>
              <div style={{ color: T.textPrim, fontSize: '0.84rem', fontWeight: 700, marginBottom: 6 }}>
                HF Field Antenna Calculator
              </div>
              <div style={{ ...body, marginBottom: 12 }}>
                This application is the original work of <strong style={{ color: T.accentText }}>{AUTHOR_NAME}</strong>, {AUTHOR_BRANCH}.
                All calculation logic, antenna deployment guidance, terrain modeling, and visual design are the author's own.
              </div>
              <div style={box}>
                <div style={boxLabel}>License</div>
                <div style={{ color: T.textSec, fontSize: '0.74rem', lineHeight: 1.55 }}>
                  Released under <strong>CC BY-NC-ND 4.0</strong> — free to share with attribution, no commercial use, no derivative works without permission.
                </div>
              </div>
              <div style={box}>
                <div style={boxLabel}>Project Signature</div>
                <div style={{ color: T.textSec, fontSize: '0.74rem', fontFamily: 'monospace' }}>{APP_SIGNATURE}</div>
              </div>
              <div style={{ color: T.textMute, fontSize: '0.7rem', lineHeight: 1.55, fontStyle: 'italic' }}>
                Wire lengths and propagation guidance are estimates — always trim antennas for SWR before transmitting. Use at your own risk.
              </div>
            </div>
          )}

          {tab === 1 && (
            <div>
              <div style={{ ...box, borderLeft: '3px solid ' + T.accent, padding: '12px 14px' }}>
                <div style={{ ...boxLabel, color: T.accentText, fontSize: '0.64rem' }}>What this is for</div>
                <div style={{ color: T.textPrim, fontSize: '0.82rem', fontWeight: 700, lineHeight: 1.5, marginBottom: 7 }}>
                  Built for the Marine standing at the wire with no signal, no laptop, and no time.
                </div>
                <div style={{ color: T.textBody, fontSize: '0.77rem', lineHeight: 1.6, marginBottom: 9 }}>
                  When SATCOM is denied, HF is the fallback — and HF lives or dies on the antenna. A wire cut wrong or hung at the wrong height is the difference between comms and silence. This puts that knowledge in your pocket and runs it entirely on the phone.
                </div>
                <div style={{ background: T.surfaceHi, border: '1px solid ' + T.borderHi, borderRadius: 5, padding: '8px 10px', marginBottom: 9 }}>
                  <div style={{ color: T.accentText, fontSize: '0.72rem', fontWeight: 700, marginBottom: 3 }}>
                    How close is it?
                  </div>
                  <div style={{ color: T.textBody, fontSize: '0.74rem', lineHeight: 1.55 }}>
                    Checked against VOACAP — the government's own HF engine — at sites the app was never built from: takeoff angle within about 1°, critical frequency about 1%, MUF about 4–5%. Where it is weaker it says so: paths crossing the equator run nearer 6%, Arctic paths about 5.5%, and the LUF's shape is measured while its absolute level is still anchored rather than measured.
                  </div>
                </div>
                <div style={{ color: T.textSec, fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.04em', marginBottom: 5 }}>
                  ALL YOU NEED IS THREE THINGS:
                </div>
                <div style={{ color: T.textBody, fontSize: '0.77rem', lineHeight: 1.7, marginBottom: 9 }}>
                  <div>{'1.  Your frequency'}</div>
                  <div>{'2.  Where you are'}</div>
                  <div>{'3.  Where you need the signal to land'}</div>
                </div>
                <div style={{ color: T.textBody, fontSize: '0.77rem', lineHeight: 1.6 }}>
                  Put those in and you get the antenna to build, every cut length for the wire you actually have, how high to hang it, which way to point it, and whether that frequency will even make the trip. <strong style={{ color: T.accentText }}>Airplane mode the whole time.</strong> No account, no signal, no reachback.
                </div>
              </div>

              <div style={{ background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '9px 11px', marginTop: 12, marginBottom: 12 }}>
                <div style={{ color: T.textSec, fontSize: '0.73rem', lineHeight: 1.7 }}>
                  <span style={{ display: 'inline-block', padding: '1px 6px', borderRadius: 3, background: TAG.offline.bg, color: TAG.offline.fg, border: '1px solid ' + TAG.offline.bd, fontSize: '0.54rem', fontWeight: 800, letterSpacing: '0.07em' }}>OFFLINE</span>
                  {' works with no signal at all. '}
                  <span style={{ display: 'inline-block', padding: '1px 6px', borderRadius: 3, background: TAG.online.bg, color: TAG.online.fg, border: '1px solid ' + TAG.online.bd, fontSize: '0.54rem', fontWeight: 800, letterSpacing: '0.07em' }}>UPDATES ONLINE</span>
                  {' still runs offline — it just refreshes its data when a connection exists. Every line below is tagged.'}
                </div>
              </div>

              <div style={{ ...boxLabel, marginTop: 12, marginBottom: 8 }}>Path &amp; propagation</div>
              {feat('Distance and bearing', 'from two grids. Accepts MGRS, DMS, or decimal lat/lon.', 'f1', 'offline')}
              {feat('DAGR photo scan', 'photograph the DAGR screen and it reads the grid off it. The text recogniser is bundled in the app, not fetched.', 'f1b', 'offline')}
              {feat('True and magnetic bearing', 'the great-circle bearing plus the corrected number to dial into a lensatic compass, from a World Magnetic Model carried on the device.', 'f2a', 'offline')}
              {feat('Back azimuth', 'the bearing the distant station aims back at you.', 'f2', 'offline')}
              {feat('Compass', 'phone magnetometer with your target bearing marked on the dial and a turn-left / turn-right cue. Opens without a calculation so it works as a standalone compass — an aid to a lensatic, not a replacement.', 'f2b', 'offline')}
              {feat('Propagation mode', 'ground wave, NVIS, single-hop or multi-hop DX, chosen from the path length.', 'f3', 'offline')}
              {feat('Terrain-aware takeoff angle', 'raised to clear a ridgeline near your position OR near the far station, flattened over ocean, adjusted for desert. Ground height comes from real elevation data (SRTM and other public sets): ~4 km detail for the whole world carried inside the app, working with no signal from the first launch, over a ~28 km world grid — every ridge on Earth is found the same way, not only ones someone drew a box around. Land vs sea from a real 1° coastline map.', 'f4', 'offline')}
              {feat('Hop analysis', 'which layer, how many hops, where the bounce points fall.', 'f5', 'offline')}

              <div style={{ ...boxLabel, marginTop: 12, marginBottom: 8 }}>Antenna build</div>
              {feat('Nine antenna types', 'dipole, inverted-V, NVIS variants, sloper, EFHW, vertical, longwire, delta loop — each with build steps and reference photos.', 'f6', 'offline')}
              {feat('Cut lengths for your wire', 'velocity factor by conductor material AND gauge — bare, stranded, insulated, CCS, galvanized, stainless, salvage iron, even speaker wire.', 'f7', 'offline')}
              {feat('Computed apex height', 'the mast height that puts your radiation where this path needs it — checked against whether quarter-wave legs can physically reach it, with what to do when they cannot.', 'f8', 'offline')}
              {feat('Geometry planner', 'apex angle, leg slope, stake distances and total footprint.', 'f9', 'offline')}

              <div style={{ ...boxLabel, marginTop: 12, marginBottom: 8 }}>Frequency</div>
              {feat('Transmit power', 'set it the way the radio is labelled — LOW/MED/HIGH/GLOBAL on a PRC-160, VRC for the 150 W amp, or type your actual wattage for the USER level. Power moves the LUF, the floor where the ionosphere absorbs you, and going from manpack GLOBAL to the 150 W amp buys roughly a third off it, not seven and a half times. It does NOT move the MUF: above that, more watts just follow the signal into space. Tells you outright when no frequency will close the path at the power you have.', 'f10c', 'offline')}
              {feat('Aims at the right frequency', 'the FOT is defined as the frequency that works 9 days in 10, and the textbook shortcut for it \u2014 85% of the MUF \u2014 aims too high: measured against VOACAP it delivers about 82%, so a link built on it fails nearer one day in five than one in ten. This app uses the measured figure, 77%.', 'f10e', 'offline')}
              {feat('Frequency check', 'MUF, FOT and LUF for this path and hour, and a verdict on the frequency you were assigned — with an alternate to request if it will not propagate.', 'f10', 'offline')}
              {feat('Every bounce checked', 'a long shot does not touch the ionosphere once. The app works out where each hop reflects, what time of day and what season it is at each of those places, and caps the path at the weakest one — then shows you which bounce is the problem.', 'f10d', 'offline')}
              {feat('Season and latitude', 'the ionosphere is not the same in July over Finland as it is in July over New Zealand. Pick the month and the app computes where the sun actually is over the point your signal reflects off, then adds the magnetic-latitude and winter-anomaly corrections the sun alone cannot explain. Handles a polar summer where the sun never sets. No lookup tables, no connection.', 'f10b', 'offline')}
              {feat('24-hour forecast', 'the same numbers in 4-hour Zulu blocks so comm windows can be planned a day out, for any month you pick.', 'f11', 'offline')}
              {feat('Next window', 'when a path is closed, it says when it opens — "OPENS ~0430Z (in ~3 h)" — instead of making you read the table.', 'f11b', 'offline')}
              {feat('SOI mode', 'enter your assigned frequencies once; for any path they are ranked — which closes now, which opens at what hour, which never will at your power. The actual field question.', 'f11c', 'offline')}
              {feat('Space weather', 'solar flux and Kp from NOAA, which sharpen the frequency numbers. This is the one feature that reaches the network: with a signal it refreshes, without one it uses the last reading it saw or a documented default. Nothing stops working.', 'f12', 'online')}

              <div style={{ ...boxLabel, marginTop: 12, marginBottom: 8 }}>Field workflow</div>
              {feat('Saved shots', 'keep the day\u2019s link plans on the device.', 'f13', 'offline')}
              {feat('Comm-card export', 'any plan as a plain-text card — DTG, grids, distance, bearing (true and magnetic), wire, geometry, frequency window, and the power and month behind the numbers.', 'f14', 'offline')}
              {feat('QR handoff', 'show any plan as a QR code; another operator scans it and their app opens pre-filled — grids, frequency, wire, power and month all carried. No typing under a poncho. (On iPhone the scan opens Safari, so the receiver needs a connection or one prior visit in Safari; an installed Android app opens it offline.)', 'f14b', 'offline')}
              {feat('Field truth log', 'one tap after a shot — it closed, or it didn’t — records the app’s prediction beside what actually happened, plus a note. Export the card and send it back: your real paths become the validation data no lab study can produce.', 'f14c', 'offline')}
              {feat('Red-light night mode', 'the NIGHT button up top turns the whole app red-on-black to preserve dark adaptation. The QR stays scannable — it deliberately sits above the red veil.', 'f14d', 'offline')}
              {feat('The app itself', 'installs to the home screen and runs with no account and no connection — fonts and the text recogniser are carried locally. Its complete network footprint, stated in full: the NOAA space-weather refresh, the update check against its own site, and a one-time anonymous install ping on first launch (a bare fetch of a file from the app’s own GitHub, nothing attached, so the author can count installs)' + (AUTO_REPORTS_LIVE ? ' — and, only if you opt in from the Field Truth Log, one row per logged shot to the author’s results spreadsheet, with no grids unless you turn them on' : '') + (ROSTER_LIVE ? '; and, only if you fill it in rather than SKIP, a one-time user-list entry (the name, rank, unit and MOS you typed, the kind of app, its version and the date — never a location) to the author’s spreadsheet' : '') + '. All of them fail silently offline; none carry coordinates or any identifier unless you choose to include grids.', 'f15', 'offline')}

              <div style={{ ...boxLabel, marginTop: 14, marginBottom: 8, color: T.accentText, fontSize: '0.64rem' }}>Where the math comes from</div>
              <div style={{ color: T.textBody, fontSize: '0.76rem', lineHeight: 1.6, marginBottom: 9 }}>
                None of this is invented. Every formula is standard published radio theory, and the sources are named so you can check the work rather than take it on faith.
              </div>

              <div style={box}>
                <div style={{ color: T.textSec, fontSize: '0.73rem', lineHeight: 1.65 }}>
                  <div style={{ marginBottom: 6 }}><strong style={{ color: T.textPrim }}>Wire lengths</strong> — λ = c ÷ f, scaled by velocity factor. Gauge correction from the ARRL Antenna Book empirical K-factor table (14 AWG baseline, ~0.3–0.5% per gauge step). The familiar 468/f rule is this same formula with bare copper assumed.</div>
                  <div style={{ marginBottom: 6 }}><strong style={{ color: T.textPrim }}>Takeoff angle</strong> — curved-earth reflection geometry, α = atan[(cos θ − R/(R+h)) ÷ sin θ]. Davies, <em>Ionospheric Radio</em>; the same geometry behind the ARRL skip-distance treatment.</div>
                  <div style={{ marginBottom: 6 }}><strong style={{ color: T.textPrim }}>Antenna height</strong> — first elevation lobe at H = λ ÷ (4·sin α), then checked against whether your legs can physically reach it.</div>
                  <div style={{ marginBottom: 6 }}><strong style={{ color: T.textPrim }}>MUF</strong> — the secant law at oblique incidence with Earth curvature, MUF = foF2 ÷ cos φ. FOT = 0.85 × MUF, the standard planning convention.</div>
                  <div style={{ marginBottom: 6 }}><strong style={{ color: T.textPrim }}>Ionosphere</strong> — E, F1 and F2 layer heights and hop limits from published values; foF2 is built from the sun\u2019s actual height over the point your signal reflects off \u2014 the solar zenith angle \u2014 with a lag for how slowly the layer drains after sunset, following Chapman layer theory. Magnetic latitude, the December/perihelion anomaly and the winter anomaly are added on top, because no amount of solar geometry produces those. All measured against VOACAP rather than assumed.</div>
                  <div><strong style={{ color: T.textPrim }}>Space weather</strong> — solar flux and planetary K-index from NOAA's Space Weather Prediction Center, when a connection exists.</div>
                </div>
              </div>

              <div style={{ ...box, borderLeft: '3px solid ' + T.accent }}>
                <div style={{ ...boxLabel, color: T.accentText }}>How it was checked</div>
                <div style={{ color: T.textBody, fontSize: '0.75rem', lineHeight: 1.6 }}>
                  Measured against <strong style={{ color: T.textPrim }}>VOACAP</strong> — the U.S. government's own HF prediction engine, the standard since the 1980s:
                  <div style={{ marginTop: 7, marginBottom: 7 }}>
                    <div>{'▸  Takeoff angles within about 1° of the VOACAP median from 250 to 6000 km — inside VOACAP\u2019s own day, season and solar spread at every distance tested.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  Both halves of the prediction are our own measured tables rather than rules of thumb — the ionosphere from 30,240 VOACAP runs, the path geometry from 12,960 more. Critical frequency is accurate to about ' + (FOF2_SIGMA_TABLE * 100).toFixed(0) + '% and the path geometry to about ' + MFACTOR_ACCURACY_PCT.toFixed(1) + '%, giving a MUF good to about 4% at mid-latitude — 5% pooled across every path type measured, worst case 11% nine times out of ten — checked at sites the tables were never built from.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  Season and latitude checked over six sites from 60° N to 44° S across all twelve months — worldwide MUF error cut from 18% to under 5%.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  Layer heights and single-hop limits checked against closed-form geometry and against which modes VOACAP itself offers, distance by distance.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  Sunrise, sunset and day length checked in BOTH hemispheres — 34° north in June matches 34° south in December exactly.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  The FOT was checked against VOACAP\u2019s day-by-day statistics and corrected \u2014 the textbook \u201c85% of the MUF\u201d actually works about 82% of days, not 90%.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  Long shots are checked at EVERY ionospheric bounce, not just the middle — the weakest bounce caps the path, and on a 10,000 km shot that can be a different hemisphere in the opposite season.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  Arctic paths measured, not assumed — a latitude sweep to 80° plus five real transpolar circuits, through polar day AND polar night. That measurement found a real fault: a safety check meant to catch a corrupted file was instead overruling good polar data with a rougher estimate, and every time it fired the answer came out 46% low. Fixed — error above 60° went from 7.9% to 5.5%, and through polar night from 15.3% to 5.9%, with no change at mid-latitude.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  Known weak spots, stated up front: paths near the magnetic equator are the least accurate, above 80° is the next weakest and runs slightly high, auroral absorption is now modelled from NOAA’s Kp but its severity rests on a single literature anchor rather than a measurement — VOACAP has no storm term to check it against, so treat a storm warning as “expect trouble” rather than a number; your coordinates never leave the device \u2014 the app stores your last position locally so it is there when you open it cold, and since v1.29 an embedded host has to be explicitly authorised before it can read even that; CLEAR SAVED DATA wipes it. And the LUF (lowest usable frequency) has its shape measured but not its scale — treat it as the softest number here. The PATH CLOSED warning was checked against VOACAP over 6,912 cases and never fired falsely, but it only asks whether the ionosphere leaves a window open; it does not check whether your power and antenna can fill it. Measuring it found that the app had been charging a 2,500 km shot the same absorption as a shot across the valley; on long daytime paths the floor it used to quote was far too low.'}</div>
                    <div style={{ marginTop: 4 }}>{'▸  385 automated tests pin every formula so the physics cannot drift as the app changes, plus 102 more that build the app and drive it in a browser — run twice, once against the exact build that deploys — because every bug ever reported from actual use was in the screen, not the math, so the screen is tested too. That suite was proved by putting real reported bugs back in and confirming it caught them.'}</div>
                  </div>
                  The full study, the raw comparison data, and the scripts to re-run the whole thing are published with the source. <strong style={{ color: T.accentText }}>Don't take my word for it — run it yourself.</strong>
                </div>
              </div>

              <div style={{ ...box, marginTop: 12, borderLeft: '3px solid ' + T.warn }}>
                <div style={{ ...boxLabel, color: T.warn }}>What it is not</div>
                <div style={{ color: T.textBody, fontSize: '0.74rem', lineHeight: 1.55 }}>
                  Not a link-budget or full ionospheric model, and not a substitute for your SOI/JCEOI assignment. Propagation figures are statistical monthly-median estimates, not a forecast for one specific hour. Trim for SWR and confirm with the radio before you rely on anything here. The automated browser tests run on a desktop, which has no magnetometer and no touch screen — phone behaviour is still checked by hand, so tell me if something misbehaves on yours.
                </div>
              </div>
            </div>
          )}

          {tab === 2 && (
            <div>
              <div style={{ ...box, borderLeft: '3px solid ' + T.accent }}>
                <div style={boxLabel}>The honest framing</div>
                <div style={{ color: T.textBody, fontSize: '0.76rem', lineHeight: 1.6 }}>
                  The tools the military already has are good — they are just not where the antenna is. This does not claim to beat them. It claims to match the standard where the standard has never been able to go: offline, in your hand, at the point of construction.
                </div>
              </div>

              {cmp('VOACAP', 'The government-standard HF prediction engine since the 1980s. Accurate and trusted.',
                'Desktop software for a trained analyst. Nobody runs VOACAP kneeling next to a wire spool. This app agrees with VOACAP to about 1\u00b0 on takeoff angle across 250\u20136000 km, 1% on critical frequency and 4\u20135% on MUF \u2014 offline, on a phone, in milliseconds. Every study and every reproduction script ships with the source, so the claim is checkable rather than asserted.', 'c1')}

              {cmp('Comm planning suites', 'Planner-grade propagation and link tools at the S-6 level.',
                'Laptop tools for planners. Their output reaches the operator as a frequency assignment \u2014 not as \u201ccut 19 ft 8 in per leg, apex at 16 ft.\u201d', 'c2')}

              {cmp('Rules of thumb in the field', 'The shortcuts everyone actually uses \u2014 \u201caim at 85% of the MUF\u201d, \u201cF2 tops out around 4000 km\u201d.',
                'Measured against VOACAP, several of them are wrong in ways that cost you a link. 85% of the MUF works about 82 days in 100, not 90 \u2014 the real 9-in-10 frequency is 77%. This app carries the measured figures and shows what they mean in days.', 'c5')}

              {cmp('The Antenna Handbook', 'The doctrinal antenna reference. Excellent theory.',
                'A static book of formulas and generic figures \u2014 \u201c468/f\u201d, \u201c30\u201340 ft\u201d. No path-specific computation, no wire-material correction, no check that what it tells you to build is physically buildable. This app is that math, executed for your exact path and your exact wire.', 'c3')}

              {cmp('ALE / 3G HF radios', 'The radio finds a workable frequency automatically.',
                'ALE optimises whatever the antenna hands it. It cannot fix a wire cut wrong, hung at the wrong height, or made from uncorrected steel. Antenna geometry is the input ALE depends on \u2014 and the part still done from memory.', 'c4')}

              {cmp('Senior operator experience', 'The real legacy system, and still the best one.',
                'Non-scalable, unevenly distributed, and thinning after twenty years of leaning on satellites. This is that experience written down, tested, and issued to everyone.', 'c5')}

              <div style={{ ...boxLabel, marginTop: 14, marginBottom: 8 }}>Where it genuinely leads</div>
              {feat('Point of need', 'the only one of these that works at the antenna site: phone, offline, grids to cut lengths in under a minute.', 'w1', 'none')}
              {feat('Field-expedient wire', 'velocity factor for salvage iron, galvanized fence wire, speaker wire, by core and gauge. Planning tools assume catalog antennas.', 'w2', 'none')}
              {feat('Buildability check', 'it does not just give the radiation-optimal height \u2014 it checks whether your legs can reach it, and tells you the buildable maximum and what you lose.', 'w3', 'none')}
              {feat('EMCON-clean', 'no account, no server of its own, no third-party CDN, no analytics service; the OCR engine and fonts are bundled, not fetched. Its entire network footprint is ' + ['three', 'four', 'five'][(AUTO_REPORTS_LIVE ? 1 : 0) + (ROSTER_LIVE ? 1 : 0)] + ' fail-silent fetches — NOAA space weather, the update check, a one-time anonymous install count on first launch' + (AUTO_REPORTS_LIVE ? ', opt-in field reports with no grids by default' : '') + (ROSTER_LIVE ? ', and an optional one-time user-list entry (SKIP sends nothing)' : '') + ' — none of which carry any data about you unless you opt in and choose to. In airplane mode nothing transmits and everything works.', 'w4', 'none')}
              {feat('It teaches', 'formulas are shown, not hidden \u2014 the same tool trains and fields.', 'w5', 'none')}

              <div style={{ color: T.textMute, fontSize: '0.7rem', lineHeight: 1.55, marginTop: 10, fontStyle: 'italic' }}>
                Validation methodology, comparison data and reproduction scripts are published with the source at github.com/Tzeke000/hfcal.
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── DAGR INSTRUCTIONS ─────────────────────────────────────────────────────────
function DAGRInstructions() {
  var [open, setOpen] = useState(false);
  var [tab, setTab] = useState(0);

  var tabBtn = function(label, idx) {
    return (
      <button onClick={function() { setTab(idx); }} style={{ flex: 1, padding: '10px 2px', background: tab === idx ? T.accent : T.bg, color: tab === idx ? '#0e1409' : T.textSec, border: '1.5px solid ' + (tab === idx ? T.accent : T.borderHi), borderRadius: 5, fontSize: '0.72rem', fontWeight: 800, cursor: 'pointer', letterSpacing: '0.04em', textTransform: 'uppercase' }}>
        {label}
      </button>
    );
  };

  var stepRow = function(n, bold, desc, key) {
    return (
      <div key={key} style={{ display: 'flex', gap: 12, marginBottom: 10 }}>
        <div style={{ minWidth: 22, height: 22, background: T.accentDim, border: '1px solid ' + T.borderHi, borderRadius: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', color: T.accentText, fontWeight: 700, fontSize: '0.68rem', flexShrink: 0 }}>{n}</div>
        <div style={{ paddingTop: 2 }}>
          <span style={{ color: T.textPrim, fontWeight: 600, fontSize: '0.82rem' }}>{bold}</span>
          <span style={{ color: T.textBody, fontSize: '0.82rem' }}>{' — ' + desc}</span>
        </div>
      </div>
    );
  };

  return (
    <div className="usmc-card" style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.84rem', letterSpacing: '0.04em' }}>Get Coords From Your DAGR</div>
          <div style={{ color: T.textMute, fontSize: '0.72rem', marginTop: 2 }}>Step-by-step button sequence</div>
        </div>
        <button onClick={function() { setOpen(!open); }} style={{ background: open ? T.accentDim : T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '6px 16px', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.06em' }}>
          {open ? 'CLOSE' : 'OPEN'}
        </button>
      </div>

      {open && (
        <div style={{ marginTop: 14 }}>
          <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
            {tabBtn('Switch DAGR to Lat/Lon', 0)}
            {tabBtn('All Accepted Formats', 1)}
          </div>

          {tab === 0 && (
            <div>
              <div style={{ background: T.bg, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '10px 12px', marginBottom: 14, fontSize: '0.8rem', color: T.textSec, borderLeft: '3px solid ' + T.accent }}>
                <span style={{ color: T.accentText, fontWeight: 700 }}>SHORTCUT:</span> You don't have to switch the DAGR at all — just paste the MGRS grid (e.g. 15T XG 11897e 53935n) directly into the location field. This app converts it automatically.
              </div>
              {stepRow(1, 'Hold POS/PAGE', 'Hold the POS/PAGE key until the Present Position page appears.', 's1')}
              {stepRow(2, 'Press BRT/MENU', 'Press BRT/MENU to open the page menu.', 's2')}
              {stepRow(3, 'Select Coord/Grid', 'Use arrows to highlight "Select Coord/Grid", press WP/ENTER.', 's3')}
              {stepRow(4, 'Choose your format', 'Scroll to format, press WP/ENTER. Three lat/lon options available.', 's4')}
              {stepRow(5, 'Done — read your coords', 'Present Position now shows lat/lon. Keep datum WGS-84.', 's5')}
              <div style={{ padding: '16px 18px 18px' }}>
                {[
                  { label: 'L/L DMS', sub: 'Degrees, Minutes, Seconds', ex: 'N34 25 12 W112 30 15', rec: true },
                  { label: 'L/L dm', sub: 'Degrees, Decimal Minutes', ex: 'N34 25.200 W112 30.250', rec: false },
                  { label: 'L/L Deg', sub: 'Decimal Degrees', ex: 'N34.42000 W112.50417', rec: false },
                ].map(function(f) {
                  return (
                    <div key={f.label} style={{ background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '9px 12px', marginBottom: 8, fontSize: '0.8rem' }}>
                      <span style={{ color: T.textPrim, fontWeight: 700 }}>{f.label}</span>
                      {f.rec && <span style={{ marginLeft: 8, background: T.accentDim, color: T.accentText, fontSize: '0.6rem', padding: '2px 7px', borderRadius: 4, fontWeight: 700, letterSpacing: '0.07em' }}>RECOMMENDED</span>}
                      <span style={{ color: T.textMute, marginLeft: 6 }}>{f.sub}</span>
                      <div style={{ color: T.textSec, marginTop: 3, fontFamily: 'monospace' }}>{f.ex}</div>
                    </div>
                  );
                })}
              </div>
              <div style={{ color: T.textMute, fontSize: '0.75rem', marginTop: 8 }}>Keep datum on WGS-84. Check via BRT/MENU → "Select Datum" → scroll to WGS-84.</div>
            </div>
          )}

          {tab === 1 && (
            <div style={{ fontSize: '0.8rem' }}>
              <div style={{ color: T.textBody, marginBottom: 10 }}>All formats below work in the location fields — paste directly or type.</div>
              <div style={{ background: T.bg, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '10px 12px', marginBottom: 12, color: T.textSec, borderLeft: '3px solid ' + T.accent }}>
                <span style={{ color: T.accent, fontWeight: 700 }}>DAGR:</span> Defaults to MGRS (e.g. 15T XG 11897e 53935n). Paste directly. In lat/lon mode, colons between D:M:S. East-only lon over 180 auto-converts.
              </div>
              {[
                { src: 'MGRS / DAGR', rows: ['15T XG 11897e 53935n', '15T XG 11897 53935', '15TXG1189753935'] },
                { src: 'DAGR Lat/Lon Modes', rows: ['N 39:11:24.3 W 077:30:15.0', 'N 39:11:24.3 E 236:50:10.0', 'N 39:11.405 W 077:30.250', 'N 39.19008 E 282.49583'] },
                { src: 'Standard DMS', rows: ['34 25 12 N, 112 30 15 W', '34 25.200 N, 112 30.250 W'] },
                { src: 'Decimal Degrees', rows: ['25.00000 N, 77.40000 W', '25.00000, -77.40000'] },
              ].map(function(group) {
                return (
                  <div key={group.src} style={{ marginBottom: 10 }}>
                    <div style={{ color: T.accentText, fontWeight: 600, fontSize: '0.78rem', marginBottom: 6, letterSpacing: '0.04em' }}>{group.src}</div>
                    {group.rows.map(function(r) {
                      return <div key={r} style={{ fontFamily: 'monospace', color: T.textSec, background: T.bg, padding: '5px 10px', borderRadius: 4, marginBottom: 4, fontSize: '0.82rem', border: '1px solid ' + T.border }}>{r}</div>;
                    })}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ── LOCATION INPUT ─────────────────────────────────────────────────────────────
function LocationInput({ label, value, onChange, parsed, error }) {
  var fileRef = useRef(null);
  var [scanning, setScanning] = useState(false);
  // Feedback for the OCR path. It used to fail completely silently: offline,
  // the button said "Scanning..." then reverted with no coordinate and no
  // explanation, which is the worst possible behaviour in the field.
  var [scanMsg, setScanMsg] = useState(null);
  // Which scan is current. A second photo picked while the first was still
  // being read started a second OCR run, and whichever finished LAST wrote the
  // field — often the older photo. Only the newest scan may report.
  var scanSeqRef = useRef(0);

  function handleScan() {
    if (scanning) return;
    setScanMsg(null);
    if (fileRef.current) fileRef.current.click();
  }

  function handleFileChange(e) {
    var file = e.target.files && e.target.files[0];
    if (!file) return;
    var seq = ++scanSeqRef.current;
    function current() { return seq === scanSeqRef.current; }
    setScanning(true);
    setScanMsg(null);
    // The OCR engine does not always reject when it fails to load (a missing
    // language file left Android on "Scanning..." forever). A scan that has
    // not answered in 60 s is over: say so, and ignore anything it says later.
    var giveUp = setTimeout(function() {
      if (!current()) return;
      scanSeqRef.current += 1;
      if (_worker) { try { _worker.terminate(); } catch (err) { /* already gone */ } _worker = null; }
      setScanMsg({ ok: false, text: 'The scan did not finish. Type or paste the grid instead.' });
      setScanning(false);
    }, 60000);
    // The OCR engine, its WASM core and the English model are all vendored in
    // public/ocr/ and precached by the service worker, so scanning works with
    // no network — same as every other feature. (It used to be pulled from a
    // CDN at first use, which meant the one thing you would reach for in the
    // field was the one thing that did not work there.)
    var ocrBase = new URL(import.meta.env.BASE_URL + 'ocr/', window.location.href).href;
    var _worker = null;
    import('tesseract.js').then(function(mod) {
      var Tesseract = mod.default || mod;
      // createWorker (not the recognize() shorthand) is the API that honours
      // local asset paths — the shorthand silently falls back to the CDN.
      return Tesseract.createWorker('eng', 1, {
        workerPath: ocrBase + 'worker.min.js',
        // Pin the universal (non-SIMD) LSTM core explicitly. Left as a
        // directory, tesseract probes for a relaxed-SIMD build we do not
        // ship and 404s; one core keeps the offline payload to a single
        // file that runs on any device.
        corePath: ocrBase + 'tesseract-core-lstm.wasm.js',
        langPath: ocrBase,
        // Android's packager unzips .gz assets and drops the extension, so
        // inside the APK the language file is ocr/eng.traineddata and asking
        // for eng.traineddata.gz was a 404 — the DAGR scan hung forever on
        // Android (found on the emulator, v1.65). The website keeps the .gz.
        gzip: !isNativeApp(),
        logger: function() {},
      });
    }).then(function(worker) {
      _worker = worker;
      return worker.recognize(file);
    }).then(function(result) {
      clearTimeout(giveUp);
      if (_worker) { try { _worker.terminate(); } catch (e) {} _worker = null; }
      if (!current()) return;
      var text = result && result.data && result.data.text ? result.data.text : '';
      var coord = extractCoordFromOCR(text);
      if (coord) {
        onChange(coord);
        setScanMsg({ ok: true, text: 'Read from image — check it against the DAGR before transmitting.' });
      } else {
        setScanMsg({ ok: false, text: 'No grid found in that image. Type or paste it instead.' });
      }
      setScanning(false);
    }).catch(function() {
      clearTimeout(giveUp);
      if (_worker) { try { _worker.terminate(); } catch (e) {} _worker = null; }
      if (!current()) return;
      setScanMsg({ ok: false, text: 'Could not read that image. Type or paste the grid instead.' });
      setScanning(false);
    });
    e.target.value = '';
  }

  var inputClass = 'usmc-input' + (error ? ' usmc-input-error' : (parsed && !isNaN(parsed.lat) ? ' usmc-input-ok' : ''));

  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <label style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.85rem', letterSpacing: '0.05em', textTransform: 'uppercase' }}>{label}</label>
        <button onClick={handleScan} disabled={scanning} style={{ background: T.oliveDim, color: T.textSec, border: '1px solid #2a3a1a', borderRadius: 3, padding: '3px 10px', fontSize: '0.75rem', cursor: scanning ? 'default' : 'pointer', opacity: scanning ? 0.7 : 1 }}>
          {scanning ? 'Scanning...' : 'Scan DAGR'}
        </button>
      </div>
      <input
        type="file"
        accept="image/*"
        capture="environment"
        ref={fileRef}
        style={{ display: 'none' }}
        onChange={handleFileChange}
      />
      <input
        className={inputClass}
        type="text"
        value={value}
        onChange={function(e) { onChange(e.target.value); }}
        placeholder="e.g. 15T XG 11897e 53935n or N 39:11:24.3 W 077:30:15"
      />
      {error && <div style={{ color: T.warn, fontSize: '0.72rem', marginTop: 5, letterSpacing: '0.02em' }}>{error}</div>}
      {scanMsg && (
        <div style={{ color: scanMsg.ok ? T.accentText : T.warn, fontSize: '0.72rem', marginTop: 5, lineHeight: 1.45 }}>
          {scanMsg.text}
        </div>
      )}
      {!error && parsed && !isNaN(parsed.lat) && (
        <div style={{ color: T.textSec, fontSize: '0.72rem', marginTop: 6, fontFamily: 'monospace', letterSpacing: '0.02em' }}>
          {/* Hemisphere from the sign — this line used to hardcode N/E, which
              mislabelled every southern latitude and western longitude. */}
          {Math.abs(parsed.lat).toFixed(5) + (parsed.lat >= 0 ? ' N, ' : ' S, ')
            + Math.abs(parsed.lon).toFixed(5) + (parsed.lon >= 0 ? ' E' : ' W')}
        </div>
      )}
    </div>
  );
}

// ── LENGTH TABLE ───────────────────────────────────────────────────────────────
function LengthTable({ label, meters }) {
  var l = toLengths(meters);
  return (
    <div style={{ marginBottom: 10 }}>
      <div style={{ color: T.textMute, fontSize: '0.6rem', fontWeight: 600, letterSpacing: '0.1em', textTransform: 'uppercase', marginBottom: 6 }}>{label}</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
        <div className="usmc-stat">
          <div className="usmc-stat-label">Feet / Inches</div>
          <div className="usmc-stat-val">{l.ftIn}</div>
        </div>
        <div className="usmc-stat">
          <div className="usmc-stat-label">Meters</div>
          <div className="usmc-stat-val">{l.m + ' m'}</div>
        </div>
      </div>
    </div>
  );
}



// ── IMAGE CAROUSEL ─────────────────────────────────────────────────────────────
// Reliable carousel with:
//  - Always 3 images per antenna (looping if fewer)
//  - Left/right arrow buttons with 44px+ touch targets
//  - Counter pill (e.g. "2 / 3") in upper right
//  - Tappable dot indicators with 44px hit areas
//  - Touch swipe support
//  - Caption rendered below
//  - Lazy-loaded images for perf
function ImageCarousel({ imageKey }) {
  var images = ANTENNA_IMAGES[imageKey] || [];
  var [idx, setIdx] = useState(0);
  var touchStartX = useRef(null);
  var touchStartY = useRef(null);

  if (!images.length) return null;

  var n = images.length;
  var safeIdx = ((idx % n) + n) % n;
  var img = images[safeIdx];

  var go = function(delta) {
    setIdx(function(prev) { return ((prev + delta) % n + n) % n; });
  };
  var goTo = function(i) { setIdx(i); };

  var onTouchStart = function(e) {
    if (e.touches && e.touches[0]) {
      touchStartX.current = e.touches[0].clientX;
      touchStartY.current = e.touches[0].clientY;
    }
  };
  var onTouchEnd = function(e) {
    if (touchStartX.current === null) return;
    var endX = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientX : null;
    var endY = e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY : null;
    if (endX === null) return;
    var dx = endX - touchStartX.current;
    var dy = endY !== null ? Math.abs(endY - touchStartY.current) : 0;
    // Only treat as swipe if horizontal motion dominates and exceeds threshold
    if (Math.abs(dx) > 40 && Math.abs(dx) > dy) {
      if (dx < 0) go(1); else go(-1);
    }
    touchStartX.current = null;
    touchStartY.current = null;
  };

  return (
    <div style={{ borderTop: '1px solid ' + T.border, background: T.surface }}>
      <div
        className="usmc-carousel"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
      >
        <img
          key={img.url + '-' + safeIdx}
          src={img.url}
          alt={img.caption}
          className="usmc-carousel-img"
          loading="lazy"
          draggable={false}
        />

        {n > 1 && (
          <>
            <button
              type="button"
              aria-label="Previous image"
              className="usmc-carousel-btn usmc-carousel-btn-left"
              onClick={function() { go(-1); }}
            >
              {'\u2039'}
            </button>
            <button
              type="button"
              aria-label="Next image"
              className="usmc-carousel-btn usmc-carousel-btn-right"
              onClick={function() { go(1); }}
            >
              {'\u203A'}
            </button>
            <div className="usmc-carousel-counter">
              {(safeIdx + 1) + ' / ' + n}
            </div>
          </>
        )}
      </div>

      {n > 1 && (
        <div className="usmc-carousel-dots" role="tablist" aria-label="Image navigation">
          {images.map(function(_, i) {
            return (
              <button
                key={i}
                type="button"
                className="usmc-carousel-dot-hit"
                aria-label={'Show image ' + (i + 1) + ' of ' + n}
                aria-current={i === safeIdx ? 'true' : 'false'}
                onClick={function() { goTo(i); }}
              >
                <span
                  className={'usmc-carousel-dot' + (i === safeIdx ? ' usmc-carousel-dot-active' : '')}
                />
              </button>
            );
          })}
        </div>
      )}

      <div style={{ padding: '8px 14px 14px', color: T.textMute, fontSize: '0.72rem', lineHeight: 1.5, fontStyle: 'italic' }}>
        {img.caption}
      </div>
    </div>
  );
}


// ── INVERTED-V GEOMETRY CALCULATOR ────────────────────────────────────────────
function InvVGeoCalc({ legMeters, isNVIS, suggestedApexFt, legEndM }) {
  // Apex height drives everything.
  // leg angle from horizontal = asin(apexH / legLen)
  // stake distance from pole base = cos(legAngle) * legLen
  // apex angle (between legs) = 180 - 2*legAngle (deg from horiz)
  // takeoff angle: set by HEIGHT — first lobe at asin(wl / 4h), straight up
  // until the apex passes a quarter wave. The same formula as the Optimal Apex
  // Height box on this card (v1.69; it used to read 90 minus the leg slope,
  // so the two boxes disagreed and lowering the apex "lowered" the angle).

  var legFt = legMeters * 3.28084;
  var defaultApexFt = isNVIS ? 9 : 25;
  // Seed with the path-optimized apex when the card computed one, clamped
  // below the leg length so the planner starts in its valid range.
  if (typeof suggestedApexFt === 'number' && isFinite(suggestedApexFt) && suggestedApexFt > 0) {
    // Valid window is (leg-end height, leg-end height + leg length): the legs
    // anchor at the end height, so both bounds shift up with it.
    var _endFt0 = ((typeof legEndM === 'number' && isFinite(legEndM) && legEndM >= 0) ? legEndM : 0.0762) * 3.28084;
    defaultApexFt = Math.min(Math.round(suggestedApexFt), Math.floor(_endFt0 + legFt - 1));
    defaultApexFt = Math.max(defaultApexFt, Math.ceil(_endFt0 + 1));
  }
  var [apexFtStr, setApexFtStr] = useState(String(defaultApexFt));
  // Re-seed when the path-optimized apex changes (frequency/location edits
  // recompute live, and this component stays mounted across those changes).
  // Only overwrite while the field still holds a previously seeded value, so
  // a number the operator typed is never clobbered.
  var seededRef = useRef(String(defaultApexFt));
  useEffect(function() {
    var next = String(defaultApexFt);
    if (next === seededRef.current) return;
    setApexFtStr(function(cur) { return cur === seededRef.current ? next : cur; });
    seededRef.current = next;
  }, [defaultApexFt]);

  var apexFt = parseFloat(apexFtStr);
  var apexM = apexFt / 3.28084;
  // The legs anchor at the leg-end height, not at the ground. Measuring the
  // slope from the ground overstated the leg angle — and disagreed with the
  // Optimal Apex Height box on this same card, which gets it right.
  var endM = (typeof legEndM === 'number' && isFinite(legEndM) && legEndM >= 0) ? legEndM : 0.0762;
  var endFt = endM * 3.28084;
  var riseM = apexM - endM;
  var valid = !isNaN(apexFt) && riseM > 0 && riseM < legMeters;

  var legAngleDeg = valid ? (Math.asin(riseM / legMeters) * 180 / Math.PI) : null;
  var apexAngleDeg = valid ? (180 - 2 * legAngleDeg) : null;
  var stakeFt = valid ? (Math.cos(legAngleDeg * Math.PI / 180) * legFt) : null;
  var stakeM = valid ? (Math.cos(legAngleDeg * Math.PI / 180) * legMeters) : null;
  var spreadFt = valid ? stakeFt * 2 : null;
  var spreadM = valid ? stakeM * 2 : null;
  var takeoffDeg = valid ? (apexM <= legMeters ? 90 : Math.asin(legMeters / apexM) * 180 / Math.PI) : null;

  // Status
  var status = null;
  if (valid) {
    if (isNVIS) {
      if (apexM > legMeters * 1.05) status = { color: T.warn, msg: 'Too high for NVIS: past a quarter wave (' + legFt.toFixed(0) + ' ft) the signal stops going straight up.' };
      else if (apexAngleDeg < 70) status = { color: '#a87a4a', msg: 'Apex angle < 70° — legs too steep, signal cancellation risk.' };
      else status = { color: T.accent, msg: 'GOOD — apex angle ' + apexAngleDeg.toFixed(1) + '°. Below a quarter wave, so it fires straight up. NVIS effective.' };
    } else {
      if (apexAngleDeg < 70) status = { color: T.warn, msg: 'Apex angle < 70° — legs near-vertical, signal cancellation risk. Lower the apex or move the stakes out.' };
      else if (apexAngleDeg > 110) status = { color: T.textMute, msg: 'Apex angle > 110° — nearly a flat dipole. Fine if that is all the height you have.' };
      else status = { color: T.accent, msg: 'GOOD — apex angle ' + apexAngleDeg.toFixed(1) + '° (≈' + takeoffDeg.toFixed(0) + '° takeoff). Optimal 90°.' };
    }
  }

  var rowStyle = { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, marginBottom: 10 };
  var cellStyle = { background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '9px 10px' };
  var labelStyle = { color: T.textMute, fontSize: '0.58rem', fontWeight: 600, letterSpacing: '0.08em', textTransform: 'uppercase', marginBottom: 3 };
  var valStyle = { color: T.textPrim, fontWeight: 700, fontSize: '0.95rem' };

  return (
    <div style={{ borderTop: '1px solid ' + T.border, padding: '16px 18px 18px', background: T.bg }}>
      <div style={{ fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: T.textMute, marginBottom: 12 }}>
        {'Geometry Planner'}
      </div>
      <div style={{ marginBottom: 10 }}>
        <div style={{ color: T.textSec, fontSize: '0.7rem', fontWeight: 600, letterSpacing: '0.08em', marginBottom: 6, textTransform: 'uppercase' }}>Apex Height (ft)</div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            type="number"
            min="1"
            max={Math.floor(legFt - 0.1)}
            value={apexFtStr}
            onChange={function(e) { setApexFtStr(e.target.value); }}
            className="usmc-input"
            style={{ maxWidth: 120 }}
            placeholder={'e.g. ' + defaultApexFt}
          />
          <div style={{ color: T.textSec, fontSize: '0.78rem' }}>
            {valid ? '= ' + apexM.toFixed(2) + ' m' : ''}
          </div>
        </div>
        {!valid && apexFtStr !== '' && (
          <div style={{ color: T.warn, fontSize: '0.72rem', marginTop: 5 }}>
            {'Must be above the leg-end height (' + endFt.toFixed(1) + ' ft) and under ' + Math.floor(endFt + legFt) + ' ft (leg ends + leg length)'}
          </div>
        )}
      </div>

      {valid && (
        <div>
          <div style={rowStyle}>
            <div style={cellStyle}>
              <div style={labelStyle}>APEX ANGLE</div>
              <div style={valStyle}>{apexAngleDeg.toFixed(1) + '°'}</div>
              <div style={{ color: T.textMute, fontSize: '0.6rem' }}>between legs</div>
            </div>
            <div style={cellStyle}>
              <div style={labelStyle}>LEG SLOPE</div>
              <div style={valStyle}>{legAngleDeg.toFixed(1) + '°'}</div>
              <div style={{ color: T.textMute, fontSize: '0.6rem' }}>from horizontal</div>
            </div>
            <div style={cellStyle}>
              <div style={labelStyle}>TAKEOFF ANGLE</div>
              <div style={valStyle}>{'~' + takeoffDeg.toFixed(0) + '°'}</div>
              <div style={{ color: T.textMute, fontSize: '0.6rem' }}>above horizon</div>
            </div>
          </div>
          <div style={rowStyle}>
            <div style={{ ...cellStyle }}>
              <div style={labelStyle}>STAKE DIST (each side)</div>
              <div style={valStyle}>{stakeFt.toFixed(1) + ' ft'}</div>
              <div style={{ color: T.textSec, fontSize: '0.78rem', marginTop: 2 }}>{stakeM.toFixed(2) + ' m'}</div>
            </div>
            <div style={{ ...cellStyle, gridColumn: 'span 2' }}>
              <div style={labelStyle}>TOTAL SPREAD (tip to tip)</div>
              <div style={valStyle}>{spreadFt.toFixed(1) + ' ft'}</div>
              <div style={{ color: T.textSec, fontSize: '0.78rem', marginTop: 2 }}>{spreadM.toFixed(2) + ' m'}</div>
            </div>
          </div>
          {status && (
            <div style={{ background: T.bg, border: '1px solid ' + T.border, borderRadius: 6, padding: '10px 12px', fontSize: '0.78rem', color: status.color, lineHeight: 1.55, marginTop: 4 }}>
              {status.msg}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// CompassCard now lives in components/CompassCard.jsx.

// ── FREQUENCY FORECAST CARD ───────────────────────────────────────────────────
// 24-hour MUF / FOT / LUF in 4-hour Zulu blocks, so an operator can plan comm
// windows instead of only checking the current moment. Same collapsible
// pattern as the DAGR and About cards. Fully offline.
function FreqForecastCard({ results, freqStr, month, onMonth, pathCtx, txWatts, onWatts }) {
  var [open, setOpen] = useState(false);
  // Same staleness as the Frequency Check panel: the NOW band was pinned to
  // whenever the card last rendered. Tick once a minute while open.
  var [, setClockTick] = useState(0);
  useEffect(function() {
    if (!open) return;
    var id = setInterval(function() { setClockTick(function(t) { return t + 1; }); }, 60000);
    return function() { clearInterval(id); };
  }, [open]);
  var freqMHz = parseFloat(freqStr);
  var hasFreq = !isNaN(freqMHz) && freqMHz > 0;

  var blocks = null, best = null, usingDefault = true;
  if (results && pathCtx) {
    var now = new Date();
    blocks = frequencyForecast({
      takeoffDeg: results.directive.mufTakeoffDeg,
      layerKm: HOP.F2.hKm,
      midLon: pathCtx.midLon,
      latDeg: pathCtx.midLat,
      magLatDeg: pathCtx.magLatDeg,
      modipDeg: pathCtx.modipDeg,
      ends: pathCtx.ends,
      bounces: pathCtx.bounces,
      hops: pathCtx.hops,
      distKm: results.geo.distKm,
      txWatts: txWatts,
      month: month,
      sfi: cachedSFI(), kp: cachedKp(),
      freqMHz: hasFreq ? freqMHz : null,
      blockHours: 4,
      nowUtcHour: now.getUTCHours() + now.getUTCMinutes() / 60,
    });
    usingDefault = cachedSFI() === null;
    if (blocks && hasFreq) best = bestBlocks(blocks, freqMHz);
  }

  // Device offset so each Zulu block can also be shown in the operator's local time
  var offset = -new Date().getTimezoneOffset() / 60;
  function localOf(z) { return ((z + offset) % 24 + 24) % 24; }
  function hh(h) { return String(Math.floor(h)).padStart(2, '0'); }
  // Half-hour and 45-minute zones exist (India, Iran, Newfoundland, Nepal…).
  // Flooring the hour put every local label silently 30-45 minutes off there.
  function hhLocal(h) {
    var mins = Math.round((h % 1) * 60);
    if (mins === 60) { mins = 0; h = h + 1; }
    return String(Math.floor(h) % 24).padStart(2, '0') + (mins ? ':' + String(mins).padStart(2, '0') : '');
  }

  var SHORT = { good: 'GOOD', near_muf: 'NEAR MUF', low: 'ABSORB', above_muf: 'ABOVE MUF', below_luf: 'BELOW LUF' };
  function vColor(c) {
    return c === 'good' ? T.accent : c === 'near_muf' ? '#c8a24a'
         : c === 'low' ? '#a8a86a' : T.warn;
  }

  var cell = { fontSize: '0.78rem', fontWeight: 700, textAlign: 'center' };

  return (
    <div className="usmc-card" style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
        <div>
          <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.84rem', letterSpacing: '0.04em' }}>24-Hour Frequency Forecast</div>
          <div style={{ color: T.textMute, fontSize: '0.72rem', marginTop: 2 }}>
            {best && best.length
              ? 'Best window for ' + freqMHz + ' MHz: ' + hh(best[0].startZ) + '–' + hh(best[0].endZ) + 'Z'
              : 'MUF / FOT / LUF in 4-hour blocks'}
          </div>
        </div>
        <button onClick={function() { setOpen(!open); }} style={{ background: open ? T.accentDim : T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '6px 16px', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.06em', cursor: 'pointer', flexShrink: 0 }}>
          {open ? 'CLOSE' : 'OPEN'}
        </button>
      </div>

      {open && (
        <div style={{ marginTop: 14 }}>
          <MonthWheel month={month} onMonth={onMonth} />
          <PowerSelector watts={txWatts} onWatts={onWatts} />

          {!blocks && (
            <div style={{ color: T.textMute, fontSize: '0.76rem', lineHeight: 1.5 }}>
              Enter both locations and press CALCULATE — the forecast needs the path geometry.
            </div>
          )}

          {blocks && (
            <div>
              <div style={{ display: 'grid', gridTemplateColumns: '86px 1fr 1fr 1fr 84px', gap: 4, padding: '0 6px 6px', color: T.textMute, fontSize: '0.55rem', fontWeight: 700, letterSpacing: '0.08em' }}>
                <div>ZULU / LOCAL</div>
                <div style={{ textAlign: 'center' }}>LUF</div>
                <div style={{ textAlign: 'center' }}>FOT 9/10</div>
                <div style={{ textAlign: 'center' }}>MUF 5/10</div>
                <div style={{ textAlign: 'right' }}>{hasFreq ? freqMHz + ' MHz' : ''}</div>
              </div>

              {blocks.map(function(b) {
                return (
                  <div key={b.startZ} style={{
                    display: 'grid', gridTemplateColumns: '86px 1fr 1fr 1fr 84px', gap: 4, alignItems: 'center',
                    background: b.isNow ? T.accentDim : T.bg,
                    border: '1px solid ' + (b.isNow ? T.accent : T.border),
                    borderRadius: 6, padding: '8px 6px', marginBottom: 5,
                  }}>
                    <div>
                      <div style={{ color: T.textPrim, fontSize: '0.74rem', fontWeight: 700 }}>
                        {hh(b.startZ) + '–' + hh(b.endZ) + 'Z'}
                      </div>
                      <div style={{ color: b.isNow ? T.accentText : T.textMute, fontSize: '0.6rem', fontWeight: b.isNow ? 700 : 400 }}>
                        {b.isNow ? 'NOW · ' : ''}{hhLocal(localOf(b.startZ)) + '–' + hhLocal(localOf(b.endZ)) + 'L'}
                      </div>
                    </div>
                    <div style={{ ...cell, color: b.luf >= b.muf ? T.warn : T.textMute }}>{b.luf.toFixed(1)}</div>
                    <div style={{ ...cell, color: T.accentText }}>{b.fot.toFixed(1)}</div>
                    <div style={{ ...cell, color: T.textSec }}>{b.muf.toFixed(1)}</div>
                    <div style={{ textAlign: 'right' }}>
                      {b.luf >= b.muf
                        ? <span style={{ color: T.warn, fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.04em' }}>CLOSED</span>
                        : b.verdict
                        ? <span style={{ color: vColor(b.verdict.code), fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.04em' }}>{SHORT[b.verdict.code]}</span>
                        : <span style={{ color: T.textDim, fontSize: '0.6rem' }}>{'aim ' + b.suggestedMHz.toFixed(1)}</span>}
                    </div>
                  </div>
                );
              })}

              {blocks.some(function(b) { return b.luf >= b.muf; }) && (
                <div style={{ color: T.warn, fontSize: '0.72rem', marginTop: 8, lineHeight: 1.5 }}>
                  {'Blocks with the LUF in red are CLOSED at ' + txWatts + ' W — absorption exceeds what the ionosphere will reflect, so no frequency works in them. More power or a shorter path.'}
                </div>
              )}

              {hasFreq && !best && (
                <div style={{ color: T.warn, fontSize: '0.74rem', marginTop: 8, lineHeight: 1.5 }}>
                  {freqMHz + ' MHz does not work on this path at any hour. Aim near the FOT column — request a frequency around ' + blocks[0].suggestedMHz.toFixed(1) + '–' + Math.max.apply(null, blocks.map(function(b) { return b.fot; })).toFixed(1) + ' MHz depending on the hour.'}
                </div>
              )}

              {pathCtx && seasonNote(month, pathCtx.magLatDeg) && (
                <div style={{ color: T.textMute, fontSize: '0.66rem', marginTop: 8, lineHeight: 1.5 }}>
                  {seasonNote(month, pathCtx.magLatDeg)}
                </div>
              )}

              <div style={{ color: T.textDim, fontSize: '0.62rem', marginTop: 8, lineHeight: 1.45 }}>
                {'Aim at FOT — the frequency that works ' + FOT_DAYS_IN_10 + ' days in 10. The MUF is a median: at it you get ' + MUF_DAYS_IN_10 + ' days in 10. Above the MUF the signal passes into space (more power will not help); below the LUF it is absorbed (more power does help — the LUF shown is for ' + txWatts + ' W). A block that is NOT flagged means the IONOSPHERE will carry a frequency there — it does not promise your radio and your wire have the strength to close the link. This app models the ionospheric window, not the link budget: it knows nothing about your antenna gain or your noise floor. On a long path at low power, plan the window here and then confirm on the radio. Blocks evaluated at their midpoint · '
                  + (usingDefault ? 'default solar activity — connect once to refine' : 'solar activity from NOAA')
                  + ' · MUF within about 11% of VOACAP nine times out of ten.'}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// SavedShots and its local storage now live in components/SavedShots.jsx.

// ── ANTENNA CARD ───────────────────────────────────────────────────────────────
function AntennaCard({ antenna, freq, wireType, wireLabel, vf, primary, distKm, legEndHeight, takeoffDeg, zone }) {
  var [stepsOpen, setStepsOpen] = useState(false);
  // vf and wireLabel are the new "core × gauge" values; fall back to legacy
  // wireType-based VF if a caller hasn't been updated yet.
  var actualVF = (typeof vf === 'number') ? vf : 0.95;
  var actualLabel = wireLabel || wireType;
  var wl = wavelength(freq, actualVF);
  var qw = wl / 4;
  var hw = wl / 2;

  // ── Auto-computed optimal apex / support height ───────────────────────────
  // The physics lives in apexHeightPlan (antennaMath.js): first-lobe height
  // for the path's takeoff angle, checked against inverted-V leg geometry.
  // The takeoff angle comes from the terrain-aware directive (per-hop,
  // obstacle-adjusted) so this box and the Antenna Directive card agree.
  // NVIS variants get an NVIS height note instead; on ground-wave paths the
  // optimizer is suppressed (height is irrelevant — keep the wire low).
  var isInvV = antenna.imageKey === 'invertedv';
  var isFlatDipole = antenna.imageKey === 'dipole';
  var isNVISType = antenna.imageKey === 'nvis_invertedv' || antenna.imageKey === 'nvis_dipole';
  var isGroundwavePath = zone === 'groundwave';
  var plan = null;
  if (typeof distKm === 'number' && isFinite(distKm) && distKm > 0 && !isGroundwavePath) {
    plan = apexHeightPlan({
      kind: isNVISType ? 'nvis' : (isInvV ? 'invertedv' : (isFlatDipole ? 'dipole' : null)),
      wlMeters: wl,
      distKm: distKm,
      legEndM: legEndHeight,
      takeoffDeg: takeoffDeg,
    });
  }
  var apexInfo = plan && plan.kind === 'apex' ? plan : null;
  var nvisInfo = plan && plan.kind === 'nvis' ? plan : null;
  var showGroundwaveNote = isGroundwavePath;
  var apexLabel = isInvV ? 'Apex height' : 'Support height';
  var apexTitle = isInvV ? 'Optimal Apex Height' : 'Optimal Support Height';

  return (
    <div style={{ background: T.surface, border: '1px solid ' + (primary ? T.borderHi : T.border), borderRadius: 10, marginBottom: 14, overflow: 'hidden' }}>
      <div style={{ padding: '16px 18px 14px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
          {primary && <span className="usmc-chip usmc-chip-primary">PRIMARY</span>}
          <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.96rem', letterSpacing: '0.04em', flex: 1 }}>{antenna.name}</div>
        </div>
        <div style={{ color: T.textBody, fontSize: '0.84rem', lineHeight: 1.6, marginBottom: 14 }}>{antenna.description}</div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
          <div style={{ background: T.bg, border: '1px solid ' + T.border, borderLeft: '3px solid ' + T.accent, borderRadius: 6, padding: '9px 12px' }}>
            <div style={{ color: T.accentText, fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 4 }}>PROS</div>
            <div style={{ color: T.textBody, fontSize: '0.78rem', lineHeight: 1.5 }}>{antenna.pros}</div>
          </div>
          <div style={{ background: T.bg, border: '1px solid ' + T.border, borderLeft: '3px solid ' + T.brown, borderRadius: 6, padding: '9px 12px' }}>
            <div style={{ color: T.warn, fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 4 }}>CONS</div>
            <div style={{ color: T.textBody, fontSize: '0.78rem', lineHeight: 1.5 }}>{antenna.cons}</div>
          </div>
        </div>

        <div style={{ color: T.textSec, fontSize: '0.78rem', lineHeight: 1.55, background: T.bg, padding: '9px 12px', borderRadius: 6, border: '1px solid ' + T.border, marginBottom: 14 }}>
          {antenna.angleNote}
        </div>

        <LengthTable label={"1/4-WAVE LEG · " + freq + " MHz · " + actualLabel} meters={qw} />
        <LengthTable label={"1/2-WAVE TOTAL · " + freq + " MHz · " + actualLabel} meters={hw} />
        <LengthTable label={"FULL WAVE · " + freq + " MHz · " + actualLabel} meters={wl} />

        {apexInfo && (
          <div style={{ marginTop: 12, background: T.bg, border: '1px solid ' + T.border, borderLeft: '3px solid ' + (apexInfo.feasible ? T.accent : T.warn), borderRadius: 6, padding: '11px 13px' }}>
            <div style={{ color: T.accentText, fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 8, textTransform: 'uppercase' }}>
              {apexTitle}
            </div>
            <div style={{ color: T.textBody, fontSize: '0.82rem', lineHeight: 1.7 }}>
              <div>{apexLabel + ': '}<span style={{ color: T.textPrim, fontWeight: 700 }}>{apexInfo.apexFt.toFixed(0) + ' ft (' + apexInfo.apexM.toFixed(1) + ' m)'}</span></div>
              <div>{'Each leg: '}<span style={{ color: T.textPrim, fontWeight: 700 }}>{apexInfo.legFt.toFixed(1) + ' ft (' + apexInfo.legM.toFixed(1) + ' m)'}</span></div>
              <div>{'Leg end height: '}<span style={{ color: T.textPrim, fontWeight: 700 }}>{apexInfo.endIn.toFixed(1) + ' in / ' + apexInfo.endM.toFixed(3) + ' m'}</span></div>
              <div style={{ color: T.textMute, fontSize: '0.74rem', marginTop: 3 }}>
                {'Optimized for: ' + Math.round(distKm) + ' km path, F2 '
                  + (apexInfo.hops > 1 ? apexInfo.hops + '-hop' : 'single-hop')
                  + ' (≈' + apexInfo.takeoffDeg.toFixed(0) + '° takeoff, terrain-adjusted)'}
              </div>
              {!apexInfo.feasible && (
                <div style={{ color: T.warn, fontSize: '0.74rem', marginTop: 6, lineHeight: 1.55 }}>
                  {'Radiation-optimal height is ' + apexInfo.optFt.toFixed(0) + ' ft, but ¼-wave legs with ends at '
                    + apexInfo.endIn.toFixed(1) + ' in max out at ' + apexInfo.apexFt.toFixed(0) + ' ft (legs ≤55° slope). '
                    + 'At ' + apexInfo.apexFt.toFixed(0) + ' ft the takeoff is ≈' + apexInfo.actualTakeoffDeg.toFixed(0) + '° — still usable, just higher-angle than ideal. '
                    + 'To reach ' + apexInfo.optFt.toFixed(0) + ' ft, raise the leg ends to ≈' + apexInfo.endNeededFt.toFixed(0) + ' ft (elevated inverted-V) or use a flat dipole between two supports.'}
                </div>
              )}
              {apexInfo.feasible && !apexInfo.practical && (
                <div style={{ color: T.warn, fontSize: '0.74rem', marginTop: 6, lineHeight: 1.55 }}>
                  {apexInfo.apexFt.toFixed(0) + ' ft is beyond typical field mast/tree reach. '
                    + 'If you can’t get this high, mount as high as you can — or use a sloper or EFHW from the list below, which reach low takeoff angles from lower supports.'}
                </div>
              )}
            </div>
          </div>
        )}

        {showGroundwaveNote && (
          <div style={{ marginTop: 12, background: T.bg, border: '1px solid ' + T.border, borderLeft: '3px solid ' + T.accent, borderRadius: 6, padding: '11px 13px' }}>
            <div style={{ color: T.accentText, fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 8, textTransform: 'uppercase' }}>
              Ground Wave
            </div>
            <div style={{ color: T.textBody, fontSize: '0.82rem', lineHeight: 1.7 }}>
              <div>{antenna.isGwWire ? 'Point the ' : 'Stand it '}<span style={{ color: T.textPrim, fontWeight: 700 }}>{antenna.isGwWire ? 'END' : 'STRAIGHT UP'}</span>{antenna.isGwWire ? ' of the wire at the other station.' : ', and have the other station use a vertical too.'}</div>
              <div style={{ color: T.textMute, fontSize: '0.74rem', marginTop: 3 }}>
                {Math.round(distKm) + ' km path is ground-wave range: the signal follows the surface, so there is no takeoff angle to aim for.'}
              </div>
            </div>
          </div>
        )}

        {nvisInfo && (
          <div style={{ marginTop: 12, background: T.bg, border: '1px solid ' + T.border, borderLeft: '3px solid ' + T.accent, borderRadius: 6, padding: '11px 13px' }}>
            <div style={{ color: T.accentText, fontSize: '0.6rem', fontWeight: 700, letterSpacing: '0.1em', marginBottom: 8, textTransform: 'uppercase' }}>
              NVIS Height
            </div>
            <div style={{ color: T.textBody, fontSize: '0.82rem', lineHeight: 1.7 }}>
              <div>{'Hang it '}<span style={{ color: T.textPrim, fontWeight: 700 }}>{nvisHeightFt(freq).lo + '–' + nvisHeightFt(freq).hi + ' ft'}</span>{' up — no higher.'}</div>
              <div style={{ color: T.textMute, fontSize: '0.74rem', marginTop: 3 }}>
                {Math.round(distKm) + ' km path is NVIS range: the signal must go nearly straight up. '
                  + 'That is 0.1 to 0.25 λ at this frequency. Below it the ground soaks up power; above it the signal stops going straight up.'}
              </div>
            </div>
          </div>
        )}
      </div>

      {(antenna.imageKey === 'invertedv' || antenna.imageKey === 'nvis_invertedv') && (
        <InvVGeoCalc legMeters={qw} isNVIS={antenna.imageKey === 'nvis_invertedv'} suggestedApexFt={apexInfo ? apexInfo.apexFt : null} legEndM={legEndHeight} />
      )}

      {antenna.imageKey === 'longwire' && (
        <LongwireGeoCalc wireLenMeters={wl * 2} />
      )}

      <button onClick={function() { setStepsOpen(!stepsOpen); }} style={{ width: '100%', background: stepsOpen ? T.accentDim : 'transparent', color: stepsOpen ? T.textPrim : T.textMute, border: 'none', borderTop: '1px solid ' + T.border, padding: '12px 0', fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase' }}>
        {stepsOpen ? 'HIDE BUILD STEPS' : 'SHOW BUILD STEPS'}
      </button>

      {stepsOpen && (
        <div style={{ padding: '16px 18px 18px', borderTop: '1px solid ' + T.border }}>
          {antenna.buildSteps.map(function(step, i) {
            return (
              <div key={i} style={{ display: 'flex', gap: 12, marginBottom: 12 }}>
                <div style={{ minWidth: 24, height: 24, background: T.accentDim, border: '1px solid ' + T.borderHi, borderRadius: 5, display: 'flex', alignItems: 'center', justifyContent: 'center', color: T.accentText, fontWeight: 700, fontSize: '0.7rem', flexShrink: 0 }}>{i + 1}</div>
                <div style={{ color: T.textBody, fontSize: '0.82rem', lineHeight: 1.65, paddingTop: 3 }}>{step}</div>
              </div>
            );
          })}
        </div>
      )}

      <ImageCarousel imageKey={antenna.imageKey} />
    </div>
  );
}

// ── MAIN APP ───────────────────────────────────────────────────────────────────
// Bring the card whose heading reads exactly `heading` into view on tab t.
function scrollToHeading(t, heading) {
  try {
    var box = document.querySelector('[data-tab="' + t + '"]');
    var el = box && Array.prototype.find.call(box.querySelectorAll('div'), function(d) {
      return d.children.length === 0 && d.textContent.trim() === heading;
    });
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (e) { /* ignore */ }
}

// ── PLAN PARAMETERS ───────────────────────────────────────────────────────────
// Apply a plan's ?from/?to/?freq/... parameters to the calculator's inputs.
// One function for both ways a plan arrives — a scanned QR / shared link, and
// RECALC on a saved shot (which goes through the shot's own share URL) — so
// the two can never restore a plan differently. get(k) returns the string for
// a parameter or null; s holds the input setters. Returns what was present.
function applyPlanParams(get, s) {
  var qFrom = get('from');
  var qTo = get('to');
  var qFreq = get('freq');
  var qWire = get('wire');
  var didSet = false;
  if (qFrom) { s.setLoc1(qFrom); didSet = true; }
  if (qTo) { s.setLoc2(qTo); didSet = true; }
  if (qFreq) { s.setFreq(qFreq); didSet = true; }
  if (qWire === 'copper' || qWire === 'steel') {
    s.setWireType(qWire);
    if (qWire === 'copper') s.setWireCore('copper_bare');
    else if (qWire === 'steel') s.setWireCore('galvanized_steel');
    didSet = true;
  }
  var qCore = get('core');
  if (qCore && WIRE_CORES[qCore]) { s.setWireCore(qCore); didSet = true; }
  var qGauge = get('gauge');
  if (qGauge) {
    if (WIRE_GAUGES[qGauge]) { s.setWireGauge(qGauge); s.setCustomGauge(''); didSet = true; }
    else if (!isNaN(parseFloat(qGauge))) { s.setCustomGauge(qGauge); didSet = true; }
  }
  // ?legend=3 | 3in | 0.5ft | 0.08m — leg end height (bare number = inches)
  var qLegEnd = get('legend');
  if (qLegEnd) {
    var lm = String(qLegEnd).trim().match(/^([\d.]+)\s*(in|ft|m)?$/i);
    if (lm && !isNaN(parseFloat(lm[1]))) {
      var lu = (lm[2] || 'in').toLowerCase();
      if (lu === 'm') { s.setLegEndStr(String(parseFloat(lm[1]) * 3.28084)); s.setLegEndUnit('ft'); }
      else { s.setLegEndStr(lm[1]); s.setLegEndUnit(lu); }
      didSet = true;
    }
  }
  // ?watts= and ?month= — the two knobs that move the verdict (power sets
  // the LUF, month sets the MUF). The QR handoff encodes them so the
  // receiver's auto-calc reproduces the SENDER's verdict, not a verdict at
  // this device's defaults (Iris round 2, C1). Same bounds as the AI-layer
  // setters.
  var qWatts = get('watts');
  if (qWatts) {
    var wv = parseFloat(qWatts);
    if (!isNaN(wv) && wv > 0 && wv <= 10000) { s.setTxWatts(wv); didSet = true; }
  }
  var qMonth = get('month');
  if (qMonth) {
    var mv = parseInt(qMonth, 10);
    if (!isNaN(mv) && mv >= 1 && mv <= 12) { s.setMonth(mv); didSet = true; }
  }
  return { from: qFrom, to: qTo, auto: get('auto'),
           complete: !!(didSet && qFrom && qTo && qFreq) };
}

export default function HFCalc() {
  var pwa = usePWA();
  // Lazy initialisers: read storage once at start-up, not on every render.
  var [loc1, setLoc1] = useState(function() { return loadCachedLocs().loc1; });
  var [loc2, setLoc2] = useState(function() { return loadCachedLocs().loc2; });
  // The operator's own settings from last time (v1.69) — see src/lib/prefs.js.
  var [prefs0] = useState(function() { return loadPrefs(WIRE_CORES, WIRE_GAUGES); });
  var [freq, setFreq] = useState(prefs0.freq || '7.3');
  // wireType is kept for legacy state shape compatibility, but the source of
  // truth for the new physics is (wireCore, wireGauge).
  var [wireType, setWireType] = useState('copper');
  var [wireCore, setWireCore] = useState(prefs0.wireCore || 'copper_bare');
  var [wireGauge, setWireGauge] = useState(prefs0.wireGauge || '14');
  var [customGauge, setCustomGauge] = useState(prefs0.customGauge || ''); // user-typed AWG value
  // Leg-end height: how high the inverted-V / dipole leg ends sit above ground.
  // Stored as a raw input string + unit; the canonical value (legEndHeight, in
  // meters) is derived below and fed into the per-antenna apex-height optimizer.
  // Default 3 inches (0.0762 m).
  var [legEndStr, setLegEndStr] = useState(prefs0.legEndStr || '3');
  var [legEndUnit, setLegEndUnit] = useState(prefs0.legEndUnit || 'in'); // 'in' | 'ft'
  var [results, setResults] = useState(null);
  var [errors, setErrors] = useState({ loc1: '', loc2: '', freq: '' });
  // Season for the propagation model. Defaults to the device's current month;
  // the operator can change it to plan ahead. Shared by the frequency check
  // and the 24-hour forecast so the two never disagree.
  // It FOLLOWS the calendar unless picked (v1.69): read once at start-up, an
  // app left open over a month's end kept planning for the old one, and a June
  // link left June behind for the next plan typed. null = follow the calendar.
  var [monthPick, setMonth] = useState(null);
  var monthNow = new Date().getMonth() + 1;
  var month = monthPick || monthNow;
  // True while the month and power on screen came with a link or a saved shot.
  // They belong to THAT plan; typing a new location hands both back.
  var planSettingsRef = useRef(false);
  // The clock moves while the app sits open. Everything stamped "now" — the
  // frequency check, SAVE, the truth log's prediction — is worked out at
  // render, so an idle app used to log a prediction hours old.
  var [, setMinute] = useState(0);
  useEffect(function() {
    function tick() { if (document.visibilityState !== 'hidden') setMinute(function(n) { return n + 1; }); }
    var id = setInterval(tick, 60000);
    document.addEventListener('visibilitychange', tick);
    return function() { clearInterval(id); document.removeEventListener('visibilitychange', tick); };
  }, []);
  var [sites, changeSites, sitesFailed] = useStoredList(SITES_KEY, loadSites, persistSites);
  // Transmit power. Only affects the LUF — see PowerSelector.
  var [txWatts, setTxWatts] = useState(prefs0.txWatts || DEFAULT_TX_WATTS);

  // The ionospheric lookup table is a precached asset rather than inlined
  // JavaScript, so it costs nothing to parse and works offline through the
  // service worker. Everything is fully functional before it arrives — the
  // advisor simply falls back to the coefficient map and the physical model —
  // so this only ever raises accuracy, never blocks the app.
  var [tableReady, setTableReady] = useState(foF2TableReady());
  useEffect(function() {
    if (tableReady) return;
    var alive = true;
    loadFoF2Table(import.meta.env.BASE_URL).then(function(ok) {
      if (alive && ok) setTableReady(true);
    });
    return function() { alive = false; };
  }, [tableReady]);

  // Real terrain (v1.56), loaded the same way: a precached asset, the box model
  // until it arrives. Unlike the foF2 table, terrain is baked into a result at
  // calculation time — so buildResults reads elevReady, which makes the live-
  // recompute effect redo the open calculation the moment the data lands
  // instead of leaving a box-model answer on screen.
  var [elevReady, setElevReady] = useState(elevationGridReady());
  useEffect(function() {
    if (elevReady) return;
    var alive = true;
    loadElevationGrid(import.meta.env.BASE_URL).then(function(ok) {
      if (alive && ok) setElevReady(true);
    });
    return function() { alive = false; };
  }, [elevReady]);

  // The FINE terrain (v1.57): ~3.7 km chunks for wherever this path goes.
  // Every chunk is precached (v1.58), so this resolves from the phone's own
  // storage with or without signal — it is lazy only so the whole world is
  // not decoded into memory at start-up. When one lands,
  // fineTick moves, buildResults changes identity and the open result is
  // recomputed on the detailed terrain.
  var [fineTick, setFineTick] = useState(0);
  useEffect(function() {
    var a = parseCoords(loc1), b = parseCoords(loc2);
    if (isNaN(a.lat) || isNaN(b.lat)) return;
    var alive = true;
    // Wait for typing to pause. Every keystroke of a half-typed grid is a
    // valid-looking coordinate somewhere else on Earth, and each one decoded
    // terrain for a path nobody asked about (27 chunks to type one Tokyo grid
    // whose path needs 18). Same 250 ms as the live recompute.
    var t = setTimeout(function() {
      ensureChunks(terrainPointsForPath(a.lat, a.lon, b.lat, b.lon), import.meta.env.BASE_URL)
        .then(function(n) { if (alive && n) setFineTick(function(k) { return k + 1; }); });
    }, 250);
    return function() { alive = false; clearTimeout(t); };
  }, [loc1, loc2]);

  // The gauge actually used: customGauge if set, otherwise the tab-selected gauge
  var effectiveGauge = customGauge.trim() !== '' ? customGauge.trim() : wireGauge;

  // Canonical leg-end height in meters (default 0.0762 m = 3 in).
  var legEndHeight = (function() {
    var v = parseFloat(legEndStr);
    if (isNaN(v) || v < 0) return 0;
    return legEndUnit === 'ft' ? v / 3.28084 : v * 0.0254;
  })();

  var parsed1 = loc1.trim() ? parseCoords(loc1) : null;
  var parsed2 = loc2.trim() ? parseCoords(loc2) : null;

  // Where the signal actually reflects. Local solar time and magnetic latitude
  // are both taken here rather than at the station, because that is the patch
  // of ionosphere the hop bounces off. Memoized because the magnetic latitude
  // comes out of the World Magnetic Model, which is not free to evaluate.
  var pathCtx = useMemo(function() {
    if (!results) return null;
    var mid = pathMidpoint(results.p1.lat, results.p1.lon, results.p2.lat, results.p2.lon);
    var hops = Math.max(1, Math.ceil(results.geo.distKm / HOP.F2.maxHopKm));
    return {
      midLat: mid.lat, midLon: mid.lon, magLatDeg: magneticLatitude(mid.lat, mid.lon),
      modipDeg: modip(mid.lat, mid.lon),
      // Both terminals. The MUF comes off the midpoint, but D-layer absorption
      // happens where the ray leaves and re-enters the atmosphere, so the LUF
      // needs the ends — and the operator wants to see the far end's local
      // time regardless.
      // magLatDeg on each end too: auroral absorption is a geomagnetic-
      // latitude effect, and the ends are where the ray crosses the
      // absorbing layer on its way out and back in.
      ends: [{ lat: results.p1.lat, lon: results.p1.lon,
               magLatDeg: magneticLatitude(results.p1.lat, results.p1.lon) },
             { lat: results.p2.lat, lon: results.p2.lon,
               magLatDeg: magneticLatitude(results.p2.lat, results.p2.lon) }],
      // The ray crosses the absorbing D layer once per hop, so absorption —
      // and therefore the LUF — scales with hop count.
      hops: hops,
      // Every place the signal actually touches the ionosphere. The path is
      // capped by the weakest of them, which on a long circuit can be a bounce
      // in a different hemisphere and a different season from the midpoint.
      bounces: reflectionPoints(results.p1.lat, results.p1.lon, results.p2.lat, results.p2.lon, hops)
        .map(function(b) {
          return { lat: b.lat, lon: b.lon,
                   magLatDeg: magneticLatitude(b.lat, b.lon),
                   modipDeg: modip(b.lat, b.lon) };
        }),
    };
  }, [results]);

  // Snapshot of the current plan in the shape SavedShots/commCard.js expect.
  // Built from the primary (first) recommended antenna — the one the operator
  // is most likely to actually build.
  var currentShot = null;
  if (results) {
    var _a = results.antennaData.antennas[0];
    var _wl = wavelength(results.freq, results.vf);
    var _kind = (_a.imageKey === 'nvis_invertedv' || _a.imageKey === 'nvis_dipole') ? 'nvis'
              : _a.imageKey === 'invertedv' ? 'invertedv'
              : _a.imageKey === 'dipole' ? 'dipole' : null;
    var _plan = (_kind && results.directive.zone !== 'groundwave')
      ? apexHeightPlan({ kind: _kind, wlMeters: _wl, distKm: results.geo.distKm,
                         legEndM: legEndHeight, takeoffDeg: results.directive.takeoffDeg })
      : null;
    var _fcHour = new Date().getUTCHours() + new Date().getUTCMinutes() / 60;
    var _fc = assessFrequency({
      takeoffDeg: results.directive.mufTakeoffDeg, layerKm: HOP.F2.hKm,
      midLon: pathCtx ? pathCtx.midLon : 0,
      latDeg: pathCtx ? pathCtx.midLat : null,
      magLatDeg: pathCtx ? pathCtx.magLatDeg : null,
      modipDeg: pathCtx ? pathCtx.modipDeg : null,
      ends: pathCtx ? pathCtx.ends : null,
      bounces: pathCtx ? pathCtx.bounces : null,
      hops: pathCtx ? pathCtx.hops : 1,
      distKm: results.geo.distKm,
      txWatts: txWatts,
      month: month,
      utcHour: _fcHour,
      sfi: cachedSFI(), kp: cachedKp(), freqMHz: results.freq,
    });
    currentShot = {
      id: 'shot_' + Date.now(),
      dtg: dtg(new Date()),
      p1: { lat: results.p1.lat, lon: results.p1.lon },
      p2: { lat: results.p2.lat, lon: results.p2.lon },
      distKm: results.geo.distKm, distMi: results.geo.distMi,
      bearing: results.geo.bearing, cardinal: bearingToCardinal(results.geo.bearing),
      backBearing: results.geo.backBearing, backCardinal: bearingToCardinal(results.geo.backBearing),
      magBearing: typeof results.directive.magBearing === 'number' ? results.directive.magBearing : null,
      declination: typeof results.directive.declination === 'number' ? results.directive.declination : null,
      freqMHz: results.freq,
      zoneName: results.antennaData.zoneName,
      takeoffDeg: results.directive.takeoffDeg,
      wireLabel: (WIRE_CORES[results.wireCore] ? WIRE_CORES[results.wireCore].short : results.wireType) + ' ' + results.wireGauge + ' AWG',
      // Raw wire keys so shareUrl can emit ?core=&gauge= — the QR receiver
      // must rebuild with the same wire or the cut lengths differ (VF).
      wireCore: results.wireCore, wireGauge: results.wireGauge,
      vf: results.vf,
      legEndM: legEndHeight,
      antenna: {
        name: _a.name, key: _a.imageKey,
        legFtIn: toLengths(_wl / 4).ftIn, legM: _wl / 4,
        totalFtIn: toLengths(_wl / 2).ftIn, totalM: _wl / 2,
        apexFt: _plan && _plan.kind === 'apex' ? _plan.apexFt : null,
        apexM: _plan && _plan.kind === 'apex' ? _plan.apexM : null,
        feasible: _plan && _plan.kind === 'apex' ? _plan.feasible : null,
        hang: _kind === 'nvis' && results.directive.nvisFt
          ? results.directive.nvisFt.lo + '-' + results.directive.nvisFt.hi + ' ft above ground' : null,
      },
      freqCheck: _fc ? { luf: _fc.luf, muf: _fc.muf, fot: _fc.fot,
                         // The card used to quote a LUF without the power that
                         // set it and a MUF without the month that set it —
                         // two numbers nobody receiving the card could check.
                         txWatts: txWatts, month: month,
                         // The hour the verdict was computed at, so a saved card
                         // is not read as valid for all hours (Iris #12).
                         utcHour: _fcHour,
                         // The space weather the prediction was made UNDER.
                         // A truth-log card without these cannot be
                         // re-derived: the same path gives a different MUF at
                         // SFI 70 than at 200, and Kp alone drives the
                         // auroral term. With them, a returned card is a
                         // reproducible data point instead of an anecdote.
                         sfi: cachedSFI(), kp: cachedKp(),
                         auroralDb30: _fc.auroral ? _fc.auroral.absorptionDb30 : null,
                         verdictLabel: results.directive.zone === 'groundwave'
                           ? (groundWaveVerdict(results.freq) || {}).label
                           : (_fc.verdict ? _fc.verdict.label : null) } : null,
      appVersion: APP_VERSION,
    };
  }

  // Tracks whether the user has run a calculation at least once. After that,
  // results recompute live (debounced) as inputs change — see the effect below.
  var hasCalculatedRef = useRef(false);
  // Monotonic calculation counter, stamped into results. The AI-layer
  // calculate() promise used to poll getResults() and resolve on the FIRST
  // truthy answer — which was the PREVIOUS calculation's results, still in
  // state, delivered as if they answered the new request. Worse, when the new
  // inputs failed validation the old results were returned as a success.
  var calcSeqRef = useRef(0);
  // A cross-origin host asking to read data over the postMessage bridge —
  // origin string while a request is pending operator approval (Iris B2).
  var [embedAsk, setEmbedAsk] = useState(null);
  // ── TABS (v1.60) ──────────────────────────────────────────────────────────
  // The operator's reorganisation: everything used to be one page with ten
  // cards ABOVE the grid inputs, and things were hard to find. PLAN is the job
  // (made-by card, COMSEC, your station, target, antenna settings, CALCULATE,
  // the answer); TOOLS is what you use with a plan; HELP is DAGR and a map of
  // where everything lives. Every tab stays mounted — hidden, not unmounted —
  // so a tool's state (an open compass, the truth log's offline queue) is not
  // lost by looking at another tab. Always opens on PLAN.
  var [tab, setTab] = useState('plan');
  // A new space-weather reading re-renders the app so every verdict uses it.
  var [, setWxTick] = useState(0);
  useEffect(function() {
    function onWx() { setWxTick(function(n) { return n + 1; }); }
    window.addEventListener(SPACEWX_EVENT, onWx);
    return function() { window.removeEventListener(SPACEWX_EVENT, onWx); };
  }, []);
  // WHAT'S NEW needs to know when each version first opened on this device.
  useEffect(function() { recordVersionSeen(APP_VERSION); }, []);
  // Jump to a tab and bring a card's heading into view — the NEXT buttons under
  // an answer and the WHERE IS EVERYTHING list both use it.
  function goTo(t, heading) {
    setTab(t);
    if (!heading) { try { window.scrollTo(0, 0); } catch (e) { /* ignore */ } return; }
    setTimeout(function() { scrollToHeading(t, heading); }, 60);
  }
  // Night (red-light) mode — persisted, applied to <html> so the CSS veil in
  // theme.js covers the whole app. Off by default.
  var [night, setNight] = useState(function() {
    try { return localStorage.getItem('hfcalc_night_v1') === '1'; } catch (e) { return false; }
  });
  useEffect(function() {
    try {
      if (night) document.documentElement.setAttribute('data-night', '1');
      else document.documentElement.removeAttribute('data-night');
      localStorage.setItem('hfcalc_night_v1', night ? '1' : '0');
    } catch (e) { /* storage/DOM unavailable — ignore */ }
  }, [night]);
  // ── INSTALL BEACON — the one-time anonymous install count ────────────────
  // On FIRST launch only, fetch a tiny release asset from the app's own
  // GitHub repo; GitHub counts asset downloads, and that public count is the
  // install counter (.github/workflows/beacon-release.yml is the other
  // half). A bare GET with NOTHING attached: no coordinates, no identifier,
  // no query, no body — the receiving side learns only "some device fetched
  // this file", which the device already revealed by installing the app from
  // the same host. Disclosed in the About tab and README — the app
  // enumerates its network footprint rather than claiming "no telemetry"
  // while doing this quietly. Offline first launch: skipped silently,
  // retried on later launches until it succeeds ONCE, then never again
  // (hfcalc_beacon_v1). Failure can never affect the app.
  //
  // The localhost guard keeps dev servers and the browser-test harness from
  // polluting the real count (a single local test run opens ~30 fresh
  // profiles); ?beacontest=1 lets the test suite exercise the ping against a
  // stubbed route.
  //
  // v1.66: the installed apps count too. The Android app runs at
  // https://localhost/, so the guard above used to skip every APK install —
  // the counter only ever saw the website. A host of 127.0.0.1 is still never
  // counted (that is the test harness, even when it is impersonating an
  // installed app). And a VIRTUAL Android device is never counted: the build's
  // emulator check installs a fresh copy of the app on every update, which
  // would otherwise add a fake install each time. Capacitor's Device plugin
  // says which it is.
  useEffect(function() {
    try {
      if (localStorage.getItem('hfcalc_beacon_v1')) return;
      var host = window.location.hostname;
      var testArm = new URLSearchParams(window.location.search).has('beacontest');
      var devHost = host === '127.0.0.1' || (host === 'localhost' && !isInstalledApp());
      if (devHost && !testArm) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      var ping = function() {
        fetch('https://github.com/Tzeke000/hfcal/releases/download/install-beacon/beacon.txt',
          { mode: 'no-cors', cache: 'no-store' })
          .then(function() { try { localStorage.setItem('hfcalc_beacon_v1', '1'); } catch (e) { /* ignore */ } },
                function() { /* offline or blocked — try again next launch */ });
      };
      if (isNativeApp() && !testArm) {
        Device.getInfo().then(function(info) {
          if (info && info.isVirtual) {
            try { localStorage.setItem('hfcalc_beacon_skipped_v1', 'virtual device'); } catch (e) { /* ignore */ }
            return;
          }
          ping();
        }, function() { /* cannot tell — do not count rather than miscount */ });
      } else {
        ping();
      }
    } catch (e) { /* counting must never break the app */ }
  }, []);
  var readyAnnouncedRef = useRef(false);   // hfcalc:ready must fire once, not per keystroke
  // The AI-integration effect re-binds on every state change; this guard keeps
  // the URL-parameter import to a single application per page load so it
  // can't clobber user edits on re-binds.
  var urlAppliedRef = useRef(false);
  // True once a location has been set from the URL rather than typed.
  var urlSuppliedLocsRef = useRef(false);

  // Every input a plan carries, for applyPlanParams. Setters never change
  // identity, so this object never does either.
  var planSetters = useMemo(function() {
    return { setLoc1: setLoc1, setLoc2: setLoc2, setFreq: setFreq, setWireType: setWireType,
             setWireCore: setWireCore, setWireGauge: setWireGauge, setCustomGauge: setCustomGauge,
             setLegEndStr: setLegEndStr, setLegEndUnit: setLegEndUnit,
             setTxWatts: setTxWatts, setMonth: setMonth };
  }, []);
  // RECALC on a saved shot: put its plan back into the inputs and run it again
  // on today's data. It goes through the shot's own share URL — the exact
  // parameters its QR carries — so a recalculated shot and a scanned one
  // cannot come back different. recalcTick forces a fresh run even when the
  // inputs already match the shot (nothing else would change to trigger one).
  var [recalcTick, setRecalcTick] = useState(0);
  var showResultRef = useRef(false);
  function recalcShot(shot) {
    var q;
    try { q = new URL(shareUrl(shot, 'https://hfcal.invalid/')).searchParams; } catch (e) { return false; }
    var applied = applyPlanParams(function(k) { return q.get(k); }, planSetters);
    if (!applied.complete) return false;
    planSettingsRef.current = true;
    hasCalculatedRef.current = true;
    showResultRef.current = true;
    setRecalcTick(function(n) { return n + 1; });
    setTab('plan');
    return true;
  }

  // Build the full results object from already-validated inputs. Shared by the
  // CALCULATE button and the live auto-recompute effect so both stay in sync.
  // useCallback so buildResults' OWN dependency list is the single checked
  // contract for its free variables, instead of two downstream dep lists
  // having to cover them by coincidence — the class that served stale
  // month/power through the AI layer (Part 31).
  var buildResults = useCallback(function(p1, p2, fMHz) {
    calcSeqRef.current += 1;
    var geo = geodesics(p1.lat, p1.lon, p2.lat, p2.lon);
    // Compute VF from selected core + gauge using new physics
    var vf = computeVF(wireCore, effectiveGauge);
    var wl = wavelength(fMHz, vf);
    var lengths = { qw: toLengths(wl / 4), hw: toLengths(wl / 2), full: toLengths(wl) };
    // Terrain first: the antenna recommendation needs to know whether a ridge
    // sits between the stations, because that changes the MODE, not just the
    // angle (a ground-wave shot into dead space is no shot at all).
    var terrain = pathTerrainAnalysis(p1.lat, p1.lon, p2.lat, p2.lon, 32);
    var antennaData = getAntennaRecommendations(geo.distKm, fMHz, vf, terrain);
    var hopsForDirective = calcHops(geo.distKm, fMHz, terrain);
    var directive = antennaDirective(geo.distKm, fMHz, geo.bearing, terrain, hopsForDirective);
    // Magnetic equivalents so the operator can dial the bearing straight into a
    // lensatic compass instead of applying declination by hand.
    var declDeg = declination(p1.lat, p1.lon);
    if (typeof declDeg === 'number') {
      directive.declination = declDeg;
      directive.magBearing = trueToMagnetic(geo.bearing, declDeg);
    }
    return {
      calcSeq: calcSeqRef.current,
      geo: geo, lengths: lengths, antennaData: antennaData,
      freq: fMHz, wireType: wireType,
      wireCore: wireCore, wireGauge: effectiveGauge, vf: vf,
      p1: p1, p2: p2, terrain: terrain, directive: directive,
      // Which terrain model produced this result — the real elevation grid or
      // the box fallback. Also what makes this callback change identity when
      // the grid loads, so an open result is recomputed on real data.
      elevationData: elevReady,
      // 'fine' (~3.7 km) or 'coarse' (~28 km) at your end; fineTick is what
      // makes a newly arrived chunk trigger a recompute.
      terrainDetail: fineTick >= 0 ? elevResolution(p1.lat, p1.lon) : null,
    };
  }, [wireType, wireCore, effectiveGauge, elevReady, fineTick]);

  var calculate = useCallback(function() {
    var errs = { loc1: '', loc2: '', freq: '' };
    var p1 = parseCoords(loc1);
    var p2 = parseCoords(loc2);
    var fMHz = parseFloat(freq);

    if (!loc1.trim() || isNaN(p1.lat)) errs.loc1 = p1.error || 'Invalid location';
    if (!loc2.trim() || isNaN(p2.lat)) errs.loc2 = p2.error || 'Invalid location';
    if (isNaN(fMHz) || fMHz < 1 || fMHz > 30) errs.freq = 'Enter frequency 1-30 MHz';

    setErrors(errs);
    if (errs.loc1 || errs.loc2 || errs.freq) return null;

    var newResults = buildResults(p1, p2, fMHz);
    hasCalculatedRef.current = true;
    setResults(newResults);
    return newResults;
  }, [loc1, loc2, freq, buildResults]);

  // Remember the last known-good station pair (see LOCS_KEY above).
  useEffect(function() {
    // Only remember locations the OPERATOR entered. Locations that arrived
    // from a ?from=/?to= link belong to whoever sent the link, and caching
    // them silently overwrote the operator's own last known-good pair.
    if (results && !urlSuppliedLocsRef.current) saveCachedLocs(loc1, loc2);
    // Deps are [results] ON PURPOSE. The loc strings captured at the render
    // where results changed are exactly the pair that PRODUCED those results.
    // Listing loc1/loc2 would run this on every keystroke while `results` is
    // still truthy from the previous calc — caching unvalidated garbage as
    // the "known-good" pair. The rule is right that the lists differ; the
    // difference is the point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results]);

  // Remember the operator's own settings once a calculation has used them. Not
  // ones that arrived with somebody's link or a saved shot.
  useEffect(function() {
    if (!results || urlSuppliedLocsRef.current || planSettingsRef.current) return;
    savePrefs({ freq: freq, wireCore: wireCore, wireGauge: wireGauge, customGauge: customGauge,
                legEndStr: legEndStr, legEndUnit: legEndUnit, txWatts: txWatts });
  }, [results, freq, wireCore, wireGauge, customGauge, legEndStr, legEndUnit, txWatts]);

  // The operator changed a location by hand (typed, scanned or picked a site).
  function editLoc(which, v) {
    urlSuppliedLocsRef.current = false;
    if (planSettingsRef.current) {
      planSettingsRef.current = false;
      setMonth(null);
      setTxWatts(loadPrefs(WIRE_CORES, WIRE_GAUGES).txWatts || DEFAULT_TX_WATTS);
    }
    if (which === 1) setLoc1(v); else setLoc2(v);
    setErrors(function(e) { return { loc1: which === 1 ? '' : e.loc1, loc2: which === 2 ? '' : e.loc2, freq: e.freq }; });
  }

  // Live auto-recompute: once the user has calculated once, any change to the
  // locations, frequency, or wire selection re-runs the analysis (debounced)
  // so the path, antenna picks, and optimal apex height always reflect the
  // current target — no need to press CALCULATE again. Invalid input is left
  // alone (no error flashing) and simply keeps the last good result.
  useEffect(function() {
    if (!hasCalculatedRef.current) return;
    var p1 = parseCoords(loc1);
    var p2 = parseCoords(loc2);
    var fMHz = parseFloat(freq);
    if (!loc1.trim() || isNaN(p1.lat)) return;
    if (!loc2.trim() || isNaN(p2.lat)) return;
    if (isNaN(fMHz) || fMHz < 1 || fMHz > 30) return;
    var t = setTimeout(function() {
      setResults(buildResults(p1, p2, fMHz));
    }, 250);
    return function() { clearTimeout(t); };
  }, [loc1, loc2, freq, buildResults, recalcTick]);

  // After RECALC, land on the answer rather than the top of PLAN.
  useEffect(function() {
    if (!results || !showResultRef.current) return;
    showResultRef.current = false;
    var t = setTimeout(function() { scrollToHeading('plan', 'Link Analysis'); }, 60);
    return function() { clearTimeout(t); };
  }, [results]);

  // ── AI / EXTERNAL INTEGRATION LAYER ─────────────────────────────────────────
  // Lets external agents (Ava, Claude Code, browser-automation tools, or any
  // other AI) drive the calculator without manual user input. Three channels:
  //
  //   1. URL parameters — visit ?from=lat,lon&to=lat,lon&freq=14.2 to auto-fill
  //   2. window.HFCalc.* — JS API for browser-control agents and devtools
  //   3. window.postMessage — for AI hosts that embed the app in an iframe
  //
  // Full docs: see docs/AI-INTEGRATION.md in the repo.
  useEffect(function() {
    if (typeof window === 'undefined') return;

    // 1. URL parameter support — applied once per page load (see urlAppliedRef)
    if (!urlAppliedRef.current) try {
      urlAppliedRef.current = true;
      var url = new URL(window.location.href);
      var applied = applyPlanParams(function(k) { return url.searchParams.get(k); }, planSetters);
      if (applied.from || applied.to) { urlSuppliedLocsRef.current = true; planSettingsRef.current = true; }
      // ?auto=1 (or omitted with both from+to+freq) auto-runs calculate:
      // marking the session as "has calculated" lets the live-recompute effect
      // produce results as soon as the state set above flushes — no DOM poking.
      if (applied.complete && applied.auto !== '0') {
        hasCalculatedRef.current = true;
      }
    } catch (e) { /* malformed URL, ignore */ }

    // 2. window.HFCalc.* — programmatic API
    var api = {
      version: APP_VERSION,
      author: AUTHOR_LINE,
      signature: APP_SIGNATURE,

      // Set inputs without auto-calculating
      setFromLocation: function(value) { setLoc1(String(value || '')); },
      setToLocation: function(value) { setLoc2(String(value || '')); },
      setFrequency: function(value) { setFreq(String(value)); },
      // The two knobs that move the frequency answer — the month sets the MUF,
      // the power sets the LUF — were the only calculator inputs an external
      // agent could not reach: it could ask "will 14.2 close this path" but
      // not "in December" or "at 2 watts".
      setMonth: function(value) {
        var m = Math.round(parseFloat(value));
        if (!isNaN(m) && m >= 1 && m <= 12) setMonth(m);
      },
      setTxWatts: function(value) {
        var w = parseFloat(value);
        if (!isNaN(w) && w > 0 && w <= 10000) setTxWatts(w);
      },
      setWireType: function(value) {
        // Legacy: 'copper'/'steel' still work
        if (value === 'copper' || value === 'steel') {
          setWireType(value);
          if (value === 'copper') setWireCore('copper_bare');
          else if (value === 'steel') setWireCore('galvanized_steel');
        }
      },
      setWireCore: function(value) {
        if (WIRE_CORES[value]) setWireCore(value);
      },
      setWireGauge: function(value) {
        // Accept either a gauge from WIRE_GAUGES or a custom number
        if (WIRE_GAUGES[String(value)]) {
          setWireGauge(String(value));
          setCustomGauge('');
        } else if (!isNaN(parseFloat(value))) {
          setCustomGauge(String(value));
        }
      },
      setLegEndHeight: function(value, unit) {
        // unit: 'in' (default) | 'ft' | 'm'
        var v = parseFloat(value);
        if (isNaN(v) || v < 0) return;
        var u = String(unit || 'in').toLowerCase();
        if (u === 'm') { setLegEndStr(String(v * 3.28084)); setLegEndUnit('ft'); }
        else if (u === 'ft') { setLegEndStr(String(v)); setLegEndUnit('ft'); }
        else { setLegEndStr(String(v)); setLegEndUnit('in'); }
      },

      // Read current state and results
      getInputs: function() {
        return {
          from: loc1, to: loc2, freq: freq,
          month: month, txWatts: txWatts,
          wireType: wireType,
          wireCore: wireCore,
          wireGauge: effectiveGauge,
          velocityFactor: computeVF(wireCore, effectiveGauge),
          legEndHeightM: legEndHeight,
        };
      },
      getResults: function() {
        // Returns a JSON-safe snapshot of the latest calculation, or null
        if (!results) return null;
        return JSON.parse(JSON.stringify({
          // Which calculation produced this — external callers use it to tell a
          // fresh answer from the previous one still in state.
          calc_seq: results.calcSeq || 0,
          distance: { km: results.geo.distKm, mi: results.geo.distMi },
          bearing: { deg: results.geo.bearing, cardinal: bearingToCardinal(results.geo.bearing) },
          frequency_mhz: results.freq,
          wire_type: results.wireType,
          wire_core: results.wireCore,
          wire_core_label: WIRE_CORES[results.wireCore] ? WIRE_CORES[results.wireCore].label : results.wireCore,
          wire_gauge_awg: results.wireGauge,
          velocity_factor: results.vf,
          zone: results.antennaData.zone,
          zone_label: results.antennaData.zoneName,
          propagation_note: results.antennaData.propagationNote,
          directive: {
            takeoff_deg: results.directive.takeoffDeg,
            antenna_type: results.directive.antennaType,
            point_toward: results.directive.bearing,
            cardinal: results.directive.cardinal,
            geometry: results.directive.physGeometry,
            why_this_angle: results.directive.whyAngle,
            path_summary: results.directive.pathSummary,
            chordal_hop_possible: !!results.directive.chordal,
          },
          leg_end_height_m: legEndHeight,
          // The propagation answer itself — the point of the whole tool. Absent
          // until now: an agent could read the antenna geometry but not whether
          // the assigned frequency would actually close the path. Computed the
          // same way the Frequency Check and Forecast panels compute it.
          frequency_check: (function() {
            if (!pathCtx) return null;
            var a = assessFrequency({
              takeoffDeg: results.directive.mufTakeoffDeg, layerKm: HOP.F2.hKm,
              midLon: pathCtx.midLon, latDeg: pathCtx.midLat,
              magLatDeg: pathCtx.magLatDeg, modipDeg: pathCtx.modipDeg,
              ends: pathCtx.ends, bounces: pathCtx.bounces, hops: pathCtx.hops,
              distKm: results.geo.distKm, txWatts: txWatts, month: month,
              utcHour: new Date().getUTCHours() + new Date().getUTCMinutes() / 60,
              sfi: cachedSFI(), kp: cachedKp(), freqMHz: results.freq,
            });
            if (!a) return null;
            return {
              muf_mhz: a.muf, fot_mhz: a.fot, luf_mhz: a.luf,
              suggested_mhz: a.suggestedMHz,
              tx_watts: a.txWatts,
              path_closed: a.pathClosed,
              using_default_solar: a.usingDefaultSolar,
              auroral: a.auroral,
              verdict: a.verdict ? { code: a.verdict.code, label: a.verdict.label, ok: a.verdict.ok } : null,
            };
          })(),
          recommended_antennas: results.antennaData.antennas.map(function(a) {
            // Same computation the antenna cards display (see apexHeightPlan)
            var kind = (a.imageKey === 'nvis_invertedv' || a.imageKey === 'nvis_dipole') ? 'nvis'
                     : a.imageKey === 'invertedv' ? 'invertedv'
                     : a.imageKey === 'dipole' ? 'dipole' : null;
            var plan = (kind && results.directive.zone !== 'groundwave')
              ? apexHeightPlan({
                  kind: kind,
                  wlMeters: wavelength(results.freq, results.vf),
                  distKm: results.geo.distKm,
                  legEndM: legEndHeight,
                  takeoffDeg: results.directive.takeoffDeg,
                })
              : null;
            return { key: a.imageKey, name: a.name, height: a.height, height_plan: plan };
          }),
          terrain: {
            ocean_pct: Math.round((results.terrain.oceanFrac || 0) * 100),
            land_pct: Math.round((results.terrain.landFrac || 0) * 100),
            mountain_pct: Math.round((results.terrain.mountainFrac || 0) * 100),
            desert_pct: Math.round((results.terrain.desertFrac || 0) * 100),
            named_oceans: results.terrain.namedBodies || [],
            named_mountains: results.terrain.namedMountains || [],
          },
        }));
      },

      // High-level: do everything in one call. Returns a Promise so callers
      // can await results without polling.
      calculate: function(opts) {
        opts = opts || {};
        return new Promise(function(resolve, reject) {
          if (opts.from) setLoc1(String(opts.from));
          if (opts.to) setLoc2(String(opts.to));
          if (opts.freq != null) setFreq(String(opts.freq));
          if (opts.wireType === 'copper' || opts.wireType === 'steel') {
            setWireType(opts.wireType);
            if (opts.wireType === 'copper') setWireCore('copper_bare');
            else if (opts.wireType === 'steel') setWireCore('galvanized_steel');
          }
          if (opts.wireCore && WIRE_CORES[opts.wireCore]) {
            setWireCore(opts.wireCore);
          }
          if (opts.wireGauge != null) {
            var g = String(opts.wireGauge);
            if (WIRE_GAUGES[g]) {
              setWireGauge(g);
              setCustomGauge('');
            } else if (!isNaN(parseFloat(g))) {
              setCustomGauge(g);
            }
          }
          // Snapshot which calculation is currently showing, THEN click, THEN
          // wait for a result with a NEWER sequence number. This used to
          // resolve on the first truthy getResults() — i.e. the PREVIOUS
          // calculation, handed back as the answer to this request; and when
          // the new inputs failed validation, the stale success stood in for
          // the failure entirely.
          setTimeout(function() {
            var beforeR = (window.HFCalc && window.HFCalc.getResults) ? window.HFCalc.getResults() : null;
            var beforeSeq = beforeR ? (beforeR.calc_seq || 0) : 0;
            var btns = document.querySelectorAll('button');
            var clicked = false;
            for (var i = 0; i < btns.length; i++) {
              if (btns[i].textContent && btns[i].textContent.trim() === 'CALCULATE') {
                btns[i].click();
                clicked = true;
                break;
              }
            }
            if (!clicked) { reject(new Error('Calculate button not found')); return; }
            var tries = 0;
            var poll = setInterval(function() {
              tries++;
              var r = (window.HFCalc && window.HFCalc.getResults) ? window.HFCalc.getResults() : null;
              if (r && (r.calc_seq || 0) > beforeSeq) {
                clearInterval(poll);
                resolve(r);
              } else if (tries > 20) {
                clearInterval(poll);
                reject(new Error('Calculation did not produce a new result — check inputs (invalid location or frequency outside 1-30 MHz)'));
              }
            }, 50);
          }, 60);
        });
      },

      // Reset all inputs and results
      reset: function() {
        setLoc1(DEFAULT_LOC1); setLoc2(DEFAULT_LOC2); setFreq('7.3'); setWireType('copper');
        setWireCore('copper_bare'); setWireGauge('14'); setCustomGauge('');
        setLegEndStr('3'); setLegEndUnit('in');
        setResults(null); setErrors({ loc1: '', loc2: '', freq: '' });
        hasCalculatedRef.current = false;
        setMonth(null); setTxWatts(DEFAULT_TX_WATTS);
        clearCachedLocs(); clearPrefs();
      },
    };

    try {
      window.HFCalc = api;
    } catch (e) { /* sealed window? skip */ }

    // 3. postMessage listener — for hosts that embed the app in an iframe.
    // Schema: { type: 'hfcalc:request', id: '...', method: 'calculate', params: {...} }
    // Response: { type: 'hfcalc:response', id: '...', ok: true, result: {...} } | error
    //
    // ── SECURITY, v1.29 ──────────────────────────────────────────────────────
    // This bridge used to answer ANY message from ANY origin and reply with
    // postMessage(msg, '*'), with no opt-in and no framing check. Combined with
    // the location cache — which holds the operator's last known-good
    // coordinate pair and is loaded into state before any user action — that
    // let any web page do this:
    //
    //     <iframe src="https://…/hfcal/"> then postMessage {method:'getInputs'}
    //
    // and read back where the operator had been and what they were shooting at.
    // The iframe runs on the app's own origin, so it sees the operator's own
    // cached locations. For a field app used by Marines that is a position
    // leak, and position is the one thing this app must never hand out.
    //
    // Two changes. The bridge is OFF unless the embedding host asks for it by
    // loading the app with ?embed=1 — a host that legitimately embeds the app
    // builds that URL, a drive-by iframe does not. And replies now go to the
    // asking origin instead of being broadcast to '*'; operator data is never
    // sent to an opaque ("null") origin at all, because an opaque origin
    // cannot be checked. `ping` still answers without opt-in, carrying only
    // the version and signature, so an integrator gets a usable diagnostic and
    // a pointer instead of silence.
    function bridgeEnabled() {
      try {
        // has('embed') alone meant ?embed=0 ALSO turned the bridge on (Iris #3
        // note). Require the value to be truthy and not '0'.
        var v = new URLSearchParams(window.location.search).get('embed');
        return v !== null && v !== '0' && v !== 'false';
      } catch (e) { return false; }
    }

    // The load-bearing check. ?embed=1 is attacker-controllable — a hostile
    // page frames us with that param in the src and the old gate waved it
    // through. This one cannot be spoofed: reading a cross-origin parent's
    // location throws (same-origin policy), and an attacker cannot make their
    // page share our origin. Not framed, or framed by a same-origin parent =>
    // trusted. Framed by anyone else => it never sees operator data.
    function isCrossOriginFramed() {
      try {
        if (window.top === window.self) return false;
        void window.top.location.origin;   // throws iff cross-origin
        return false;
      } catch (e) { return true; }
    }

    function onMessage(ev) {
      var data = ev.data;
      if (!data || typeof data !== 'object' || data.type !== 'hfcalc:request') return;
      var reqId = data.id || null;
      var method = data.method;
      var params = data.params || {};
      var origin = (typeof ev.origin === 'string') ? ev.origin : '';
      var realOrigin = origin && origin !== 'null';

      function reply(ok, payload) {
        var msg = {
          type: 'hfcalc:response',
          id: reqId,
          ok: ok,
        };
        if (ok) msg.result = payload; else msg.error = String(payload);
        // Target the asker. '*' is only ever reached for errors and ping,
        // which carry no operator data.
        var target = realOrigin ? origin : '*';
        try {
          if (ev.source && ev.source.postMessage) {
            ev.source.postMessage(msg, target);
          } else if (window.parent && window.parent !== window) {
            window.parent.postMessage(msg, target);
          }
        } catch (e) { /* swallow */ }
      }

      if (method !== 'ping') {
        if (isCrossOriginFramed()) {
          reply(false, 'postMessage bridge refuses cross-origin frames: the reply '
            + 'can carry the operator\u2019s cached coordinates, and a framing page '
            + 'cannot be trusted with them. Use the URL-parameter channel or run '
            + 'the app first-party. See docs/AI-INTEGRATION.md.');
          return;
        }
        if (!bridgeEnabled()) {
          reply(false, 'postMessage bridge is disabled. The embedding host must '
            + 'load the calculator with ?embed=1 to turn it on. This is deliberate: '
            + 'without it any page could frame the app and read the operator\u2019s '
            + 'cached coordinates. See docs/AI-INTEGRATION.md.');
          return;
        }
        if (!realOrigin) {
          reply(false, 'postMessage bridge refuses opaque origins — it cannot verify '
            + 'who is asking, and the reply may contain coordinates.');
          return;
        }
        // Data-bearing methods need OPERATOR approval when the asker is
        // cross-origin. ?embed=1 alone cannot gate them: it is attacker-
        // supplied, and a popup opened with it is top-level so the framing
        // check passes (Iris round 2, B2). getInputs returns the operator's
        // grids outright; getResults and a parameterless calculate answer
        // from cached inputs, which gives away distance and bearing from the
        // operator's position. Same-origin askers already run our code and
        // need no approval — that is also what keeps the documented
        // same-origin integration working.
        var wantsData = method === 'getInputs' || method === 'getResults' || method === 'calculate';
        if (wantsData && origin !== window.location.origin
            && loadEmbedAllow().indexOf(origin) === -1) {
          // A denied origin is refused silently — re-raising the card on
          // every request would let a hostile page prompt-fatigue the
          // operator into a mistaken ALLOW (Iris R3-2).
          if (loadOriginList(EMBED_DENY_KEY).indexOf(origin) !== -1) {
            reply(false, 'This host (' + origin + ') was denied by the operator.');
            return;
          }
          setEmbedAsk(origin);
          reply(false, 'This host (' + origin + ') is not authorized to read '
            + 'operator data. The operator is being asked on screen; if they '
            + 'approve, send the request again. See docs/AI-INTEGRATION.md.');
          return;
        }
      }

      try {
        if (method === 'calculate') {
          api.calculate(params).then(function(r) { reply(true, r); }, function(e) { reply(false, e.message || String(e)); });
        } else if (method === 'getResults') {
          reply(true, api.getResults());
        } else if (method === 'getInputs') {
          reply(true, api.getInputs());
        } else if (method === 'reset') {
          api.reset(); reply(true, { reset: true });
        } else if (method === 'setFromLocation') {
          api.setFromLocation(params.value); reply(true, { set: 'from' });
        } else if (method === 'setToLocation') {
          api.setToLocation(params.value); reply(true, { set: 'to' });
        } else if (method === 'setLegEndHeight') {
          api.setLegEndHeight(params.value, params.unit); reply(true, { set: 'legEndHeight' });
        } else if (method === 'setMonth') {
          api.setMonth(params.value); reply(true, { set: 'month' });
        } else if (method === 'setTxWatts') {
          api.setTxWatts(params.value); reply(true, { set: 'txWatts' });
        } else if (method === 'ping') {
          reply(true, { pong: true, version: api.version, author: api.author, signature: api.signature });
        } else {
          reply(false, 'Unknown method: ' + method);
        }
      } catch (e) {
        reply(false, e.message || String(e));
      }
    }
    window.addEventListener('message', onMessage);

    // Announce readiness ONCE. This effect re-binds on every state change, so
    // firing here unconditionally re-broadcast hfcalc:ready on every keystroke
    // (Iris #17) — a host that re-inits on ready would thrash.
    if (!readyAnnouncedRef.current) {
      readyAnnouncedRef.current = true;
      try {
        window.dispatchEvent(new CustomEvent('hfcalc:ready', {
          detail: { version: api.version, author: api.author, signature: api.signature }
        }));
        if (window.parent && window.parent !== window) {
          window.parent.postMessage({ type: 'hfcalc:ready', version: api.version, signature: api.signature }, '*');
        }
      } catch (e) { /* noop */ }
    }

    return function cleanup() {
      window.removeEventListener('message', onMessage);
      try { delete window.HFCalc; } catch (e) {}
    };
  // Re-bind whenever any state setter or calculation context changes so the
  // API closure always reflects the freshest state.
  // month and txWatts were missing from this list — the closure's contract
  // and its contents disagreed, so getResults().frequency_check served stale
  // month/power to any external caller until some OTHER listed input changed.
  // The same class as every duplicated-fact bug in docs/VALIDATION.md Part 27.
  }, [loc1, loc2, freq, wireType, wireCore, effectiveGauge, results, pathCtx, legEndHeight, month, txWatts, planSetters]);

  return (
    <div style={{ background: T.bg, minHeight: '100vh', padding: '0 0 calc(60px + env(safe-area-inset-bottom)) 0' }}>
      <USMCStyleInjector />

      <div className="usmc-chrome" style={{ position: 'sticky', top: 0, zIndex: 100, background: 'rgba(8,12,7,0.97)', backdropFilter: 'blur(8px)', WebkitBackdropFilter: 'blur(8px)', borderBottom: '1px solid #1f2e17',
        // viewport-fit=cover + a black-translucent status bar let the page run
        // under the iOS clock/battery, which printed them on top of the title.
        // Reserve the notch inset (0 on devices that have none).
        paddingTop: 'calc(14px + env(safe-area-inset-top))',
        paddingBottom: 14,
        paddingLeft: 'calc(20px + env(safe-area-inset-left))',
        paddingRight: 'calc(20px + env(safe-area-inset-right))' }}>
        <div style={{ maxWidth: 520, margin: '0 auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '1rem', letterSpacing: '0.06em', lineHeight: 1.2 }}>HF FIELD ANTENNA CALC</div>
            <div style={{ color: T.accentText, fontSize: '0.62rem', letterSpacing: '0.1em', marginTop: 3, fontWeight: 600 }}>MADE BY {AUTHOR_NAME.toUpperCase()}</div>
            <div style={{ color: T.textMute, fontSize: '0.58rem', letterSpacing: '0.12em', marginTop: 1 }}>{AUTHOR_BRANCH} &nbsp;&middot;&nbsp; FIELD EXPEDIENT &nbsp;&middot;&nbsp; OFFLINE &nbsp;&middot;&nbsp; {'V' + APP_VERSION}</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexShrink: 0 }}>
            <button onClick={function() { setNight(function(n) { return !n; }); }}
              title={night ? 'Night mode on — tap for normal' : 'Night mode (red light) — preserves dark adaptation'}
              aria-label="Toggle red-light night mode"
              style={{ background: night ? '#3a0d00' : T.surfaceHi, color: night ? '#ff6a4a' : T.textSec,
                       border: '1px solid ' + (night ? '#7a2a14' : T.borderHi), borderRadius: 8,
                       padding: '7px 10px', fontSize: '0.7rem', fontWeight: 700, cursor: 'pointer', lineHeight: 1 }}>
              {night ? '\u25cf NIGHT' : '\u25cb NIGHT'}
            </button>
            <div style={{ width: 36, height: 36, borderRadius: 8, overflow: 'hidden', border: '1px solid #2e4422' }}>
              <img src={ICON_192} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </div>
          </div>
        </div>
        {/* One line, every tab: is it safe to lose signal? The refused-install
            case is a full card below instead — it must not be missable. */}
        <div style={{ maxWidth: 520, margin: '0 auto', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1, minWidth: 0 }}><OfflineStatus variant="strip" /></div>
          {!pwa.isInstalled && (
              <button data-install-chip onClick={function() {
                  // Native prompt where the browser offers one; otherwise the
                  // full step-by-step card on HELP (iPhone has no prompt).
                  if (pwa.deferredPrompt) pwa.install(); else goTo('help');
                }}
                aria-label="Install this app"
                style={{ background: T.accent, color: '#0e1409', border: 'none', borderRadius: 8,
                         padding: '5px 9px', fontSize: '0.64rem', fontWeight: 800, cursor: 'pointer', lineHeight: 1 }}>
                📲 INSTALL
              </button>
            )}
        </div>
      </div>

      <div style={{ maxWidth: 520, margin: '0 auto', padding: '20px 16px 0 16px' }}>

        {embedAsk && (
          <div className="usmc-card" style={{ marginBottom: 16, borderLeft: '3px solid ' + T.warn }}>
            <div style={{ color: T.warn, fontWeight: 700, fontSize: '0.7rem', letterSpacing: '0.12em' }}>EXTERNAL HOST REQUEST</div>
            <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.86rem', marginTop: 4, wordBreak: 'break-all' }}>{embedAsk}</div>
            <div style={{ color: T.textBody, fontSize: '0.76rem', lineHeight: 1.55, marginTop: 6 }}>
              This site is asking to read your calculator data — which can include your entered grids and results. Only allow a host you opened on purpose and trust with your position.
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
              <button
                onClick={function() {
                  addOriginTo(EMBED_ALLOW_KEY, embedAsk);
                  setEmbedAsk(null);
                }}
                style={{ flex: 1, background: T.accent, color: '#0e1409', border: 'none', borderRadius: 6, padding: '10px 0', fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.06em', cursor: 'pointer' }}>
                ALLOW THIS HOST
              </button>
              <button
                onClick={function() {
                  addOriginTo(EMBED_DENY_KEY, embedAsk);
                  setEmbedAsk(null);
                }}
                style={{ flex: 1, background: '#3a1810', color: '#ff9b86', border: '1px solid #7a3428', borderRadius: 6, padding: '10px 0', fontSize: '0.74rem', fontWeight: 700, letterSpacing: '0.06em', cursor: 'pointer' }}>
                DENY
              </button>
            </div>
            <div style={{ color: T.textDim, fontSize: '0.62rem', marginTop: 8, lineHeight: 1.45 }}>
              Both answers are remembered on this device — a denied host is refused without asking again. The recovery screen&#39;s CLEAR SAVED DATA forgets them.
            </div>
          </div>
        )}
        <UpdateBanner />
        <AndroidSwitchNotice />
        <ExportTextBox />
        <RosterPrompt appVersion={APP_VERSION} />
        <OfflineStatus variant="card" />

        {/* ── PLAN: the one job the app exists for, in the operator's order ── */}
        <div data-tab="plan" hidden={tab !== 'plan'}>
        <AboutBanner />
        <div style={{ background: '#2a1410', border: '1px solid #7a3428', borderLeft: '4px solid #c4442e', borderRadius: 8, padding: '12px 14px', marginBottom: 16 }}>
          <div style={{ color: '#ff9b86', fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.12em', marginBottom: 5 }}>
            ⚠ COMSEC WARNING
          </div>
          <div style={{ color: '#ffd9d0', fontSize: '0.82rem', fontWeight: 700, lineHeight: 1.5 }}>
            NEVER photograph a DAGR with crypto loaded.
          </div>
          <div style={{ color: '#e0b5ab', fontSize: '0.76rem', lineHeight: 1.55, marginTop: 4 }}>
            A photo of a keyed device is a reportable COMSEC incident. Zeroize first, use an unkeyed receiver, or read the grid off the screen and type it in by hand.
          </div>
        </div>

        <div className="usmc-card" style={{ marginBottom: 16 }}>
          <div className="usmc-section-label">YOUR STATION</div>
          <LocationInput
            label="Your Location"
            value={loc1}
            onChange={function(v) { editLoc(1, v); }}
            parsed={parsed1}
            error={errors.loc1}
          />
          <SitePicker label="your location" value={loc1} sites={sites} changeSites={changeSites} onPick={function(v) { editLoc(1, v); }} />
        </div>

        <div className="usmc-card" style={{ marginBottom: 16 }}>
          <div className="usmc-section-label">TARGET STATION</div>
          <LocationInput
            label="Target Location"
            value={loc2}
            onChange={function(v) { editLoc(2, v); }}
            parsed={parsed2}
            error={errors.loc2}
          />
          <SitePicker label="the target" value={loc2} sites={sites} changeSites={changeSites} onPick={function(v) { editLoc(2, v); }} />
        </div>


        <div className="usmc-card" style={{ marginBottom: 16 }}>
          <div className="usmc-section-label">ANTENNA SETTINGS</div>

          <div style={{ marginBottom: 14 }}>
            <label style={{ color: T.textSec, fontWeight: 600, fontSize: '0.72rem', display: 'block', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.1em' }}>Frequency (MHz)</label>
            <input
              className={'usmc-input' + (errors.freq ? ' usmc-input-error' : '')}
              type="number"
              min="1"
              max="30"
              step="0.01"
              value={freq}
              onChange={function(e) { setFreq(e.target.value); }}
              placeholder="e.g. 7.3"
            />
            {errors.freq && <div style={{ color: T.warn, fontSize: '0.72rem', marginTop: 5 }}>{errors.freq}</div>}

            <FreqCheckPanel results={results} freqStr={freq} month={month} onMonth={setMonth} pathCtx={pathCtx} txWatts={txWatts} onWatts={setTxWatts} />
          </div>

          <div>
            <label style={{ color: T.textSec, fontWeight: 600, fontSize: '0.72rem', display: 'block', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.1em' }}>Wire Core</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 6, marginBottom: 12 }}>
              {Object.keys(WIRE_CORES).map(function(coreKey) {
                var core = WIRE_CORES[coreKey];
                var active = wireCore === coreKey;
                var qualityColor = core.quality === 'excellent' ? T.accent
                                 : core.quality === 'good' ? '#b3c47e'
                                 : core.quality === 'fair' ? '#c87c3a'
                                 : '#9a4a3a';
                return (
                  <button key={coreKey} onClick={function() {
                    setWireCore(coreKey);
                    // Sync legacy wireType for backward compat
                    if (coreKey === 'copper_bare' || coreKey === 'copper_stranded' || coreKey === 'copper_insulated' || coreKey === 'copper_clad_steel') setWireType('copper');
                    else setWireType('steel');
                  }} style={{ padding: '8px 6px', background: active ? T.accentDim : T.bg, color: active ? T.textPrim : T.textMute, border: active ? '1.5px solid ' + T.accent : '1.5px solid ' + T.border, borderRadius: 6, fontWeight: 600, fontSize: '0.72rem', textAlign: 'left', lineHeight: 1.25, cursor: 'pointer' }}>
                    <div style={{ fontWeight: 700, letterSpacing: '0.04em', fontSize: '0.7rem' }}>{core.short}</div>
                    <div style={{ fontSize: '0.6rem', fontWeight: 500, marginTop: 3, color: active ? T.accentText : T.textDim, display: 'flex', justifyContent: 'space-between' }}>
                      <span>VF {core.vf_base}</span>
                      <span style={{ color: qualityColor, fontWeight: 700, textTransform: 'uppercase' }}>{core.quality}</span>
                    </div>
                  </button>
                );
              })}
            </div>
            {/* Per-core help line */}
            <div style={{ fontSize: '0.65rem', color: T.textMute, lineHeight: 1.45, marginBottom: 14, padding: '8px 10px', background: T.bg, borderRadius: 5, border: '1px solid ' + T.border }}>
              {WIRE_CORES[wireCore] ? WIRE_CORES[wireCore].note : ''}
            </div>

            <label style={{ color: T.textSec, fontWeight: 600, fontSize: '0.72rem', display: 'block', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.1em' }}>Wire Gauge (AWG)</label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 5, marginBottom: 8 }}>
              {Object.keys(WIRE_GAUGES).map(function(g) {
                var active = wireGauge === g && customGauge.trim() === '';
                return (
                  <button key={g} onClick={function() { setWireGauge(g); setCustomGauge(''); }} style={{ padding: '7px 0', background: active ? T.accentDim : T.bg, color: active ? T.textPrim : T.textMute, border: active ? '1.5px solid ' + T.accent : '1.5px solid ' + T.border, borderRadius: 5, fontWeight: 700, fontSize: '0.72rem', cursor: 'pointer' }}>
                    {g}
                  </button>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 }}>
              <input
                type="number"
                placeholder="Custom AWG"
                value={customGauge}
                onChange={function(e) { setCustomGauge(e.target.value); }}
                style={{ flex: 1, padding: '8px 10px', background: T.bg, color: T.textPrim, border: '1.5px solid ' + (customGauge.trim() !== '' ? T.accent : T.border), borderRadius: 5, fontSize: '0.78rem' }}
                min="2"
                max="40"
                step="1"
              />
              <div style={{ color: T.textMute, fontSize: '0.66rem', whiteSpace: 'nowrap' }}>
                {WIRE_GAUGES[effectiveGauge] ? WIRE_GAUGES[effectiveGauge].label : effectiveGauge + ' AWG'}
              </div>
            </div>
            {WIRE_GAUGES[effectiveGauge] && (
              <div style={{ fontSize: '0.65rem', color: T.textMute, fontStyle: 'italic' }}>
                {WIRE_GAUGES[effectiveGauge].strength} · ⌀ {WIRE_GAUGES[effectiveGauge].dia_mm.toFixed(2)} mm
              </div>
            )}
            <div style={{ fontSize: '0.66rem', color: T.accentText, marginTop: 8, fontWeight: 600 }}>
              Effective Velocity Factor: {computeVF(wireCore, effectiveGauge).toFixed(3)}
            </div>
          </div>

          <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid ' + T.border }}>
            <label style={{ color: T.textSec, fontWeight: 600, fontSize: '0.72rem', display: 'block', marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.1em' }}>Leg End Height</label>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                className="usmc-input"
                type="number"
                min="0"
                step="0.5"
                value={legEndStr}
                onChange={function(e) { setLegEndStr(e.target.value); }}
                placeholder="3"
                style={{ flex: 1 }}
              />
              <div style={{ display: 'flex', gap: 4 }}>
                {['in', 'ft'].map(function(u) {
                  var active = legEndUnit === u;
                  return (
                    <button key={u} onClick={function() { setLegEndUnit(u); }} style={{ padding: '8px 12px', background: active ? T.accentDim : T.bg, color: active ? T.textPrim : T.textMute, border: active ? '1.5px solid ' + T.accent : '1.5px solid ' + T.border, borderRadius: 5, fontWeight: 700, fontSize: '0.72rem', textTransform: 'uppercase', cursor: 'pointer' }}>
                      {u}
                    </button>
                  );
                })}
              </div>
            </div>
            <div style={{ fontSize: '0.65rem', color: T.textMute, marginTop: 6, lineHeight: 1.45 }}>
              {'= ' + legEndHeight.toFixed(3) + ' m · height of inverted-V / dipole leg ends above ground. Used to compute the optimal apex height for each antenna below.'}
            </div>
          </div>
        </div>

        {month !== monthNow && (
          <div data-month-note style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, background: T.bg, border: '1px solid ' + T.border, borderLeft: '3px solid ' + T.warn, borderRadius: 6, padding: '9px 12px', marginBottom: 12, color: T.textBody, fontSize: '0.78rem', lineHeight: 1.45 }}>
            <span>{'Planning for ' + ['January','February','March','April','May','June','July','August','September','October','November','December'][month - 1] + ', not this month.'}</span>
            <button onClick={function() { setMonth(null); }} style={{ background: T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '6px 10px', fontSize: '0.68rem', fontWeight: 700, cursor: 'pointer', flexShrink: 0 }}>USE THIS MONTH</button>
          </div>
        )}

        <button
          onClick={calculate}
          style={{ width: '100%', background: 'linear-gradient(135deg, #3d7a32 0%, #5a9e4b 100%)', color: '#fff', border: 'none', borderRadius: 8, padding: '15px 0', fontWeight: 700, fontSize: '0.92rem', letterSpacing: '0.1em', marginBottom: 24, boxShadow: '0 2px 16px rgba(90,158,75,0.25)' }}
        >
          CALCULATE
        </button>

        {results && (
          <div>
            <div className="usmc-card" style={{ marginBottom: 14 }}>
              <div className="usmc-section-label">Link Analysis</div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 16 }}>
                <div className="usmc-stat">
                  <div className="usmc-stat-label">Distance</div>
                  <div className="usmc-stat-val">{results.geo.distKm.toFixed(1) + ' km'}</div>
                  <div className="usmc-stat-sub">{results.geo.distMi.toFixed(1) + ' mi'}</div>
                </div>
                <div className="usmc-stat">
                  <div className="usmc-stat-label">Bearing To Target</div>
                  <div className="usmc-stat-val">{results.geo.bearing.toFixed(1) + '°'}</div>
                  <div className="usmc-stat-sub">{bearingToCardinal(results.geo.bearing) + ' · from your station'}</div>
                  <div style={{ color: T.accentText, fontSize: '0.66rem', fontWeight: 700, marginTop: 4, borderTop: '1px solid ' + T.border, paddingTop: 4 }}>
                    {(function() {
                      // A lensatic compass reads MAGNETIC — hand the operator the
                      // number they actually dial, not just the true bearing.
                      var d = declination(results.p1.lat, results.p1.lon);
                      if (typeof d !== 'number') return '';
                      var line = 'SET ' + trueToMagnetic(results.geo.bearing, d).toFixed(0) + '° ON COMPASS (mag)';
                      // The world magnetic model expires. Past that date
                      // declination() clamps to the last valid day and quietly
                      // returns a frozen value — say so rather than let the
                      // operator dial a stale number.
                      return isDeclinationModelCurrent() ? line : line + '  · MAG MODEL EXPIRED';
                    })()}
                  </div>
                  <div style={{ color: T.textMute, fontSize: '0.62rem', marginTop: 3 }}>
                    {'Back az ' + results.geo.backBearing.toFixed(1) + '° ' + bearingToCardinal(results.geo.backBearing) + ' (target aims here)'}
                  </div>
                </div>
              </div>
              <hr className="usmc-divider" style={{ margin: '0 0 14px 0' }} />
              <div style={{ fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.1em', color: T.textMute, marginBottom: 12, textTransform: 'uppercase' }}>
                {'Wire Lengths · ' + results.freq + ' MHz · ' + (WIRE_CORES[results.wireCore] ? WIRE_CORES[results.wireCore].short : results.wireType) + ' ' + results.wireGauge + ' AWG · VF ' + results.vf.toFixed(3)}
              </div>
              {[
                { label: '1/4 Wave  Leg', m: wavelength(results.freq, results.vf) / 4 },
                { label: '1/2 Wave  Dipole Total', m: wavelength(results.freq, results.vf) / 2 },
                { label: 'Full Wave', m: wavelength(results.freq, results.vf) },
              ].map(function(row) {
                var l = toLengths(row.m);
                return (
                  <div key={row.label} style={{ display: 'grid', gridTemplateColumns: '108px 1fr 1fr', gap: 8, marginBottom: 8, alignItems: 'center' }}>
                    <div style={{ color: T.textSec, fontSize: '0.7rem', fontWeight: 600, letterSpacing: '0.04em' }}>{row.label}</div>
                    <div className="usmc-stat" style={{ padding: '7px 10px' }}>
                      <div className="usmc-stat-label">Feet / Inches</div>
                      <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.88rem' }}>{l.ftIn}</div>
                    </div>
                    <div className="usmc-stat" style={{ padding: '7px 10px' }}>
                      <div className="usmc-stat-label">Meters</div>
                      <div style={{ color: T.textPrim, fontWeight: 700, fontSize: '0.88rem' }}>{l.m + ' m'}</div>
                    </div>
                  </div>
                );
              })}
            </div>



            {/* NEXT, right under the headline answer — at the bottom it sat
                nine screens down, under every build guide, where nobody finds it. */}
          <div className="usmc-card" style={{ marginBottom: 14 }}>
            <div className="usmc-section-label">NEXT</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              {[['🧭 Point it — compass', 'Compass'],
                ['💾 Save / share QR', 'Saved Shots & Export'],
                ['✓ Log the result', 'Field Truth Log'],
                ['🕑 24-hr forecast', '24-Hour Frequency Forecast'],
                ['📻 Rank SOI freqs', 'SOI — Assigned Frequencies']].map(function(j) {
                return (
                  <button key={j[1]} onClick={function() { goTo('tools', j[1]); }}
                    style={{ background: T.surfaceHi, color: T.textPrim, border: '1px solid ' + T.borderHi, borderRadius: 6, padding: '10px 8px', fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer', textAlign: 'left' }}>
                    {j[0]}
                  </button>
                );
              })}
            </div>
          </div>
            <div className="usmc-card" style={{ marginBottom: 14, borderLeft: '3px solid ' + T.warn }}>
              <div className="usmc-section-label" style={{ color: T.warn }}>Propagation Mode</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10, flexWrap: 'wrap' }}>
                <div style={{ background: T.accentDim, border: '1px solid ' + T.accent, borderRadius: 5, padding: '5px 11px', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em', color: T.textPrim }}>
                  {results.antennaData.zoneName}
                </div>
              </div>
              <div style={{ color: T.textBody, fontSize: '0.84rem', lineHeight: 1.6 }}>
                {results.antennaData.propagationNote}
              </div>
            </div>

            <SpaceWxCard freqMHz={results.freq} zone={results.directive.zone} />

            <AntennaDirectiveCard directive={results.directive} />

            <HopDiagram distKm={results.geo.distKm} freqMHz={results.freq} lat1={results.p1.lat} lon1={results.p1.lon} lat2={results.p2.lat} lon2={results.p2.lon} />

            <div style={{ fontFamily: "'Inter', sans-serif", fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase', color: T.textMute, marginBottom: 12, paddingLeft: 2 }}>Recommended Antennas</div>

            {results.antennaData.antennas.map(function(antenna, i) {
              return (
                <AntennaCard
                  key={antenna.name}
                  antenna={antenna}
                  freq={results.freq}
                  wireType={results.wireType}
                  wireLabel={(WIRE_CORES[results.wireCore] ? WIRE_CORES[results.wireCore].short : results.wireType) + ' ' + results.wireGauge + ' AWG'}
                  vf={results.vf}
                  primary={i === 0}
                  distKm={results.geo.distKm}
                  legEndHeight={legEndHeight}
                  takeoffDeg={results.directive.takeoffDeg}
                  zone={results.directive.zone}
                />
              );
            })}

            <div style={{ color: T.textDim, fontSize: '0.68rem', textAlign: 'center', marginTop: 12, letterSpacing: '0.04em' }}>
              Wire lengths use velocity factor {results.vf.toFixed(3)} ({WIRE_CORES[results.wireCore] ? WIRE_CORES[results.wireCore].label : results.wireType}, {results.wireGauge} AWG). Trim to best SWR.
            </div>
          </div>
        )}

        </div>

        {/* ── TOOLS: everything you use with a plan once you have one ── */}
        <div data-tab="tools" hidden={tab !== 'tools'}>
        <div style={{ color: T.textMute, fontSize: '0.72rem', margin: '0 2px 12px', lineHeight: 1.5 }}>
          Tools for the plan on the PLAN tab: point the antenna, see the day ahead, rank your assigned frequencies, save or share a plan, and log whether it closed.
        </div>
        <CompassCard
          selfLat={parsed1 && !isNaN(parsed1.lat) ? parsed1.lat : null}
          selfLon={parsed1 && !isNaN(parsed1.lon) ? parsed1.lon : null}
          targetBearingTrue={results ? results.geo.bearing : null}
          active={tab === 'tools'}
        />
        <FreqForecastCard results={results} freqStr={freq} month={month} onMonth={setMonth} pathCtx={pathCtx} txWatts={txWatts} onWatts={setTxWatts} />
        <SoiPanel isGroundWave={!!(results && results.directive.zone === 'groundwave')} results={results} pathCtx={pathCtx} month={month} txWatts={txWatts} cachedSFI={cachedSFI} cachedKp={cachedKp} />
        <SavedShots currentShot={currentShot} onRecalc={recalcShot} onClearStored={function() { setLoc1(DEFAULT_LOC1); setLoc2(DEFAULT_LOC2); clearPrefs(); changeSites(function() { return []; }); }} />
        <SitesCard sites={sites} changeSites={changeSites} failed={sitesFailed} />
        <TruthLog currentShot={currentShot} appVersion={APP_VERSION} />
        </div>

        {/* ── HELP: getting grids, and where everything lives ── */}
        <div data-tab="help" hidden={tab !== 'help'}>
        <InstallBanner pwa={pwa} />
        <DAGRInstructions />
        <div className="usmc-card" style={{ marginBottom: 16 }}>
          <div className="usmc-section-label">WHERE IS EVERYTHING</div>
          {[['PLAN', 'Your grid, the target, frequency and wire, CALCULATE — and the answer: will it close, what to build, where to point it.', 'plan', null],
            ['PLAN', 'COMSEC warning and the About / made-by card.', 'plan', null],
            ['TOOLS', 'Compass — walk onto the bearing.', 'tools', 'Compass'],
            ['TOOLS', '24-hour forecast — when the path opens and closes.', 'tools', '24-Hour Frequency Forecast'],
            ['TOOLS', 'SOI — rank your assigned frequencies for this path.', 'tools', 'SOI — Assigned Frequencies'],
            ['TOOLS', 'Saved shots, comm cards and the QR handoff.', 'tools', 'Saved Shots & Export'],
            ['PLAN', 'Pick or save a site by name, under each location box.', 'plan', 'YOUR STATION'],
            ['TOOLS', 'Your list of saved sites.', 'tools', 'Saved Sites'],
            ['TOOLS', 'Field truth log — did it close, and why not.', 'tools', 'Field Truth Log'],
            ['HELP', 'Pulling grids off a DAGR, or scanning its screen.', 'help', 'Get Coords From Your DAGR'],
            ['HELP', 'Installing the app on your phone or computer (also the 📲 INSTALL button up top).', 'help', null],
            ['HELP', 'What\u2019s new — the last few updates and when each reached this phone.', 'help', 'What\u2019s New'],
            ['TOP', 'Night mode (red light): the NIGHT button in the header, on every tab.', null, null]].map(function(r, i) {
            return (
              <button key={i} onClick={function() { if (r[2]) goTo(r[2], r[3]); }}
                style={{ display: 'flex', gap: 10, width: '100%', textAlign: 'left', background: 'transparent', border: 'none', borderBottom: '1px solid ' + T.border, padding: '9px 2px', cursor: r[2] ? 'pointer' : 'default' }}>
                <span style={{ color: T.accentText, fontSize: '0.62rem', fontWeight: 800, letterSpacing: '0.08em', minWidth: 46 }}>{r[0]}</span>
                <span style={{ color: T.textBody, fontSize: '0.74rem', lineHeight: 1.45 }}>{r[1]}</span>
              </button>
            );
          })}
        </div>
        <WhatsNew appVersion={APP_VERSION} />
        <RosterHelpCard />
        </div>


      </div>

      {/* Persistent footer attribution — visible whether or not results are shown */}
      <div style={{ maxWidth: 520, margin: '32px auto 0', padding: '20px 16px 16px', borderTop: '1px solid ' + T.border, textAlign: 'center' }}>
        <div style={{ color: T.accentText, fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em', marginBottom: 4 }}>
          MADE BY {AUTHOR_NAME.toUpperCase()}
        </div>
        <div style={{ color: T.textMute, fontSize: '0.62rem', letterSpacing: '0.1em', marginBottom: 6 }}>
          {AUTHOR_BRANCH} &nbsp;&middot;&nbsp; ORIGINAL WORK &nbsp;&middot;&nbsp; CC BY-NC-ND 4.0
        </div>
        <div style={{ color: T.textDim, fontSize: '0.58rem', letterSpacing: '0.06em' }}>
          {APP_SIGNATURE}
        </div>
        <div style={{ color: T.textMute, fontSize: '0.62rem', letterSpacing: '0.1em', marginTop: 6, fontWeight: 600 }}>
          {'v' + APP_VERSION}
        </div>
      </div>

      {/* Bottom tab bar. Safe-area padding keeps it clear of the iPhone home bar. */}
      <div style={{ height: 76 }} />
      <nav aria-label="Sections" className="usmc-chrome" style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 120,
        background: '#080c07', borderTop: '1px solid #1f2e17',
        paddingBottom: 'env(safe-area-inset-bottom)' }}>
        <div style={{ maxWidth: 520, margin: '0 auto', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr' }}>
          {[['plan', '📡', 'PLAN'], ['tools', '🧰', 'TOOLS'], ['help', '❓', 'HELP']].map(function(b) {
            var on = tab === b[0];
            return (
              <button key={b[0]} data-tab-btn={b[0]} aria-current={on ? 'page' : undefined}
                onClick={function() { setTab(b[0]); try { window.scrollTo(0, 0); } catch (e) { /* ignore */ } }}
                style={{ background: 'transparent', border: 'none', borderTop: '3px solid ' + (on ? T.accent : 'transparent'),
                  color: on ? T.accentText : T.textMute, padding: '8px 0 10px', cursor: 'pointer' }}>
                <div style={{ fontSize: '1.15rem', lineHeight: 1 }}>{b[1]}</div>
                <div style={{ fontSize: '0.64rem', fontWeight: 800, letterSpacing: '0.12em', marginTop: 4 }}>{b[2]}</div>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// build: hf-calc-rebuild-offline-v1
//
// HF Field Antenna Calculator
// Original work of Cpl Angeles-Gonzalez, Ezekiel S. — USMC
// Project signature: HFCALC-AG-EZK-USMC-v1
// Released under CC BY-NC-ND 4.0
//
// This source contains the author's full work product including original
// calculation logic, terrain modeling, antenna selection rules, and visual
// design. Removing or altering attribution notices does not transfer
// ownership of this work.
// ─────────────────────────────────────────────────────────────────────────────
