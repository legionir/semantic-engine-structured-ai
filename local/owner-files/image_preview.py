"""A small bounded PNG-to-pixels reader for the local owner window.

No path, network, GTK file decoder, plug-ins, or external image program.
"""
from dataclasses import dataclass
import struct
import zlib

MAX_FILE = 5 * 1024 * 1024
MAX_SIDE = 1024
_SIGNATURE = b'\x89PNG\r\n\x1a\n'
_MAX_CHUNKS = 2048
_UNSUPPORTED = 'Preview supports non-interlaced 8-bit RGB or RGBA PNG images up to 1024 × 1024 pixels and 5 MiB.'
_INVALID = 'The selected file is not a readable PNG image.'


@dataclass(frozen=True)
class Image:
    width: int
    height: int
    channels: int
    pixels: bytes


def _chunks(data):
    pos = len(_SIGNATURE)
    view = memoryview(data)
    for _ in range(_MAX_CHUNKS):
        if len(data) - pos < 12:
            raise ValueError(_INVALID)
        size, kind = struct.unpack_from('>I4s', data, pos)
        end = pos + 8 + size
        if end + 4 > len(data) or not all(65 <= char <= 90 or 97 <= char <= 122 for char in kind) or kind[2] & 32:
            raise ValueError(_INVALID)
        if zlib.crc32(view[pos + 4:end]) != struct.unpack_from('>I', data, end)[0]:
            raise ValueError(_INVALID)
        payload = view[pos + 8:end]
        pos = end + 4
        if kind == b'IEND':
            if size or pos != len(data):
                raise ValueError(_INVALID)
            return
        yield kind, payload
    raise ValueError(_UNSUPPORTED)


def _paeth(a, b, c):
    da, db, dc = abs(b - c), abs(a - c), abs(a + b - 2 * c)
    if da <= db and da <= dc:
        return a
    return b if db <= dc else c


def _unfilter(raw, width, height, channels):
    stride = width * channels
    result = bytearray(height * stride)
    above = bytearray(stride)
    source = memoryview(raw)
    for y in range(height):
        at = y * (stride + 1)
        mode = raw[at]
        if mode > 4:
            raise ValueError(_INVALID)
        row = bytearray(source[at + 1:at + 1 + stride])
        for i in range(stride) if mode else ():
            left = row[i - channels] if i >= channels else 0
            up = above[i]
            corner = above[i - channels] if i >= channels else 0
            if mode == 1:
                prediction = left
            elif mode == 2:
                prediction = up
            elif mode == 3:
                prediction = (left + up) // 2
            else:
                prediction = _paeth(left, up, corner)
            row[i] = (row[i] + prediction) & 255
        result[y * stride:(y + 1) * stride] = row
        above = row
    return bytes(result)


def decode_png(data):
    if type(data) is not bytes or len(data) > MAX_FILE:
        raise ValueError(_UNSUPPORTED)
    if not data.startswith(_SIGNATURE):
        raise ValueError(_INVALID)
    chunks = _chunks(data)
    first, header = next(chunks, (None, b''))
    if first != b'IHDR' or len(header) != 13:
        raise ValueError(_INVALID)
    width, height, bits, colour, compression, filtering, interlace = struct.unpack('>IIBBBBB', header)
    if not (0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE) or (bits, compression, filtering, interlace) != (8, 0, 0, 0) or colour not in (2, 6):
        raise ValueError(_UNSUPPORTED)
    channels = 3 if colour == 2 else 4
    parts = []
    after_data = False
    palette = False
    for kind, payload in chunks:
        if kind == b'IDAT':
            if after_data:
                raise ValueError(_INVALID)
            parts.append(payload)
        elif kind == b'PLTE':
            if palette or parts or not 0 < len(payload) <= 768 or len(payload) % 3:
                raise ValueError(_INVALID)
            palette = True  # Suggested palette. It never changes truecolour pixels.
        else:
            if not kind[0] & 32 or kind in (b'acTL', b'fcTL', b'fdAT', b'tRNS'):
                raise ValueError(_UNSUPPORTED)
            after_data = bool(parts)
    if not parts:
        raise ValueError(_INVALID)
    expected = (width * channels + 1) * height
    inflater = zlib.decompressobj()
    try:
        raw = inflater.decompress(b''.join(parts), expected + 1)
    except zlib.error:
        raise ValueError(_INVALID) from None
    if len(raw) != expected or not inflater.eof or inflater.unused_data or inflater.unconsumed_tail:
        raise ValueError(_INVALID)
    return Image(width, height, channels, _unfilter(raw, width, height, channels))
