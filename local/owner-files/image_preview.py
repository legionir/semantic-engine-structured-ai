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
_UNSUPPORTED = ('Preview supports 1-, 2-, 4- and 8-bit grayscale or indexed PNGs, plus 8- and 16-bit grayscale or RGB with optional alpha. '
                'The limit is 1024 × 1024 pixels and 5 MiB.')
# PNG interlace method 1 (Adam7): (x origin, y origin, x step, y step).
_ADAM7 = ((0, 0, 8, 8), (4, 0, 8, 8), (0, 4, 4, 8), (2, 0, 4, 4),
          (0, 2, 2, 4), (1, 0, 2, 2), (0, 1, 1, 2))
_INPUT_CHANNELS = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}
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


def _unfilter(raw, stride, height, step):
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
            left = row[i - step] if i >= step else 0
            up = above[i]
            corner = above[i - step] if i >= step else 0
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


def _packed_samples(data, width, stride, bits, expand_grey):
    maximum = (1 << bits) - 1
    shifts = range(8 - bits, -1, -bits)
    scale = 255 // maximum if expand_grey else 1
    table = tuple(bytes(((value >> shift) & maximum) * scale for shift in shifts) for value in range(256))
    # High-order pixels come first. Drop padding at the end of each row,
    # not at the end of the image, before any palette or alpha check.
    return b''.join(b''.join(table[value] for value in data[start:start + stride])[:width]
                    for start in range(0, len(data), stride))


def _opacity_table(transparent_value):
    table = bytearray(b'\xff' * 256)
    table[transparent_value] = 0
    return bytes(table)


def _pixel_planes(raw, colour, palette, transparency):
    if colour == 6 or (colour == 2 and transparency is None):
        return _INPUT_CHANNELS[colour], raw
    if colour == 3:
        if max(raw) >= len(palette) // 3:
            raise ValueError(_INVALID)
        planes = [raw.translate(palette[i::3].ljust(256, b'\x00')) for i in range(3)]
        if transparency is not None:
            planes.append(raw.translate(transparency.ljust(256, b'\xff')))
    elif colour in (0, 4):
        grey = raw[::2] if colour == 4 else raw
        planes = [grey, grey, grey]
        if colour == 4:
            planes.append(raw[1::2])
        elif transparency is not None:
            planes.append(grey.translate(_opacity_table(transparency[0])))
    else:
        planes = [raw[i::3] for i in range(3)]
        # An RGB transparency key applies to the complete sample, not any one channel.
        r, g, b = transparency
        alpha = bytes(0 if x == r and y == g and z == b else 255 for x, y, z in zip(*planes))
        planes.append(alpha)
    channels = len(planes)
    pixels = bytearray(len(planes[0]) * channels)
    for i, plane in enumerate(planes):
        pixels[i::channels] = plane
    return channels, bytes(pixels)


def _display_16bit(raw, colour, transparency):
    # GTK displays 8-bit channels. Use the high byte of each big-endian
    # sample, but compare transparency on the full samples before reduction.
    display = raw[::2]
    if transparency is None:
        return _pixel_planes(display, colour, None, None)
    step = _INPUT_CHANNELS[colour] * 2
    key = struct.pack('>' + 'H' * len(transparency), *transparency)
    _, rgb = _pixel_planes(display, colour, None, None)
    alpha = bytes(0 if raw[at:at + step] == key else 255 for at in range(0, len(raw), step))
    rgba = bytearray(4 * len(alpha))
    for channel in range(3):
        rgba[channel::4] = rgb[channel::3]
    rgba[3::4] = alpha
    return 4, bytes(rgba)


def _transparency(payload, colour, palette, bits):
    if colour == 3 and palette is not None and 0 < len(payload) <= len(palette) // 3:
        return bytes(payload)
    count = {0: 1, 2: 3}.get(colour, 0)
    if count and len(payload) == 2 * count:
        values = struct.unpack('>' + 'H' * count, payload)
        if all(value < (1 << bits) for value in values):
            return values
    raise ValueError(_INVALID)


def _passes(width, height, pixel_bits, interlace):
    positions = _ADAM7 if interlace else ((0, 0, 1, 1),)
    for x, y, dx, dy in positions:
        across = len(range(x, width, dx))
        down = len(range(y, height, dy))
        if across and down:
            yield x, y, dx, dy, across, down, (across * pixel_bits + 7) // 8


def _preview_pixels(raw, width, height, passes, bits, colour, palette, transparency):
    pixel_step = (_INPUT_CHANNELS[colour] * bits + 7) // 8
    offset, output = 0, None
    for x, y, dx, dy, across, down, stride in passes:
        end = offset + (stride + 1) * down
        samples = _unfilter(memoryview(raw)[offset:end], stride, down, pixel_step)
        offset = end
        if bits == 16:
            channels, pixels = _display_16bit(samples, colour, transparency)
        else:
            key = transparency
            if bits < 8:
                samples = _packed_samples(samples, across, stride, bits, colour == 0)
                if colour == 0 and key is not None:
                    key = (key[0] * 255 // ((1 << bits) - 1),)
            channels, pixels = _pixel_planes(samples, colour, palette, key)
        if len(passes) == 1:
            return Image(width, height, channels, pixels)
        if output is None:
            output = bytearray(width * height * channels)
        for row in range(down):
            dest = ((y + row * dy) * width + x) * channels
            end_dest = dest + (across - 1) * dx * channels + channels
            start = row * across * channels
            if dx == 1:
                output[dest:end_dest] = pixels[start:start + across * channels]
            else:
                for channel in range(channels):
                    output[dest + channel:end_dest:dx * channels] = pixels[start + channel:start + across * channels:channels]
    return Image(width, height, channels, bytes(output))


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
    permitted_bits = {0: (1, 2, 4, 8, 16), 3: (1, 2, 4, 8)}.get(colour, (8, 16))
    if (not (0 < width <= MAX_SIDE and 0 < height <= MAX_SIDE) or bits not in permitted_bits
            or (compression, filtering) != (0, 0) or interlace not in (0, 1) or colour not in _INPUT_CHANNELS):
        raise ValueError(_UNSUPPORTED)
    pixel_bits = _INPUT_CHANNELS[colour] * bits
    passes = list(_passes(width, height, pixel_bits, interlace))
    parts = []
    after_data = False
    palette, transparency = None, None
    for kind, payload in chunks:
        if kind == b'IDAT':
            if after_data or (colour == 3 and palette is None):
                raise ValueError(_INVALID)
            parts.append(payload)
        elif kind == b'PLTE':
            if palette is not None or transparency is not None or parts or colour in (0, 4) or not 0 < len(payload) <= 768 or len(payload) % 3:
                raise ValueError(_INVALID)
            if colour == 3 and len(payload) // 3 > (1 << bits):
                raise ValueError(_INVALID)
            palette = bytes(payload)  # A suggested palette never changes truecolour pixels.
        elif kind == b'tRNS':
            if transparency is not None or parts:
                raise ValueError(_INVALID)
            transparency = _transparency(payload, colour, palette, bits)
        else:
            if not kind[0] & 32 or kind in (b'acTL', b'fcTL', b'fdAT'):
                raise ValueError(_UNSUPPORTED)
            after_data = bool(parts)
    if not parts:
        raise ValueError(_INVALID)
    expected = sum((stride + 1) * down for _, _, _, _, _, down, stride in passes)
    inflater = zlib.decompressobj()
    try:
        raw = inflater.decompress(b''.join(parts), expected + 1)
    except zlib.error:
        raise ValueError(_INVALID) from None
    if len(raw) != expected or not inflater.eof or inflater.unused_data or inflater.unconsumed_tail:
        raise ValueError(_INVALID)
    return _preview_pixels(raw, width, height, passes, bits, colour, palette, transparency)
