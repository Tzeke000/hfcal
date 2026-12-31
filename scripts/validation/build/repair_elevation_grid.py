#!/usr/bin/env python3
"""Bring the coarse global grid into line with the cleaned fine terrain (v1.69).

The coarse grid (public/elevation-grid.bin, zoom 7) carries the same kind of bad
source pixels as the fine layer did, and near the date line it has holes: the
Aleutians west of 179 W and New Zealand's East Cape read as sea level. The fine
chunks (build_terrain_chunks.py, zoom 8, despiked and spot-checked) are the
better authority, so where the two flatly disagree, the fine layer wins:

  * coarse MAX more than 300 m ABOVE anything the fine layer has in that cell
    -> the fine maximum (a bad pixel);
  * coarse MAX of zero where the fine layer has ground over 100 m -> the fine
    maximum and mean (a hole).

Everything else is left exactly as built, so no validated threshold moves.
Run after build_terrain_chunks.py. Safe to run twice.

Part of the original work of Cpl Angeles-Gonzalez, Ezekiel S., USMC.
Project signature: HFCALC-AG-EZK-USMC-v1
"""
import json
import os
import re
import struct
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_elevation_grid import decode_elev, encode_elev, rle_zero  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))


def unpack(b, o, size):
    ln = struct.unpack('<I', b[o:o + 4])[0]
    body = b[o + 4:o + 4 + ln]
    out = np.zeros(size, dtype=np.uint8)
    i = k = 0
    while i < len(body):
        if body[i] == 0:
            k += body[i + 1] | (body[i + 2] << 8)
            i += 3
        else:
            out[k] = body[i]
            k += 1
            i += 1
    return out, o + 4 + ln


def main():
    path = os.path.join(ROOT, 'public', 'elevation-grid.bin')
    b = open(path, 'rb').read()
    head = b[:20]
    nlat, nlon = struct.unpack('<HH', b[4:8])
    mean, o = unpack(b, 20, nlat * nlon)
    peak, o = unpack(b, o, nlat * nlon)
    assert o == len(b), 'unexpected trailing data'
    mean, peak = mean.reshape(nlat, nlon).copy(), peak.reshape(nlat, nlon).copy()
    step = 180.0 / nlat
    man = open(os.path.join(ROOT, 'src', 'data', 'terrainChunks.js')).read()
    chunks = json.loads(re.search(r'/\*BEGIN\*/(.*)/\*END\*/', man).group(1))
    fakes = holes = 0
    for cid, reg in chunks.items():
        c = open(os.path.join(ROOT, 'public', 'terrain', reg, cid + '.bin'), 'rb').read()
        lat0, lon0, ny, nx, _ = struct.unpack('<hhHHf', c[4:16])
        st = 10.0 / ny          # not the file's float32, which rounds across a row
        fm, q = unpack(c, 16, ny * nx)
        fx, q = unpack(c, q, ny * nx)
        fm, fx = decode_elev(fm.reshape(ny, nx)), decode_elev(fx.reshape(ny, nx))
        per = int(round(10 / step))
        for i in range(per):
            for j in range(per):
                r0, r1 = int(np.floor(i * step / st + 1e-6)), int(np.ceil((i + 1) * step / st - 1e-6))
                c0, c1 = int(np.floor(j * step / st + 1e-6)), int(np.ceil((j + 1) * step / st - 1e-6))
                hi = fx[r0:r1, c0:c1].max()
                gi, gj = int(round((lat0 + 90) / step)) + i, int(round((lon0 + 180) / step)) + j
                have = float(decode_elev(peak[gi, gj]))
                if have - hi > 300:
                    peak[gi, gj] = encode_elev(hi)
                    mean[gi, gj] = min(mean[gi, gj], peak[gi, gj])
                    fakes += 1
                elif have == 0 and hi > 100:
                    peak[gi, gj] = encode_elev(hi)
                    mean[gi, gj] = encode_elev(fm[r0:r1, c0:c1].mean())
                    holes += 1
    bm, bx = rle_zero(mean), rle_zero(peak)
    with open(path, 'wb') as fh:
        fh.write(head + struct.pack('<I', len(bm)) + bm + struct.pack('<I', len(bx)) + bx)
    print('coarse grid: %d false peaks lowered, %d holes filled, %d of %d cells changed'
          % (fakes, holes, fakes + holes, nlat * nlon))


if __name__ == '__main__':
    main()
