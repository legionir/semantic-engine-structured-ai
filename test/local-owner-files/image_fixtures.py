"""Generated bitmaps only, with no external image files needed."""
import struct
import zlib

SIGNATURE = b'\x89PNG\r\n\x1a\n'


def chunk(kind, data):
    return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))


def png(width, height, scanlines, *, colour=2, interlace=0, prefix=b''):
    stream = zlib.compress(scanlines)
    mid = len(stream) // 2
    return (SIGNATURE + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, colour, 0, 0, interlace))
            + prefix + chunk(b'IDAT', stream[:mid]) + chunk(b'IDAT', stream[mid:]) + chunk(b'IEND', b''))


def sample_png():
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
            scanlines.extend((red, green, blue))
    return png(width, height, scanlines)
