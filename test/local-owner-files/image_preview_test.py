"""Focused decoder contract against generated local fixtures."""
from pathlib import Path
import sys
import unittest
from image_fixtures import chunk, png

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
        for data in (b'\x00' * (MAX_FILE + 1), png(MAX_SIDE + 1, 1, b''), png(1, 1, b'', bits=4, colour=3),
                     png(1, 1, b'', interlace=1), png(1, 1, b'', prefix=chunk(b'acTL', b'12345678')),
                     png(1, 1, b'', prefix=chunk(b'ABCD', b''))):
            with self.subTest(length=len(data)), self.assertRaisesRegex(ValueError, 'supports non-interlaced'):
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
