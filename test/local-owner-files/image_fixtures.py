"""Generated bitmaps only, with no external image files needed."""
import struct
import zlib

SIGNATURE = b'\x89PNG\r\n\x1a\n'


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))


def png(width, height, scanlines, *, colour=2, interlace=0, prefix=b'', bits=8, suffix=b''):
    stream = zlib.compress(scanlines)
    mid = len(stream) // 2
    return (SIGNATURE + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, bits, colour, 0, 0, interlace))
            + prefix + chunk(b'IDAT', stream[:mid]) + chunk(b'IDAT', stream[mid:]) + suffix + chunk(b'IEND', b''))


# Independent fixture representation from the standard 8-by-8 pass pattern.
_PASS = ("16462646", "77777777", "56565656", "77777777", "36463646", "77777777", "56565656", "77777777")


def adam7_rows(width, height, pixels, bits, *, up_filter=False):
    cells = [[[] for _ in range(height)] for _ in range(7)]
    for y in range(height):
        for x in range(width):
            cells[int(_PASS[y % 8][x % 8]) - 1][y].append(pixels[y * width + x])
    result = bytearray()
    for plane in cells:
        previous = None
        for row in filter(None, plane):
            if bits >= 8:
                raw = b''.join(row)
            else:
                packed = bytearray((len(row) * bits + 7) // 8)
                for index, sample in enumerate(row):
                    packed[(index * bits) // 8] |= sample << (8 - bits - (index * bits) % 8)
                raw = bytes(packed)
            if previous is None or not up_filter:
                result.extend(b'\x00' + raw)
            else:
                result.append(2)
                result.extend((a - b) & 255 for a, b in zip(raw, previous))
            previous = raw
    return bytes(result)


def sample_png(bits=8):
    width, height = 640, 416
    scanlines = bytearray()
    for y in range(height):
        scanlines.append(0)
        for x in range(width):
            cell = x // 30 + y // 30 & 1
            red, green, blue = 21 + cell * 3, 39 + int(x / 64), 49 + int(y / 46)
            if (x - 321) ** 2 + (y - 200) ** 2 < 146 ** 2:
                red, green, blue = 37 + y // 14, 154 + x // 13, 153 + x // 19
            if (x - 351) ** 2 + (y - 182) ** 2 < 110 ** 2:
                red, green, blue = 21 + cell * 3, 39 + x // 64, 49 + y // 46
            if (x - 360) ** 2 + (y - 175) ** 2 < 55 ** 2:
                red, green, blue = 248, 191 + x // 11, 120 + x // 12
            if 166 < x < 480 and y in (349, 350):
                red, green, blue = 114, 175, 172
            if bits == 16:
                scanlines.extend((red, 0x5A, green, 0x3C, blue, 0xA5))
            else:
                scanlines.extend((red, green, blue))
    return png(width, height, scanlines, bits=bits)


def indexed_sample(bits=8, interlace=0):
    width, height = 480, 320
    colors = bytes.fromhex('000000 466870 1b766e 58cab9 d4eee5 b34d34 f3ab5e f6d488')
    rows = bytearray()
    pixels = []
    for y in range(height):
        rows.append(0)
        indices = bytearray()
        for x in range(width):
            dist = (x - 240) ** 2 + (y - 162) ** 2
            if dist < 114 ** 2:
                value = 2 + min(2, y // 90)
            else:
                value = 0 if not (38 < x < width - 38 and 30 < y < height - 30) else 1
            if (x - 271) ** 2 + (y - 145) ** 2 < 74 ** 2:
                value = 0
            if (x - 292) ** 2 + (y - 120) ** 2 < 43 ** 2:
                value = 5 + min(2, y // 60)
            indices.append(value)
        if interlace:
            pixels.extend(indices if bits == 4 else (bytes([value]) for value in indices))
        elif bits == 8:
            rows.extend(indices)
        elif bits == 4:
            rows.extend((indices[i] << 4) | indices[i + 1] for i in range(0, width, 2))
        else:
            raise ValueError('The sample palette needs 4 or 8 bits.')
    if interlace:
        rows = adam7_rows(width, height, pixels, bits, up_filter=True)
    return png(width, height, rows, bits=bits, colour=3, interlace=interlace, prefix=chunk(b'PLTE', colors) + chunk(b'tRNS', bytes([0, 128])))
