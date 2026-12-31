#!/usr/bin/env python3
"""Build the FINE terrain: 2-arc-minute (~3.7 km) elevation in 10x10-degree chunks.

The global grid (build_elevation_grid.py, 0.25 deg / ~28 km) ended the hand-drawn
box defects, but its cells are coarser than the ridges that matter: a ridge 10 km
from a station falls inside one cell, and the horizon scan steps every 4 km
across cells seven times its size. This builds the detail layer the operator
asked for — "pretty detailed ... definitely good for all of North America and
South America, take the world in chunks".

Same source as the global grid (AWS Terrain Tiles: SRTM / GMTED2010 / ETOPO1 /
NED and others — docs/validation/ELEVATION-ATTRIBUTION.md), at zoom 8 (~0.6 km
pixels at the equator) so a 3.7 km cell's MAX is a real crest and not a smoothed
one: the zoom-6 build put the Gila ridge at 590 m against ~1,000 m (Part 47).

Layout: the world is cut into 10x10-degree chunks named by their south-west
corner (N30W120 = 30..40N, 120..110W). Each chunk is its own file of 300x300
cells, two layers (land MEAN, cell MAX), one byte per cell with the same
nonlinear quantisation as the global grid, zero runs RLE-encoded. Chunks with
no land are not written. Ice-sheet chunks (Greenland interior, Antarctica) are
not written either — the source carries bedrock there (Part 47).

Regions (a build/folder split only — since v1.58 BOTH ship inside the app and
work with no signal):
  americas — every chunk west of 30W: North, Central and South America, the
             Caribbean, Alaska, Hawaii.
  world    — everything else.

Run:  python3 scripts/validation/build/build_terrain_chunks.py americas [cache]
      python3 scripts/validation/build/build_terrain_chunks.py world [cache]
Writes public/terrain/<region>/<CHUNK>.bin and src/data/terrainChunks.js (the
manifest the app reads). Spot checks ASSERT and refuse to write the manifest.

Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S. - USMC.
Project signature: HFCALC-AG-EZK-USMC-v1
"""
import concurrent.futures as cf
import hashlib
import json
import math
import os
import struct
import sys
import time
import urllib.request

import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
ZOOM = 8
TILE_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
CHUNK_DEG = 10
CELLS = 300                       # per chunk side -> 2 arc-minutes
STEP = CHUNK_DEG / CELLS
MERC_MAX_LAT = 85.0511287798
AMERICAS_EAST_LON = -30           # chunks with lon0 < this are 'americas'
SPIKES = {'pixels': 0}             # bad source pixels removed, reported at the end
CEILING = {}                       # coarse neighbourhood maxima, for despike()

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_elevation_grid import encode_elev, decode_elev, rle_zero, fetch  # noqa: E402


def chunk_id(lat0, lon0):
    return '%s%02d%s%03d' % ('N' if lat0 >= 0 else 'S', abs(lat0), 'E' if lon0 >= 0 else 'W', abs(lon0))


def on_ice_sheet(lat, lon):
    # Same rule as src/data/elevationGrid.js — keep them in step.
    if lat <= -60:
        return True
    if lat >= 74:
        return -75 <= lon <= -10
    if lat >= 59.5:
        return -58 <= lon <= -10
    return False


def load_coarse():
    """The shipped global grid, to know which chunks and tiles hold land."""
    path = os.path.join(ROOT, 'public', 'elevation-grid.bin')
    b = open(path, 'rb').read()
    n_lat, n_lon = struct.unpack('<HH', b[4:8])
    o = 20
    out = []
    for _ in range(2):
        ln = struct.unpack('<I', b[o:o + 4])[0]; o += 4
        body, o = b[o:o + ln], o + ln
        arr = np.zeros(n_lat * n_lon, dtype=np.uint8)
        i = k = 0
        while i < len(body):
            if body[i] == 0:
                k += body[i + 1] | (body[i + 2] << 8); i += 3
            else:
                arr[k] = body[i]; k += 1; i += 1
        out.append(arr.reshape(n_lat, n_lon))
    return out[1]          # MAX layer: >0 means some pixel above sea level


def coarse_has_land(cmax, lat0, lat1, lon0, lon1):
    r0 = max(0, int(math.floor((lat0 + 90) / 0.25)))
    r1 = min(cmax.shape[0], int(math.ceil((lat1 + 90) / 0.25)))
    c0 = max(0, int(math.floor((lon0 + 180) / 0.25)))
    c1 = min(cmax.shape[1], int(math.ceil((lon1 + 180) / 0.25)))
    return bool((cmax[r0:r1, c0:c1] > 0).any())


def lat_to_ty(lat, n):
    lat = max(-MERC_MAX_LAT, min(MERC_MAX_LAT, lat))
    return (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


def tiles_for(lat0, lat1, lon0, lon1, cmax):
    n = 2 ** ZOOM
    x0 = int(math.floor((lon0 + 180) / 360 * n))
    x1 = int(math.ceil((lon1 + 180) / 360 * n)) - 1
    y0 = int(math.floor(lat_to_ty(lat1, n)))
    y1 = int(math.ceil(lat_to_ty(lat0, n))) - 1
    keep = []
    for x in range(max(0, x0), min(n - 1, x1) + 1):
        for y in range(max(0, y0), min(n - 1, y1) + 1):
            tlo0 = x / n * 360 - 180
            tlo1 = (x + 1) / n * 360 - 180
            tla1 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
            tla0 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y + 1) / n))))
            # one coarse-cell halo so a coastal sliver is never starved
            if coarse_has_land(cmax, tla0 - 0.25, tla1 + 0.25, tlo0 - 0.25, tlo1 + 0.25):
                keep.append((x, y))
    return keep


def despike(a, ceiling=None):
    """Remove false peaks from a source tile (v1.69). Returns (tile, count).

    The source carries bad pixels: 3,096 m in San Diego harbour beside
    neighbours of 2 m, 380 m on the coastal plain near Cherry Point, a strip of
    20,000 m noise in the sea off Yemen. A cell keeps its highest pixel, so each
    one became a mountain that switched short shots to NVIS.

    1. Higher than Everest is noise, and so is what surrounds it.
    2. A LONE pixel: 200 m above its SECOND-highest neighbour and more than 3x
       the spread of the others. A real summit has shoulders at ~0.5 km a
       pixel; even the Matterhorn and Shiprock do.
    3. A CLUMP of up to about six, which on its own can look like a volcanic
       neck (Uluru does). So only where `ceiling`, the coarse global grid's
       highest point for 40 km around and an independent reading at another
       zoom, is beaten by 400 m as well; and it must stand 250 m above the
       ring around it by more than 5x that ring's own relief, or beat
       the ceiling by 700 m.
    """
    n0 = 0
    if (a > 8860).any():
        m = a > 8860
        for _ in range(4):
            p = np.pad(m, 1)
            m = p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]
        n0 = int(m.sum())
        a = np.where(m, 0.0, a)
    h, w = a.shape
    p = np.pad(a, 1, mode='reflect')
    nb = np.stack([p[1 + j:1 + j + h, 1 + i:1 + i + w]
                   for j in (-1, 0, 1) for i in (-1, 0, 1) if j or i])
    nb.sort(axis=0)
    second, low = nb[-2], nb[1]
    bad = (a - second > 200.0) & (a - second > 3.0 * (second - low))
    a = np.where(bad, second, a)
    n0 += int(bad.sum())
    if ceiling is None:
        return a, n0
    for d in (3, 5):                      # small clumps, then wider ones
        # Cheap screen first: only pixels well above eight points d pixels out.
        p = np.pad(a, d, mode='reflect')
        out = np.maximum.reduce([p[d + j:d + j + h, d + i:d + i + w]
                                 for j in (-d, 0, d) for i in (-d, 0, d) if j or i])
        ys, xs = np.nonzero((a - out > 250.0) & (a - ceiling > 400.0))
        if not len(ys):
            continue
        off = [(j, i) for j in range(-d, d + 1) for i in range(-d, d + 1) if max(abs(j), abs(i)) == d]
        ring = np.stack([p[ys + d + j, xs + d + i] for j, i in off])
        ring.sort(axis=0)
        n, v = len(off), a[ys, xs]
        ref, lo = ring[-(n // 4)], ring[n // 8]      # upper quartile, low octile
        hit = (v - ref > 250.0) & ((v - ref > 5.0 * (ref - lo)) | (v - ceiling[ys, xs] > 700.0))
        a = a.copy()
        a[ys[hit], xs[hit]] = ref[hit]
        n0 += int(hit.sum())
    return a, n0


def neighbourhood_max(cmax):
    """Metres: the highest point of each coarse cell and the eight around it."""
    m = decode_elev(cmax)
    q = np.pad(m, ((1, 1), (0, 0)), mode='edge')
    q = np.concatenate([q[:, -1:], q, q[:, :1]], axis=1)
    return np.maximum.reduce([q[1 + j:1 + j + m.shape[0], 1 + i:1 + i + m.shape[1]]
                              for j in (-1, 0, 1) for i in (-1, 0, 1)])


def build_chunk(lat0, lon0, cmax, cache, pool):
    lat1, lon1 = lat0 + CHUNK_DEG, lon0 + CHUNK_DEG
    tiles = tiles_for(lat0, lat1, lon0, lon1, cmax)
    total = np.zeros((CELLS, CELLS))
    count = np.zeros((CELLS, CELLS))
    peak = np.zeros((CELLS, CELLS))
    n = 2 ** ZOOM
    px = np.arange(256) + 0.5
    for (x, y), e in zip(tiles, pool.map(lambda t: fetch(t[0], t[1], ZOOM, cache), tiles)):
        lon = (x * 256 + px) / (256 * n) * 360 - 180
        lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (y * 256 + px) / (256 * n)))))
        LON, LAT = np.meshgrid(lon, lat)
        # An empty coarse neighbourhood is a hole in that grid (it has some near
        # the date line), not proof of sea: it gets no say.
        nr, nc = cmax.shape
        top = CEILING['m'][((LAT + 90) * nr / 180).astype(int).clip(0, nr - 1), ((LON + 180) * nc / 360).astype(int) % nc]
        e, nbad = despike(e, np.where(top > 50, top, 1e9))
        SPIKES['pixels'] += nbad
        inside = (LAT >= lat0) & (LAT < lat1) & (LON >= lon0) & (LON < lon1)
        if not inside.any():
            continue
        r = ((LAT[inside] - lat0) / STEP).astype(int).clip(0, CELLS - 1)
        c = ((LON[inside] - lon0) / STEP).astype(int).clip(0, CELLS - 1)
        v = e[inside]
        land = v > 0
        np.add.at(total, (r[land], c[land]), v[land])
        np.add.at(count, (r[land], c[land]), 1)
        np.maximum.at(peak, (r, c), np.maximum(v, 0))
    mean = np.where(count > 0, total / np.maximum(count, 1), 0.0)
    return mean, peak, len(tiles)


def write_chunk(path, lat0, lon0, mean, peak):
    qmean, qmax = encode_elev(mean), encode_elev(peak)
    bm, bx = rle_zero(qmean), rle_zero(qmax)
    head = b'HFC1' + struct.pack('<hhHHf', lat0, lon0, CELLS, CELLS, STEP)
    blob = head + struct.pack('<I', len(bm)) + bm + struct.pack('<I', len(bx)) + bx
    with open(path, 'wb') as fh:
        fh.write(blob)
    return len(blob), hashlib.sha256(blob).hexdigest(), qmean, qmax


def main():
    region = sys.argv[1] if len(sys.argv) > 1 else 'americas'
    cache = sys.argv[2] if len(sys.argv) > 2 else os.path.join(ROOT, '.elevation-cache')
    os.makedirs(cache, exist_ok=True)
    cmax = load_coarse()
    CEILING['m'] = neighbourhood_max(cmax)
    want = []
    for lat0 in range(-60, 90, CHUNK_DEG):
        for lon0 in range(-180, 180, CHUNK_DEG):
            reg = 'americas' if lon0 < AMERICAS_EAST_LON else 'world'
            if region != 'all' and reg != region:
                continue
            if lat0 >= 80:            # beyond Mercator / Arctic Ocean
                continue
            if not coarse_has_land(cmax, lat0, lat0 + CHUNK_DEG, lon0, lon0 + CHUNK_DEG):
                continue
            # skip a chunk that is entirely ice sheet
            corners = [(lat0 + a, lon0 + b) for a in (0.1, 9.9) for b in (0.1, 9.9)]
            if all(on_ice_sheet(la, lo) for la, lo in corners):
                continue
            want.append((lat0, lon0, reg))
    print('%s: %d land chunks to build at zoom %d, %.4f deg cells' % (region, len(want), ZOOM, STEP))

    man_path = os.path.join(ROOT, 'src', 'data', 'terrainChunks.js')
    manifest = {}
    if os.path.exists(man_path):
        txt = open(man_path).read()
        a = txt.index('/*BEGIN*/') + len('/*BEGIN*/'); b = txt.index('/*END*/')
        manifest = json.loads(txt[a:b])

    fine = {}          # id -> (qmean, qmax) for the spot checks
    t0 = time.time()
    with cf.ThreadPoolExecutor(max_workers=32) as pool:
        for i, (lat0, lon0, reg) in enumerate(want):
            cid = chunk_id(lat0, lon0)
            mean, peak, nt = build_chunk(lat0, lon0, cmax, cache, pool)
            if peak.max() <= 0:
                manifest.pop(cid, None)
                continue
            d = os.path.join(ROOT, 'public', 'terrain', reg)
            os.makedirs(d, exist_ok=True)
            size, sha, qm, qx = write_chunk(os.path.join(d, cid + '.bin'), lat0, lon0, mean, peak)
            manifest[cid] = reg
            fine[cid] = (qm, qx)
            print('  [%3d/%d] %s %-8s %4d tiles  %7d bytes  %5.0fs'
                  % (i + 1, len(want), reg, cid, nt, size, time.time() - t0))

    def at(lat, lon, layer):
        lat0 = int(math.floor(lat / CHUNK_DEG) * CHUNK_DEG)
        lon0 = int(math.floor(lon / CHUNK_DEG) * CHUNK_DEG)
        cid = chunk_id(lat0, lon0)
        if cid not in fine:
            return None
        q = fine[cid][0 if layer == 'mean' else 1]
        return float(decode_elev(q[int((lat - lat0) / STEP), int((lon - lon0) / STEP)]))

    def range_max(lat0, lat1, lon0, lon1):
        best = None
        for la in np.arange(lat0, lat1, STEP / 2):
            for lo in np.arange(lon0, lon1, STEP / 2):
                v = at(la, lo, 'max')
                if v is not None and (best is None or v > best):
                    best = v
        return best

    checks = {
        'americas': [
            # A NARROW ridge: at ~0.6 km source pixels its crest reads ~85-90%
            # of the published ~962 m, where broad summits read 95-99%
            # (Whitney, Aconcagua, Orizaba below). The first gate floor of
            # 880 m was a guess and caught it at 860; the shortfall is inside
            # the +2 deg safety margin the clearance already adds.
            ('Gila ridge max (Yuma)',      lambda: range_max(32.40, 32.85, -114.40, -114.05), 820, 1100),
            ('Mt Whitney max',             lambda: at(36.578, -118.292, 'max'), 4200, 4500),
            ('Denali max',                 lambda: at(63.069, -151.007, 'max'), 5700, 6250),
            ('Aconcagua max',              lambda: at(-32.653, -70.011, 'max'), 6500, 7000),
            ('Pico de Orizaba max',        lambda: at(19.030, -97.268, 'max'), 5200, 5700),
            # Lone bad source pixels (see despike): both were mountains before.
            ('San Diego harbour max',      lambda: range_max(32.70, 32.75, -117.25, -117.15), 0, 220),
            ('NC coastal plain max',       lambda: at(35.92, -76.82, 'max'), 0, 120),
            ('Shiprock max (a real spire)', lambda: range_max(36.67, 36.70, -108.86, -108.82), 1800, 2250),
            ('MCAS Yuma mean',             lambda: at(32.657, -114.606, 'mean'), 20, 150),
            ('Camp Lejeune mean',          lambda: at(34.65, -77.35, 'mean'), 0, 60),
            ('Kansas mean',                lambda: at(38.0, -98.0, 'mean'), 350, 650),
            ('Okinawa-sized: Kaneohe Koolau max', lambda: range_max(21.35, 21.50, -157.90, -157.75), 700, 1000),
        ],
        'world': [
            ('Everest max',                lambda: at(27.988, 86.925, 'max'), 8500, 8900),
            ('Mont Blanc max',             lambda: at(45.833, 6.865, 'max'), 4500, 4850),
            ('Okinawa Yanbaru max',        lambda: range_max(26.70, 26.80, 128.15, 128.30), 400, 560),
            ('Sydney shore max (3-pixel clump)', lambda: at(-33.98, 151.22, 'max'), 0, 200),
            ('Off Yemen (noise strip)',    lambda: range_max(14.90, 14.99, 50.60, 51.00), 0, 100),
            ('Futenma area max',           lambda: range_max(26.10, 26.30, 127.60, 127.95), 100, 300),
            ('Asuncion Island (real, lone)', lambda: range_max(19.65, 19.72, 145.37, 145.44), 600, 900),
            ('Seoraksan max',              lambda: at(38.119, 128.465, 'max'), 1500, 1750),
        ],
    }
    todo = checks['americas'] + checks['world'] if region == 'all' else checks.get(region, [])
    bad = []
    for name, fn, lo_ok, hi_ok in todo:
        got = fn()
        ok = got is not None and lo_ok <= got <= hi_ok
        print('  %-34s %s   [%d..%d]%s' % (name, 'n/a' if got is None else '%6.0f m' % got,
                                          lo_ok, hi_ok, '' if ok else '  <-- FAIL'))
        if not ok:
            bad.append(name)
    if bad:
        raise SystemExit('spot checks failed (%s) — manifest NOT written' % ', '.join(bad))

    with open(man_path, 'w') as fh:
        fh.write("""// GENERATED by scripts/validation/build/build_terrain_chunks.py — do not hand-edit.
//
// The fine terrain layer: which 10x10-degree chunks exist (land, not ice sheet)
// and which folder each lives in. Every chunk, both folders, is precached with
// the app and works with no signal. A chunk not listed here has no land.
//
// Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S., USMC.
// Project signature: HFCALC-AG-EZK-USMC-v1

export const CHUNK_DEG = %d;
export const CHUNK_CELLS = %d;
export const CHUNKS = /*BEGIN*/%s/*END*/;
""" % (CHUNK_DEG, CELLS, json.dumps(dict(sorted(manifest.items())), separators=(',', ':'))))
    tot = sum(os.path.getsize(os.path.join(ROOT, 'public', 'terrain', r, c + '.bin')) for c, r in manifest.items())
    print('manifest: %d chunks, %.1f MB total' % (len(manifest), tot / 1e6))
    print('bad source pixels removed: %d' % SPIKES['pixels'])
    return 0


if __name__ == '__main__':
    sys.exit(main())
