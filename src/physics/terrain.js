// Terrain lookup and great-circle path sampling.
//
// Pure functions with no React in them, split out of HFCalc.jsx in v1.26 so
// they can be unit-tested. They had never been under test: they were 230
// lines in the middle of a 4300-line component file.
//
// The terrain database is a coarse bounding-box model, not a DEM. It is good
// enough to answer "does this path cross ocean, desert or mountains" and is
// not good enough for anything finer; the adjustments it drives are stated as
// unmeasured heuristics in docs/VALIDATION.md.
// Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S., USMC.
// Project signature: HFCALC-AG-EZK-USMC-v1

// ══════════════════════════════════════════════════════════════════════════════
// EMBEDDED TERRAIN DATABASE
// All coordinates in decimal degrees (WGS-84).
// Each entry is a bounding box { latMin, latMax, lonMin, lonMax, type, name, elev? }
//   type: 'ocean' | 'lake' | 'mountain' | 'desert' | 'highland' | 'irrigated'
//   elev: approximate peak elevation in meters (mountains/highlands only)
// Points sampled along the great-circle path are classified using these boxes.
// When multiple boxes overlap, highest priority wins:
//   mountain > lake > ocean > irrigated > highland > desert
// ══════════════════════════════════════════════════════════════════════════════


import { isLand } from '../data/landMask.js';
import { elevationGridReady, elevMean, elevMax, elevCell, coarseMean, coarseMax, elevResolutionKm } from '../data/elevationGrid.js';
export const TERRAIN_DB = [
  // ── OCEANS & MAJOR SEAS ────────────────────────────────────────────────────
  // Open NW/central Pacific east of Japan and the Philippine Sea to the
  // dateline — was defaulting to land, wrecking WESTPAC path physics.

  // ── MAJOR LAKES ───────────────────────────────────────────────────────────
  { t:'lake', n:'Lake Superior',         latMin: 46.4,latMax: 49.0,lonMin:-92.0, lonMax:-84.5 },
  { t:'lake', n:'Lake Michigan',         latMin: 41.6,latMax: 46.1,lonMin:-88.0, lonMax:-84.7 },
  { t:'lake', n:'Lake Huron',            latMin: 43.0,latMax: 46.2,lonMin:-84.7, lonMax:-79.5 },
  { t:'lake', n:'Lake Erie',             latMin: 41.4,latMax: 43.0,lonMin:-83.5, lonMax:-78.9 },
  { t:'lake', n:'Lake Ontario',          latMin: 43.2,latMax: 44.3,lonMin:-79.9, lonMax:-76.0 },
  { t:'lake', n:'Lake Victoria',         latMin: -3.0,latMax:  0.5,lonMin: 31.5, lonMax:  35.0},
  { t:'lake', n:'Lake Tanganyika',       latMin: -8.8,latMax: -3.5,lonMin: 28.8, lonMax:  31.2},
  { t:'lake', n:'Lake Malawi',           latMin:-14.5,latMax: -9.5,lonMin: 33.7, lonMax:  35.3},
  { t:'lake', n:'Lake Baikal',           latMin: 51.5,latMax: 55.8,lonMin:103.7, lonMax: 110.0},
  { t:'lake', n:'Aral Sea',             latMin: 43.0,latMax: 47.0,lonMin: 58.0, lonMax:  62.0},
  { t:'lake', n:'Lake Chad',             latMin: 12.0,latMax: 14.5,lonMin: 13.0, lonMax:  16.0},
  { t:'lake', n:'Lake Titicaca',         latMin:-16.5,latMax:-15.2,lonMin:-70.0, lonMax: -68.5},
  { t:'lake', n:'Great Bear Lake',       latMin: 64.5,latMax: 67.0,lonMin:-124,  lonMax:-118  },
  { t:'lake', n:'Great Slave Lake',      latMin: 60.8,latMax: 62.5,lonMin:-117,  lonMax:-109  },
  // Hypersaline (saltier than the ocean), so 3 mS/m understates it — but the
  // freshwater class is still 10x better than the desert it was mistaken for.
  { t:'lake', n:'Salton Sea',            latMin: 33.10,latMax: 33.55,lonMin:-116.10,lonMax:-115.60 },

  // ── MOUNTAIN RANGES ───────────────────────────────────────────────────────
  // elev = typical peak height in meters (used for propagation penalty)
  { t:'mountain', n:'Himalayas / Tibetan Plateau', latMin: 27, latMax: 38, lonMin:  73, lonMax:  97,  elev: 6500 },
  { t:'mountain', n:'Karakoram / Hindu Kush',      latMin: 33, latMax: 38, lonMin:  69, lonMax:  77,  elev: 7000 },
  { t:'mountain', n:'Pamir Knot',                  latMin: 36, latMax: 40, lonMin:  70, lonMax:  76,  elev: 5500 },
  { t:'mountain', n:'Alps',                         latMin: 44, latMax: 48, lonMin:   6, lonMax:  15,  elev: 3800 },
  { t:'mountain', n:'Pyrenees',                     latMin: 42, latMax: 43.5,lonMin: -2, lonMax:   3,  elev: 3400 },
  { t:'mountain', n:'Caucasus',                     latMin: 41, latMax: 44, lonMin:  39, lonMax:  49,  elev: 4500 },
  { t:'mountain', n:'Andes (Colombia–Venezuela)',   latMin:  4, latMax: 12, lonMin: -75, lonMax: -65,  elev: 4500 },
  { t:'mountain', n:'Andes (Ecuador–Peru)',         latMin:-14, latMax:  4, lonMin: -81, lonMax: -74,  elev: 5500 },
  { t:'mountain', n:'Andes (Bolivia–Chile)',        latMin:-34, latMax:-14, lonMin: -72, lonMax: -65,  elev: 6500 },
  { t:'mountain', n:'Andes (Patagonia)',            latMin:-56, latMax:-34, lonMin: -73, lonMax: -68,  elev: 3800 },
  // Split (v1.51). As ONE box spanning 35-60N / 117-104W this swept in all of
  // Nevada and the eastern Mojave: Las Vegas came back as "Rocky Mountains,
  // 3500 m", which then charged a 3.5 km obstacle clearance to any path near
  // it — a large takeoff-angle error on southwest paths. The Rockies' western
  // edge runs much further east in the south (Colorado/Wasatch) than in the
  // north (Idaho/Montana Bitterroots), which one rectangle cannot express.
  { t:'mountain', n:'Northern Rockies',             latMin: 42, latMax: 60, lonMin:-117, lonMax:-104,  elev: 3500 },
  { t:'mountain', n:'Southern Rockies / Wasatch',   latMin: 35, latMax: 42, lonMin:-112, lonMax:-104,  elev: 3500 },
  { t:'mountain', n:'Sierra Nevada (CA)',           latMin: 36, latMax: 42, lonMin:-122, lonMax:-118,  elev: 3600 },
  { t:'mountain', n:'Cascade Range',                latMin: 42, latMax: 49, lonMin:-122, lonMax:-120,  elev: 3300 },
  // Split (v1.54). As ONE box spanning 33-47N / 85-68W this reached the
  // Atlantic and made the entire eastern seaboard a mountain: Camp Lejeune,
  // Norfolk, Philadelphia, New York and Boston all classified as rocky
  // highland, taking 1 mS/m conductivity instead of coastal ground. Same
  // defect as the Rockies box that swallowed Las Vegas (Part 42) — the range
  // runs NE-SW on a diagonal, which one rectangle cannot express. Peaks:
  // Mt Mitchell 2037 m, Mt Washington 1917 m.
  { t:'mountain', n:'Southern Appalachians',        latMin: 34.0, latMax: 39.0, lonMin: -84.5, lonMax: -79.5, elev: 2037 },
  { t:'mountain', n:'Central Appalachians',         latMin: 39.0, latMax: 43.0, lonMin: -80.5, lonMax: -75.5, elev: 1200 },
  { t:'mountain', n:'Northern Appalachians',        latMin: 43.0, latMax: 47.0, lonMin: -75.0, lonMax: -70.0, elev: 1917 },
  // Split (v1.56): as one box to 37N it swept in southern Spain, and real
  // terrain then labelled the Betic ranges seen from NAVSTA Rota as "Atlas
  // Mountains" — a range on the wrong continent. The Moroccan coast is south
  // of 35.9N; Spain's coast east of 1W is north of 37N.
  { t:'mountain', n:'Atlas Mountains (Morocco)',    latMin: 29, latMax: 35.9, lonMin:  -9, lonMax:  -1,  elev: 4167 },
  { t:'mountain', n:'Atlas Mountains (Algeria/Tunisia)', latMin: 32, latMax: 37, lonMin: -1, lonMax:   9,  elev: 2328 },
  { t:'mountain', n:'Ethiopian Highlands',          latMin:  6, latMax: 15, lonMin:  35, lonMax:  42,  elev: 3500 },
  { t:'mountain', n:'Drakensberg',                  latMin:-31, latMax:-27, lonMin:  27, lonMax:  31,  elev: 3400 },
  { t:'mountain', n:'Ural Mountains',               latMin: 50, latMax: 67, lonMin:  58, lonMax:  62,  elev: 1700 },
  { t:'mountain', n:'Altai Mountains',              latMin: 48, latMax: 52, lonMin:  83, lonMax:  90,  elev: 3500 },
  { t:'mountain', n:'Tian Shan',                    latMin: 39, latMax: 44, lonMin:  70, lonMax:  82,  elev: 5000 },
  { t:'mountain', n:'Zagros Mountains',             latMin: 28, latMax: 38, lonMin:  45, lonMax:  52,  elev: 4200 },
  { t:'mountain', n:'Pontic/Taurus',                latMin: 36, latMax: 42, lonMin:  30, lonMax:  44,  elev: 3800 },
  { t:'mountain', n:'Scandinavian Mountains',       latMin: 57, latMax: 71, lonMin:  12, lonMax:  28,  elev: 2400 },
  // ── WESTPAC / EUCOM theatres (v1.54) ─────────────────────────────────────
  // Added after auditing the near-field scan across real operating areas and
  // finding it saw a ridge at Yuma and nothing at Pohang, Iwakuni, Okinawa or
  // Lejeune — not because those places are flat, but because the database
  // stopped at continental-scale ranges. Peak elevations are published
  // figures. This is still not global coverage; nearFieldSurvey reports where
  // the model is blind rather than pretending the ground is clear.
  // The ranges inside the MCAGCC training area — the base cantonment sits at
  // ~610 m just south of them, so they are real relief to a station there.
  { t:'mountain', n:'Bullion Mountains (29 Palms)', latMin: 34.30, latMax: 34.65, lonMin: -116.30, lonMax: -115.85, elev: 1268 },
  { t:'mountain', n:'Taebaek Mountains (KR)',       latMin: 35.8, latMax: 38.5, lonMin: 128.2, lonMax: 129.4, elev: 1708 },
  { t:'mountain', n:'Sobaek Mountains (KR)',        latMin: 35.3, latMax: 37.0, lonMin: 127.4, lonMax: 128.4, elev: 1440 },
  { t:'mountain', n:'Japanese Alps',                latMin: 35.2, latMax: 36.9, lonMin: 137.2, lonMax: 138.6, elev: 3190 },
  { t:'mountain', n:'Chugoku Mountains (JP)',       latMin: 34.3, latMax: 35.5, lonMin: 131.5, lonMax: 133.6, elev: 1729 },
  { t:'mountain', n:'Kyushu Mountains (JP)',        latMin: 31.8, latMax: 33.3, lonMin: 130.5, lonMax: 131.9, elev: 1791 },
  { t:'mountain', n:'Yanbaru Hills (Okinawa)',      latMin: 26.5, latMax: 26.9, lonMin: 127.9, lonMax: 128.4, elev:  503 },
  { t:'mountain', n:'Luzon Cordillera (PH)',        latMin: 16.0, latMax: 18.5, lonMin: 120.5, lonMax: 121.5, elev: 2922 },
  { t:'mountain', n:'Zambales Mountains (PH)',      latMin: 14.6, latMax: 16.0, lonMin: 119.9, lonMax: 120.5, elev: 2037 },
  { t:'mountain', n:'New Guinea Highlands',         latMin: -8, latMax: -3, lonMin: 134, lonMax: 148,  elev: 4500 },
  { t:'mountain', n:'Southern Alps (NZ)',           latMin:-45, latMax:-43, lonMin: 167, lonMax: 172,  elev: 3700 },
  { t:'mountain', n:'Great Dividing Range (AU)',    latMin:-38, latMax:-16, lonMin: 146, lonMax: 153,  elev: 2200 },
  { t:'mountain', n:'Sierra Madre (Mexico)',        latMin: 20, latMax: 30, lonMin:-110, lonMax:-100,  elev: 3300 },
  { t:'mountain', n:'Brooks Range (Alaska)',        latMin: 67, latMax: 70, lonMin:-165, lonMax:-141,  elev: 2700 },
  { t:'mountain', n:'Alaska Range',                latMin: 61, latMax: 64, lonMin:-155, lonMax:-146,  elev: 5500 },
  { t:'mountain', n:'Coast Mountains (BC)',         latMin: 49, latMax: 60, lonMin:-133, lonMax:-122,  elev: 3500 },

  // ── DESERTS (affect conductivity negatively) ───────────────────────────────
  { t:'desert', n:'Sahara',             latMin: 15, latMax: 35, lonMin: -18, lonMax:  40, elev:  400 },
  { t:'desert', n:'Arabian Desert',     latMin: 20, latMax: 32, lonMin:  44, lonMax:  58, elev:  600 },
  { t:'desert', n:'Gobi Desert',        latMin: 38, latMax: 50, lonMin:  95, lonMax: 120, elev: 1200 },
  { t:'desert', n:'Karakum/Kyzylkum',   latMin: 37, latMax: 46, lonMin:  55, lonMax:  70, elev:  200 },
  { t:'desert', n:'Thar Desert',        latMin: 22, latMax: 30, lonMin:  68, lonMax:  76, elev:  200 },
  { t:'desert', n:'Atacama Desert',     latMin:-30, latMax:-18, lonMin: -72, lonMax: -67, elev: 2400 },
  { t:'desert', n:'Patagonian Desert',  latMin:-52, latMax:-38, lonMin: -70, lonMax: -63, elev:  600 },
  { t:'desert', n:'Great Basin (US)',   latMin: 35, latMax: 43, lonMin:-118, lonMax:-111, elev: 1500 },
  // ── AMERICAN SOUTHWEST, broken out (v1.51) ───────────────────────────────
  // This was ONE box — 'Mojave/Sonoran', 30-37N, 118-109W, elev 800 — which
  // charged the whole southwest a single elevation and a single desert
  // conductivity. Three things were wrong with real operational consequences:
  // MCAS Yuma (65 m, irrigated Colorado valley) was called 800 m dry desert;
  // Camp Pendleton, on the Pacific coast, was called desert; and the Salton
  // Sea, an 890 km2 lake, was called desert. Marines train across all three.
  // Split into the recognised desert subdivisions, with the training areas
  // and the local ranges that actually shape a takeoff angle called out.
  // Elevations are published figures for each region, not interpolations.
  { t:'desert', n:'Mojave Desert',      latMin: 34.0,latMax: 37.0,lonMin:-118.0,lonMax:-114.0, elev:  900 },
  { t:'desert', n:'Lower Colorado Desert', latMin: 32.0,latMax: 33.8,lonMin:-116.3,lonMax:-113.6, elev: 90 },
  { t:'desert', n:'Sonoran (Arizona Upland)', latMin: 31.3,latMax: 34.0,lonMin:-113.6,lonMax:-110.5, elev: 600 },
  // MCAGCC Twentynine Palms sits at ~610 m, not the Mojave's ~900 m average.
  { t:'desert', n:'Twentynine Palms',   latMin: 34.0,latMax: 34.6,lonMin:-116.4,lonMax:-115.6, elev:  700 },

  // ── IRRIGATED VALLEYS ─────────────────────────────────────────────────────
  // Wet agricultural soil in the middle of dry desert. Yuma is a major winter
  // produce region and the Imperial Valley is fed by the All-American Canal;
  // both conduct an order of magnitude better than the sand around them.
  { t:'irrigated', n:'Yuma Valley',     latMin: 32.40,latMax: 32.95,lonMin:-114.85,lonMax:-114.45, elev: 45 },
  { t:'irrigated', n:'Imperial Valley', latMin: 32.65,latMax: 33.25,lonMin:-116.05,lonMax:-115.35, elev:  0 },

  // ── SOUTHWEST RANGES that shape a takeoff angle out of Yuma ──────────────
  // Above the 800 m obstacle-clearance threshold, so these actually raise the
  // recommended angle for a station shooting across them — which is the whole
  // point of having them. Peak elevations: Sheep Mtn (Gila) 962 m, Signal Peak
  // (Kofa) 1486 m, Chocolate Mts ~754 m.
  { t:'mountain', n:'Gila Mountains (AZ)', latMin: 32.40,latMax: 32.90,lonMin:-114.32,lonMax:-114.08, elev:  962 },
  { t:'mountain', n:'Kofa / Castle Dome Mts', latMin: 33.00,latMax: 33.75,lonMin:-114.45,lonMax:-113.80, elev: 1486 },
  { t:'mountain', n:'Chocolate Mountains', latMin: 32.95,latMax: 33.55,lonMin:-115.45,lonMax:-114.75, elev:  754 },
  { t:'desert', n:'Australian Outback', latMin:-33, latMax:-20, lonMin: 117, lonMax: 142, elev:  400 },
  { t:'desert', n:'Namib Desert',       latMin:-28, latMax:-17, lonMin:  11, lonMax:  17, elev:  700 },
  { t:'desert', n:'Kalahari',           latMin:-26, latMax:-20, lonMin:  20, lonMax:  27, elev: 1000 },

  // ── HIGHLANDS / PLATEAUS ──────────────────────────────────────────────────
  { t:'highland', n:'Tibetan Plateau',  latMin: 28, latMax: 38, lonMin:  78, lonMax: 100, elev: 4500 },
  { t:'highland', n:'East African Rift',latMin:-12, latMax: 15, lonMin:  29, lonMax:  38, elev: 2000 },
  { t:'highland', n:'Colombian Massif', latMin:  1, latMax:  6, lonMin: -78, lonMax: -74, elev: 3200 },
  { t:'highland', n:'Anatolian Plateau',latMin: 37, latMax: 42, lonMin:  30, lonMax:  44, elev: 1200 },
  { t:'highland', n:'Iranian Plateau',  latMin: 26, latMax: 40, lonMin:  52, lonMax:  62, elev: 1200 },
  { t:'highland', n:'Central Asian Steppe',latMin:44,latMax:56,lonMin:  55, lonMax:  90, elev:  500 },
  { t:'highland', n:'Greenland Ice Sheet',latMin:60,latMax:84,lonMin:-55,  lonMax: -18, elev: 2800 },
];

// Priority for overlap resolution. 'irrigated' sits above highland/desert
// because it is the more specific claim: an irrigated valley inside a desert
// region is still irrigated.
export const TERRAIN_PRIORITY = {
  mountain: 6, lake: 5, ocean: 4, irrigated: 3, highland: 2, desert: 1,
};

// Conductivity table (mS/m) per terrain type. Classes follow the ground-
// conductivity bands in ITU-R P.832 / the FCC M3 conductivity maps.
export const TERRAIN_COND = {
  ocean:    5000,   // seawater — near perfect
  lake:     3,      // freshwater — similar to wet land
  mountain: 1,      // rocky, thin soil — poor
  desert:   0.3,    // very dry — terrible
  highland: 2,      // mixed
  land:     3,      // average continental interior
  // Irrigated cropland: wet agricultural soil, the "rich agricultural land"
  // band (10-30 mS/m) in the references above. This matters more than it
  // looks — ground-wave range goes as sqrt(cond), so an irrigated valley
  // carries a ground wave about 7x further than the dry desert around it,
  // and the antenna over it is markedly more efficient.
  irrigated: 15,
};

// Classify a single lat/lon point — returns { type, name, elev }
export function classifyPoint(lat, lon) {
  while (lon > 180) lon -= 360;
  while (lon < -180) lon += 360;
  // Feature boxes carry elevation, fresh-water, and conductivity a land/sea
  // mask cannot — but they are rectangles, and the desert/highland rectangles
  // overhang open water (the Sahara box spans the Mediterranean and Red Sea;
  // the Arabian box spans the Persian Gulf). The old ocean boxes outranked
  // desert/highland; when the mask replaced them, that ordering was silently
  // lost and the Med scored as desert (Iris round 2, finding A). So: where the
  // coastline mask says WATER, a desert/highland box does not apply. Mountain
  // and lake boxes still win outright, same as they outranked ocean boxes
  // before — coastal ranges and the Great Lakes rely on that.
  // On equal priority the SMALLER box wins — the more specific claim beats the
  // regional average. Without this the winner depended on array order, which
  // silently gave MCAGCC Twentynine Palms the Mojave's 900 m regional average
  // instead of its own 700 m, purely because the general box was listed first.
  // Ordering-dependent geography is the same trap as Parts 35/38/41.
  // REAL DATA GATES THE RECTANGLES (v1.56). With the elevation grid loaded,
  // a mountain or highland box only applies where the ground under it actually
  // rises. Four releases running (Parts 42-45) fixed a box that swept in
  // ground it should not — Las Vegas as the Rockies, the whole East Coast as
  // the Appalachians. With this gate that class of error cannot recur: a
  // rectangle can name a range, but it can no longer invent one.
  // KIND of ground from the coarse grid (a range is regional); HEIGHT from the
  // finest layer loaded (fine chunk where present).
  var cellMean = elevationGridReady() ? coarseMean(lat, lon) : null;
  var cellMax = elevationGridReady() ? coarseMax(lat, lon) : null;
  var hMean = elevationGridReady() ? elevMean(lat, lon) : null;
  var hMax = elevationGridReady() ? elevMax(lat, lon) : null;
  // Per POINT, not per app: the grid declines to answer on the ice sheets,
  // and there the box model carries on as before.
  var dem = cellMean !== null && cellMax !== null;
  var best = null;
  var bestPri = -1;
  var bestArea = Infinity;
  for (var i = 0; i < TERRAIN_DB.length; i++) {
    var e = TERRAIN_DB[i];
    if (lat >= e.latMin && lat <= e.latMax && lon >= e.lonMin && lon <= e.lonMax) {
      if (dem && !demSupports(e.t, cellMean, cellMax)) continue;
      var pri = TERRAIN_PRIORITY[e.t] || 0;
      var area = (e.latMax - e.latMin) * (e.lonMax - e.lonMin);
      if (pri > bestPri || (pri === bestPri && area < bestArea)) {
        bestPri = pri; bestArea = area; best = e;
      }
    }
  }
  var water = !isLand(lat, lon);
  if (best && !(water && (best.t === 'desert' || best.t === 'highland' || best.t === 'irrigated'))) {
    // Elevation from the data when it is loaded: a mountain reports the
    // highest point in its cell (what a ray must clear), anything else the
    // cell's mean (where a station stands). The box's single figure — one
    // peak height smeared across a whole range — is only the fallback.
    var bElev = best.elev || 0;
    if (dem) bElev = (best.t === 'mountain' || best.t === 'highland') ? hMax : hMean;
    return { type: best.t, name: best.n, elev: bElev, cond: TERRAIN_COND[best.t] };
  }
  // Rugged ground no box names is still rugged ground. Classified from the
  // data so mountains are found the same way everywhere, not only where
  // someone drew a rectangle (Part 45's audit: a ridge seen at Yuma, nothing
  // at Pohang, Okinawa or Iwakuni).
  if (dem && !water) {
    var demType = demTerrainType(cellMean, cellMax);
    if (demType === 'mountain') return { type: 'mountain', name: 'high ground', elev: hMax, cond: TERRAIN_COND.mountain };
    if (demType === 'highland') return { type: 'highland', name: 'high plateau', elev: hMax, cond: TERRAIN_COND.highland };
  }
  // Ocean vs land comes from a real 1-degree coastline bitmask, not from
  // hand-drawn ocean boxes (whose maintenance was a bug factory — the western
  // North Pacific was silently land for months, VALIDATION Parts 33/35).
  if (!water) return { type: 'land', name: null, elev: dem ? hMean : 0, cond: TERRAIN_COND.land };
  return { type: 'ocean', name: 'Ocean', elev: 0, cond: TERRAIN_COND.ocean };
}

// ── What the data says the ground is ──────────────────────────────────────────
// Thresholds on the 0.25-degree grid. MOUNTAIN is relief, not height: a cell
// whose highest point stands well above its own average is broken, steep
// ground — the thing that scatters a signal and blocks a low ray. HIGHLAND is
// height without that relief: a plateau (Tibet, the Altiplano, the Iranian
// plateau). Coastal plains and basins are neither, however a rectangle drawn
// around them says otherwise.
export const DEM_MOUNTAIN_RELIEF_M = 500;
export const DEM_MOUNTAIN_MIN_MAX_M = 900;
export const DEM_HIGHLAND_MEAN_M = 1500;
// A named box needs less than an unnamed cell — the box is independent
// evidence the range is there; the data only has to agree the ground rises.
export const DEM_BOX_MOUNTAIN_RELIEF_M = 200;
export const DEM_BOX_HIGHLAND_MEAN_M = 600;

export function demTerrainType(mean, max) {
  if (mean == null || max == null) return null;
  if (max >= DEM_MOUNTAIN_MIN_MAX_M && max - mean >= DEM_MOUNTAIN_RELIEF_M) return 'mountain';
  if (mean >= DEM_HIGHLAND_MEAN_M) return 'highland';
  return null;
}

// Does the ground under a box support what the box claims? Only mountain and
// highland are gated — deserts, lakes and irrigated valleys are about ground
// cover and water, which elevation cannot confirm or deny.
function demSupports(t, mean, max) {
  if (t === 'mountain') return max != null && mean != null
    && (max - mean >= DEM_BOX_MOUNTAIN_RELIEF_M || mean >= DEM_BOX_HIGHLAND_MEAN_M * 2);
  if (t === 'highland') return mean != null && mean >= DEM_BOX_HIGHLAND_MEAN_M;
  return true;
}

// ── GREAT-CIRCLE PATH SAMPLER ─────────────────────────────────────────────────
// Returns array of { lat, lon, frac, terrain }
export function samplePath(lat1, lon1, lat2, lon2, n) {
  n = n || 32;
  var D2R = Math.PI / 180;
  var R2D = 180 / Math.PI;
  var la1 = lat1 * D2R, lo1 = lon1 * D2R;
  var la2 = lat2 * D2R, lo2 = lon2 * D2R;
  var d = 2 * Math.asin(Math.sqrt(
    Math.pow(Math.sin((la2 - la1) / 2), 2) +
    Math.cos(la1) * Math.cos(la2) * Math.pow(Math.sin((lo2 - lo1) / 2), 2)
  ));
  var pts = [];
  for (var i = 0; i <= n; i++) {
    var f = i / n;
    var lat, lon;
    if (d < 1e-6) {
      lat = lat1; lon = lon1;
    } else {
      var A = Math.sin((1 - f) * d) / Math.sin(d);
      var B = Math.sin(f * d) / Math.sin(d);
      var x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
      var y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
      var z = A * Math.sin(la1) + B * Math.sin(la2);
      lat = Math.atan2(z, Math.sqrt(x * x + y * y)) * R2D;
      lon = Math.atan2(y, x) * R2D;
    }
    pts.push({ lat: lat, lon: lon, frac: f, terrain: classifyPoint(lat, lon) });
  }
  return pts;
}

// ── WHERE THE FINE TERRAIN IS NEEDED ──────────────────────────────────────────
// The points whose fine chunks a calculation should have loaded: both ends'
// 200 km horizon (scanned at 4 km — this is where detail decides the answer)
// and the path samples the terrain summary classifies. A 10-degree chunk is
// ~1,100 km across, so this is a handful of chunks even for a long shot.
export function terrainPointsForPath(lat1, lon1, lat2, lon2) {
  var pts = [[lat1, lon1], [lat2, lon2]];
  samplePath(lat1, lon1, lat2, lon2, 32).forEach(function(p) { pts.push([p.lat, p.lon]); });
  var D2R = Math.PI / 180, R2D = 180 / Math.PI, R = 6371;
  function along(a, b, c, d) {
    var la1 = a * D2R, lo1 = b * D2R, la2 = c * D2R, lo2 = d * D2R;
    var dd = 2 * Math.asin(Math.sqrt(Math.pow(Math.sin((la2 - la1) / 2), 2)
      + Math.cos(la1) * Math.cos(la2) * Math.pow(Math.sin((lo2 - lo1) / 2), 2)));
    if (!isFinite(dd) || dd < 1e-9) return;
    for (var km = 25; km <= Math.min(NEAR_FIELD_KM, dd * R); km += 25) {
      var f = km / (dd * R);
      var A = Math.sin((1 - f) * dd) / Math.sin(dd), B = Math.sin(f * dd) / Math.sin(dd);
      var x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
      var y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
      var z = A * Math.sin(la1) + B * Math.sin(la2);
      pts.push([Math.atan2(z, Math.sqrt(x * x + y * y)) * R2D, Math.atan2(y, x) * R2D]);
    }
  }
  along(lat1, lon1, lat2, lon2);
  along(lat2, lon2, lat1, lon1);
  return pts;
}

// ── NEAR-FIELD HORIZON ────────────────────────────────────────────────────────
// What the operator actually has to shoot OVER, scanned at its own resolution.
//
// The main path sampler uses a fixed number of points across the whole path,
// so on a 3,500 km shot the first sample after the station lands 110 km out —
// and a ridge 30 km off the end of the runway is never looked at. That is
// exactly the MCAS Yuma case: the Gila Mountains sit ~30 km east, and on any
// long eastward path they fell straight through the gap between samples.
//
// So the first 200 km get their own scan at ~4 km steps. The winner is the
// feature subtending the LARGEST ANGLE from the station — the horizon-setting
// one — measured as relief ABOVE THE STATION, not above sea level.
export const NEAR_FIELD_KM = 200;
export const NEAR_FIELD_STEP_KM = 4;
export const NEAR_FIELD_MIN_RELIEF_M = 300;

// Survey the near field and say WHICH of three things is true, because they
// are not the same and the old single return value hid the difference:
//
//   'blocked'     a mapped ridge rises above the station on this path.
//   'in_range'    the station is itself inside a mountain/highland box. The
//                 box model has one elevation for the whole range, so relief
//                 "above you" is zero and the local horizon is unresolvable —
//                 not absent. A station in the Norwegian mountains is not on
//                 a plain.
//   'none_mapped' nothing mapped rises above the station here. This is NOT a
//                 statement that the ground is clear. The database carries
//                 major ranges plus the few areas surveyed in detail; Kansas
//                 (really flat) and Okinawa (really hilly, unmapped at this
//                 scale) both land here and the model cannot tell them apart.
//
// Saying "clear" when the truth is "unmapped" is the kind of confident wrong
// answer this project keeps finding, so the model does not say it.
export function nearFieldSurvey(lat1, lon1, lat2, lon2) {
  if (elevationGridReady() && elevMean(lat1, lon1) !== null) {
    // With real data the question changes from "is anything MAPPED above
    // me" to "does the ground rise above me", which has a real answer
    // everywhere. Two states remain honest about the grid's ~25 km cells:
    //   'blocked'      — something rises 300 m+ above the station within 200 km.
    //   'local_relief' — the station's OWN cell is broken ground (its high
    //                    point 300 m+ above its average), so a ridge closer
    //                    than the cell size may be there and cannot be resolved.
    //   'clear'        — the data shows nothing rising above the station.
    var ob = nearFieldObstacle(lat1, lon1, lat2, lon2);
    var m = elevMean(lat1, lon1), x = elevMax(lat1, lon1);
    var rugged = (x - m) >= NEAR_FIELD_MIN_RELIEF_M;
    var t0 = classifyPoint(lat1, lon1);
    return {
      status: ob ? 'blocked' : (rugged ? 'local_relief' : 'clear'),
      obstacle: ob,
      // The resolution the answer was made at, so the screen can say how
      // small a hill could hide in it: ~4 km on a fine chunk, ~28 km coarse.
      resolutionKm: elevResolutionKm(lat1, lon1),
      txInRange: t0.type === 'mountain' || t0.type === 'highland',
      txTerrain: t0.name || t0.type,
      dem: true,
    };
  }
  var txTer = classifyPoint(lat1, lon1);
  var txInRange = txTer.type === 'mountain' || txTer.type === 'highland';
  var obstacle = nearFieldObstacle(lat1, lon1, lat2, lon2);
  return {
    status: obstacle ? 'blocked' : (txInRange ? 'in_range' : 'none_mapped'),
    obstacle: obstacle,
    txInRange: txInRange,
    txTerrain: txTer.name || txTer.type,
  };
}

export function nearFieldObstacle(lat1, lon1, lat2, lon2) {
  var D2R = Math.PI / 180, R2D = 180 / Math.PI, R = 6371;
  var la1 = lat1 * D2R, lo1 = lon1 * D2R, la2 = lat2 * D2R, lo2 = lon2 * D2R;
  var d = 2 * Math.asin(Math.sqrt(
    Math.pow(Math.sin((la2 - la1) / 2), 2) +
    Math.cos(la1) * Math.cos(la2) * Math.pow(Math.sin((lo2 - lo1) / 2), 2)));
  if (!isFinite(d) || d < 1e-9) return null;
  var totalKm = d * R;
  var txMean = elevationGridReady() ? elevMean(lat1, lon1) : null;
  // Where the station stands: the cell MEAN with real data (a station is not
  // on the highest point of its cell), the box figure without — or on an ice
  // sheet, where the grid declines to answer.
  var txElev = txMean !== null ? txMean : (classifyPoint(lat1, lon1).elev || 0);
  var txCell = txMean !== null ? elevCell(lat1, lon1) : -1;
  var reach = Math.min(NEAR_FIELD_KM, totalKm);
  var best = null;
  for (var km = NEAR_FIELD_STEP_KM; km <= reach; km += NEAR_FIELD_STEP_KM) {
    var f = km / totalKm;
    var A = Math.sin((1 - f) * d) / Math.sin(d);
    var B = Math.sin(f * d) / Math.sin(d);
    var x = A * Math.cos(la1) * Math.cos(lo1) + B * Math.cos(la2) * Math.cos(lo2);
    var y = A * Math.cos(la1) * Math.sin(lo1) + B * Math.cos(la2) * Math.sin(lo2);
    var z = A * Math.sin(la1) + B * Math.sin(la2);
    var lat = Math.atan2(z, Math.sqrt(x * x + y * y)) * R2D;
    var lon = Math.atan2(y, x) * R2D;
    var ter, crest;
    var sampleMax = txMean !== null ? elevMax(lat, lon) : null;
    if (sampleMax !== null) {
      // Any ground, named or not: a ridge blocks a ray whether or not anyone
      // drew a box around it. The station's own cell is skipped — its high
      // point could be under the station's feet; nearFieldSurvey reports that
      // case separately as 'local_relief' instead of guessing.
      if (elevCell(lat, lon) === txCell) continue;
      crest = sampleMax;
      ter = null;
    } else {
      ter = classifyPoint(lat, lon);
      if (ter.type !== 'mountain' && ter.type !== 'highland') continue;
      crest = ter.elev || 0;
    }
    var relief = crest - txElev;
    if (relief < NEAR_FIELD_MIN_RELIEF_M) continue;
    var deg = Math.atan2(relief / 1000, km) * R2D;
    if (!best || deg > best.subtendedDeg) {
      if (!ter) ter = classifyPoint(lat, lon);
      // Only a RANGE lends its name to a ridge. The first cut took whatever
      // box the sample sat in, and reported the Gila foothills east of MCAS
      // Yuma as "Yuma Valley — 720 m up": an irrigated-valley box naming a
      // mountain. Anything else is honestly "high ground".
      var rangeName = (ter.type === 'mountain' || ter.type === 'highland') && ter.name
        ? ter.name : 'high ground';
      // Distance is quantised by the grid: a cell's highest point could be
      // anywhere in it, so the crest is placed at the NEAREST point of the
      // first cell that carries it. That can only overstate the angle — the
      // safe side for a clearance — never understate it.
      best = { name: rangeName, elev: crest, distKm: km,
               reliefM: relief, subtendedDeg: deg };
    }
  }
  return best;
}

// ── PATH TERRAIN SUMMARY ──────────────────────────────────────────────────────
export function pathTerrainAnalysis(lat1, lon1, lat2, lon2, n) {
  var pts = samplePath(lat1, lon1, lat2, lon2, n || 32);
  var counts = { ocean: 0, lake: 0, mountain: 0, desert: 0, highland: 0, land: 0, irrigated: 0 };
  var names  = {};
  var maxElev = 0;
  var condSum = 0;
  var obstacleElevs = []; // elevations of mountain/highland hits
  var openSea = 0;        // samples BOTH maps call water (v1.69)

  pts.forEach(function(p) {
    var t = p.terrain;
    counts[t.type] = (counts[t.type] || 0) + 1;
    if (t.name) names[t.name] = (names[t.name] || 0) + 1;
    if (t.elev > maxElev) maxElev = t.elev;
    if (t.type === 'mountain' || t.type === 'highland') {
      obstacleElevs.push({ frac: p.frac, elev: t.elev, name: t.name });
    }
    condSum += Math.log(t.cond);
    // The coastline map is 1 degree wide a cell, so land near a shore can read
    // as ocean. Harmless for a takeoff angle; not for a claim that ground wave
    // reaches 200 km. The elevation data has to show no ground there as well.
    if (t.type === 'ocean') {
      var h = elevationGridReady() ? elevMax(p.lat, p.lon) : 0;
      if (h === null || h === 0) openSea += 1;
    }
  });

  var total = pts.length;
  var fracs = {};
  Object.keys(counts).forEach(function(k) { fracs[k] = counts[k] / total; });

  // Geometric-mean effective conductivity (log-weighted)
  var condMSm = Math.exp(condSum / total);

  // Key obstacle: the highest point along the path (for takeoff angle calc)
  var keyObstacle = null;
  if (obstacleElevs.length > 0) {
    obstacleElevs.sort(function(a, b) { return b.elev - a.elev; });
    keyObstacle = obstacleElevs[0];
  }

  var namedBodies = Object.keys(names).filter(function(k) {
    return TERRAIN_DB.some(function(e) { return e.n === k && (e.t === 'ocean' || e.t === 'lake'); });
  });
  var namedMountains = Object.keys(names).filter(function(k) {
    return TERRAIN_DB.some(function(e) { return e.n === k && (e.t === 'mountain' || e.t === 'highland'); });
  });

  return {
    pts:           pts,
    fracs:         fracs,
    // Every obstacle on the path, not just the tallest. The near-field
    // clearance rule needs these because the horizon a station actually has
    // to shoot over is set by whatever subtends the LARGEST ANGLE from where
    // it stands — usually a modest ridge a few km away, not the highest peak
    // a thousand km down the path (v1.52).
    obstacles:     obstacleElevs,
    // The horizon-setting feature in the first 200 km, scanned at its own
    // resolution so it cannot fall between path samples on a long shot.
    nearObstacle:  nearFieldObstacle(lat1, lon1, lat2, lon2),
    // ...and WHY there is no obstacle, when there is none. See nearFieldSurvey:
    // "nothing mapped" is not "clear", and the app must not imply otherwise.
    nearSurvey:    nearFieldSurvey(lat1, lon1, lat2, lon2),
    // The FAR end's horizon, scanned the same way from the other station.
    // The ray arrives at the far antenna at (by reciprocity) the same low
    // angle it left at — so a ridge beside the far station blocks the path
    // exactly as one beside you does. Only the transmitter's side used to be
    // checked (v1.56).
    farObstacle:   nearFieldObstacle(lat2, lon2, lat1, lon1),
    // Ground elevation at the transmitter, so clearance can be computed as
    // relief ABOVE THE STATION rather than above sea level. A 962 m ridge is
    // 900 m of obstacle from Yuma at 65 m, and almost nothing from a station
    // already at 900 m in the Mojave.
    txElevM:       (elevationGridReady() && elevMean(lat1, lon1) !== null) ? elevMean(lat1, lon1)
                   : ((pts[0] && pts[0].terrain) ? (pts[0].terrain.elev || 0) : 0),
    rxElevM:       elevationGridReady() ? elevMean(lat2, lon2) : null,
    elevationData: elevationGridReady(),
    condMSm:       condMSm,
    maxElev:       maxElev,
    keyObstacle:   keyObstacle,
    namedBodies:   namedBodies,
    namedMountains:namedMountains,
    oceanFrac:     fracs.ocean || 0,
    openSeaFrac:   openSea / total,
    landFrac:      (fracs.land || 0) + (fracs.highland || 0) + (fracs.irrigated || 0),
    mountainFrac:  fracs.mountain || 0,
    desertFrac:    fracs.desert || 0,
  };
}

// calcTakeoffAngle(), groundWaveMultiplier(), chordalHopPossible(), HOP,
// and calcHops() now live in propagation.js (imported above).
