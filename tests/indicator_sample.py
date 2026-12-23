"""Deterministic mock camera frames. The operator supplies the conclusion."""
from functools import lru_cache
from math import isqrt
import struct
import zlib

FONT = dict(zip('P04-SENORMI12', (
    '111101111100100', '111101101101111', '101101111001001', '000000111000000',
    '111100111001111', '111100110100111', '100111111111001', '111101101101111',
    '110101110101101', '101111111101101', '111010010010111', '010110010010111',
    '111001111100111')))


@lru_cache
def indicator(stage, scenario=0):
    width, height = 480, 300
    pixels = [bytearray(b'\x24\x30\x40' * width) for _ in range(height)]

    def box(x, y, w, h, color):
        for row in pixels[y:y+h]:
            row[x*3:(x+w)*3] = bytes(color) * w

    def text(x, y, label, size):
        for char in label:
            for i, bit in enumerate(FONT[char]):
                if bit == '1':
                    box(x+i%3*size, y+i//3*size, size, size, (239, 246, 252))
            x += 4*size

    box(20, 20, 440, 260, (168, 180, 190))
    box(34, 34, 412, 232, (59, 74, 88))
    text(52, 53, 'SIM-' + str(stage), 4)
    if scenario:
        text(150, 53, str(scenario), 4)
    if stage:
        text(230, 53, 'P04-SENSOR', 5)
    for i, color in enumerate(((255, 58, 38), (255, 176, 30), (39, 231, 136))):
        active = i == (2 if stage == 2 else 0)
        for y in range(-52, 53):
            radius = isqrt(52**2-y**2)
            for x in range(-radius, radius+1):
                r = isqrt(x*x+y*y)
                rgb = (18, 25, 34) if r > 42 else tuple(
                    min(255, round(c*(1.3-r/100))) if active else c//4 for c in color)
                box(105+i*135+x, 172+y, 1, 1, rgb)

    def chunk(key, data):
        return struct.pack('!I', len(data)) + key + data + struct.pack('!I', zlib.crc32(key+data))

    raw = b''.join(b'\0'+row for row in pixels)
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!IIBBBBB', width, height, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b''))
