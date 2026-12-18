"""Focused decoder contract against generated local fixtures."""
from pathlib import Path
import sys
import unittest
from image_fixtures import adam7_rows, chunk, png

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'local' / 'owner-files'))
from image_preview import MAX_FILE, MAX_SIDE, decode_png


class Images(unittest.TestCase):
    def test_standard_filters_split_chunks_and_exact_pixels(self):
        first = bytes((210, 3, 250, 220, 13, 4))
        expected = bytes((212, 8, 1, 235, 23, 7))
        cases = (bytes((0, 212, 8, 1, 235, 23, 7)), bytes((1, 212, 8, 1, 23, 15, 6)),
                 bytes((2, 2, 5, 7, 15, 10, 3)), bytes((3, 107, 7, 132, 19, 13, 5)),
                 bytes((4, 2, 5, 7, 15, 10, 6)))
        for mode, row in enumerate(cases):
            with self.subTest(mode=mode):
                out = decode_png(png(2, 2, b'\x00' + first + row, prefix=chunk(b'tEXt', b'Title\0Fixture')))
                self.assertEqual((out.width, out.height, out.channels, out.pixels), (2, 2, 3, first + expected))

    def test_alpha_and_largest_dimensions(self):
        target = bytes([44, 102, 174, 137])
        png_data = png(MAX_SIDE, MAX_SIDE, (b'\x00' + target * MAX_SIDE) * MAX_SIDE, colour=6)
        img = decode_png(png_data)
        self.assertEqual((img.width, img.height, img.channels), (MAX_SIDE, MAX_SIDE, 4))
        self.assertEqual(img.pixels, target * (MAX_SIDE * MAX_SIDE))

    def test_grayscale_and_explicit_alpha_expand_to_gtk_channels(self):
        cases = ((png(2, 1, bytes([1, 33, 166]), colour=0), 3, (33, 33, 33, 199, 199, 199)),
                 (png(2, 1, bytes([0, 5, 10]), colour=0, prefix=chunk(b'tRNS', bytes([0, 5]))),
                  4, (5, 5, 5, 0, 10, 10, 10, 255)),
                 (png(2, 1, bytes([1, 40, 90, 200, 165]), colour=4), 4, (40, 40, 40, 90, 240, 240, 240, 255)))
        for data, channels, pixels in cases:
            out = decode_png(data)
            self.assertEqual((out.width, out.height, out.channels, out.pixels), (2, 1, channels, bytes(pixels)))

    def test_palette_and_keyed_rgb_use_exact_transparency(self):
        palette = chunk(b'PLTE', bytes((20, 40, 60, 80, 100, 120, 140, 160, 180)))
        scanline = bytes((1, 0, 1, 1))
        plain = decode_png(png(3, 1, scanline, colour=3, prefix=palette))
        self.assertEqual((plain.channels, plain.pixels), (3, bytes((20, 40, 60, 80, 100, 120, 140, 160, 180))))
        rgba = decode_png(png(3, 1, scanline, colour=3, prefix=palette + chunk(b'tRNS', bytes((0, 128)))))
        self.assertEqual((rgba.channels, rgba.pixels), (4, bytes((20, 40, 60, 0, 80, 100, 120, 128, 140, 160, 180, 255))))
        for part in (b'', palette):
            rgb = decode_png(png(3, 1, bytes((0, 20, 30, 40, 20, 0, 40, 0, 30, 40)),
                                 prefix=part + chunk(b'tRNS', bytes((0, 20, 0, 30, 0, 40)))))
            self.assertEqual((rgb.channels, rgb.pixels), (4, bytes((20, 30, 40, 0, 20, 0, 40, 255, 0, 30, 40, 255))))

    def test_packed_grayscale_scales_samples_and_drops_padding_per_row(self):
        one = png(3, 2, bytes([0, 0b01011111, 2, 0b10100000]), colour=0, bits=1)
        out = decode_png(one)
        self.assertEqual(out.pixels, bytes(value for grey in [0, 255, 0, 255, 255, 255] for value in [grey] * 3))
        two = png(5, 1, bytes([1, 0b00011011, 0b01100100]), colour=0, bits=2, prefix=chunk(b'tRNS', b'\x00\x02'))
        pixels = decode_png(two).pixels
        self.assertEqual(pixels, bytes((0, 0, 0, 255, 85, 85, 85, 255, 170, 170, 170, 0, 255, 255, 255, 255, 85, 85, 85, 255)))
        grey = decode_png(png(3, 1, bytes([0, 0x18, 0xFF]), colour=0, bits=4))
        self.assertEqual(grey.pixels, bytes((17, 17, 17, 136, 136, 136, 255, 255, 255)))

    def test_packed_indexed_filters_palette_alpha_and_bounds(self):
        colors = bytes((21, 31, 41, 51, 61, 71, 81, 91, 101, 111, 121, 131))
        palette = chunk(b'PLTE', colors)
        alpha = chunk(b'tRNS', bytes([0, 128]))
        for bits, scanline, indices in [(1, bytes([0, 0b01011111]), (0, 1, 0)),
                                       (2, bytes([0, 0b01100011]), (1, 2, 0)),
                                       (4, bytes([1, 0x12, 0xFD]), (1, 2, 0))]:
            with self.subTest(depth=bits):
                size = min(1 << bits, 4)
                out = decode_png(png(3, 1, scanline, colour=3, bits=bits, prefix=chunk(b'PLTE', colors[:3 * size]) + alpha))
                expected = b''.join(colors[index * 3:index * 3 + 3] + bytes([0 if index == 0 else 128 if index == 1 else 255]) for index in indices)
                self.assertEqual((out.channels, out.pixels), (4, expected))
        for invalid in [png(1, 1, b'\x00\x00', colour=3, bits=1, prefix=palette),
                        png(1, 1, b'\x00\xc0', colour=3, bits=2, prefix=chunk(b'PLTE', colors[:3])),
                        png(1, 1, b'\x00\x00', colour=0, bits=2, prefix=chunk(b'tRNS', b'\x00\x04')),
                        png(9, 1, b'\x00\xff', colour=0, bits=1)]:
            with self.assertRaisesRegex(ValueError, 'not a readable PNG'):
                decode_png(invalid)

    def test_16bit_grayscale_color_and_alpha_keep_the_high_bytes(self):
        cases = [(0, bytes.fromhex('123abc80'), bytes((0x12, 0x12, 0x12, 0xbc, 0xbc, 0xbc)), 3),
                 (2, bytes.fromhex('ff2244a50e7a 0012c13180cd'), bytes.fromhex('ff440e 00c180'), 3),
                 (4, bytes.fromhex('23cd45ef 7e78cbab'), bytes.fromhex('23232345 7e7e7ecb'), 4),
                 (6, bytes.fromhex('ab105009a006257f 01ff1a0001bcff1a'), bytes.fromhex('ab50a025 011a01ff'), 4)]
        for colour, samples, pixels, channels in cases:
            with self.subTest(colour=colour):
                result = decode_png(png(2, 1, b'\x00' + samples, bits=16, colour=colour))
                self.assertEqual((result.channels, result.pixels), (channels, pixels))

    def test_16bit_transparency_compares_full_values_and_unfilters_exact_bytes(self):
        # The samples share a display byte but only the exact key is transparent.
        grey = decode_png(png(2, 1, bytes.fromhex('01 4321 0001'), bits=16, colour=0, prefix=chunk(b'tRNS', b'\x43\x21')))
        self.assertEqual(grey.pixels, bytes.fromhex('43434300 434343ff'))
        key = bytes.fromhex('1234 5678 9abc')
        pair = key + bytes.fromhex('1234 5678 9abd')
        rgb = decode_png(png(2, 1, b'\x00' + pair, bits=16, colour=2, prefix=chunk(b'tRNS', key)))
        self.assertEqual(rgb.pixels, bytes.fromhex('12569a00 12569aff'))
        pixels = bytes.fromhex('abcd 0123 4567 89ab')
        large = decode_png(png(MAX_SIDE, MAX_SIDE, (b'\x00' + pixels * MAX_SIDE) * MAX_SIDE, bits=16, colour=6))
        self.assertEqual((large.width, large.height, large.channels), (MAX_SIDE, MAX_SIDE, 4))
        self.assertEqual(large.pixels, bytes.fromhex('ab014589') * (MAX_SIDE * MAX_SIDE))
        with self.assertRaisesRegex(ValueError, 'Preview supports'):
            decode_png(png(1, 1, b'\x00\x00\x00', bits=16, colour=3))

    def test_adam7_odd_dimensions_small_empty_passes_and_independent_filters(self):
        for width, height in [(1, 1), (3, 1), (1, 7), (5, 7), (13, 9), (33, 25)]:
            with self.subTest(width=width, height=height):
                rgb = [bytes((x % 256, y % 256, (x * 7 + y * 9) % 256)) for y in range(height) for x in range(width)]
                stream = adam7_rows(width, height, rgb, 8, up_filter=True)
                actual = decode_png(png(width, height, stream, interlace=1))
                self.assertEqual(actual.pixels, b''.join(rgb))
                for malformed in (stream[:-1], stream + b'\x00'):
                    with self.assertRaisesRegex(ValueError, 'not a readable PNG'):
                        decode_png(png(width, height, malformed, interlace=1))

    def test_adam7_packed_and_full_precision_transparency(self):
        width, height = 13, 5
        contrast = [(x + y * 2) % 4 for y in range(height) for x in range(width)]
        packed = png(width, height, adam7_rows(width, height, contrast, 2, up_filter=True), colour=0, bits=2, interlace=1,
                     prefix=chunk(b'tRNS', b'\x00\x01'))
        self.assertEqual(decode_png(packed).pixels, b''.join(bytes([sample * 85] * 3 + [0 if sample == 1 else 255]) for sample in contrast))
        key = bytes.fromhex('1234 5678 9abc')
        other = bytes.fromhex('1234 5678 9abd')
        rgb = [key if value == 2 else other for value in contrast]
        interlaced = png(width, height, adam7_rows(width, height, rgb, 16, up_filter=True), bits=16, interlace=1, prefix=chunk(b'tRNS', key))
        self.assertEqual(decode_png(interlaced).pixels, b''.join(bytes.fromhex('12569a00' if value == 2 else '12569aff') for value in contrast))

    def test_full_size_indexed_output_is_bounded_and_opaque_padding_is_exact(self):
        colors = chunk(b'PLTE', b'\x00\x00\x00\xaa\xbb\xcc') + chunk(b'tRNS', b'\x00')
        scanline = b'\x00' + b'\x01' * MAX_SIDE
        image = decode_png(png(MAX_SIDE, MAX_SIDE, scanline * MAX_SIDE, colour=3, prefix=colors))
        self.assertEqual((image.width, image.height, image.channels), (MAX_SIDE, MAX_SIDE, 4))
        self.assertEqual(image.pixels, b'\xaa\xbb\xcc\xff' * (MAX_SIDE * MAX_SIDE))

    def test_inconsistent_palette_and_transparency_are_rejected(self):
        entry = chunk(b'PLTE', bytes((1, 2, 3)))
        transparent = chunk(b'tRNS', bytes((0,)))
        for data in (png(1, 1, b'\x00\x00', colour=3), png(1, 1, b'\x00\x01', colour=3, prefix=entry),
                     png(1, 1, b'\x00\x00', colour=3, prefix=entry * 2), png(1, 1, b'\x00\x00', colour=3, prefix=transparent + entry),
                     png(1, 1, b'\x00\x00', colour=3, prefix=entry + transparent * 2),
                     png(1, 1, b'\x00\x00', colour=3, prefix=entry, suffix=transparent),
                     png(1, 1, b'\x00\x00', colour=3, prefix=entry + chunk(b'tRNS', b'\xff\xff')),
                     png(1, 1, b'\x00\x00', colour=0, prefix=entry),
                     png(1, 1, b'\x00\x00', colour=0, prefix=chunk(b'tRNS', b'\x01\x00')),
                     png(1, 1, b'\x00\x01\x02', colour=4, prefix=chunk(b'tRNS', b'\x00\x01')),
                     png(1, 1, b'\x00\x01\x02\x03\x04', colour=6, prefix=chunk(b'tRNS', b'\x00\x01'))):
            with self.subTest(length=len(data)), self.assertRaisesRegex(ValueError, 'not a readable PNG'):
                decode_png(data)

    def test_size_and_format_limits(self):
        for data in (b'\x00' * (MAX_FILE + 1), png(MAX_SIDE + 1, 1, b''), png(1, 1, b'', bits=4, colour=6),
                     png(1, 1, b'', interlace=2), png(1, 1, b'', prefix=chunk(b'acTL', b'12345678')),
                     png(1, 1, b'', prefix=chunk(b'ABCD', b''))):
            with self.subTest(length=len(data)), self.assertRaisesRegex(ValueError, 'Preview supports'):
                decode_png(data)

    def test_damaged_and_inconsistent_file_rejected(self):
        valid = png(1, 1, b'\x00\x10\x20\x30')
        wrong_crc = valid[:-1] + bytes([valid[-1] ^ 1])
        for data in (b'not PNG', valid[:-2], wrong_crc, valid + b'other', png(1, 1, b'\x07\x10\x20\x30'),
                     png(1, 1, b'\x00\x10\x20'), png(1, 1, b'\x00\x10\x20\x30\x40')):
            with self.subTest(length=len(data)), self.assertRaisesRegex(ValueError, 'not a readable PNG'):
                decode_png(data)


if __name__ == '__main__':
    unittest.main()
