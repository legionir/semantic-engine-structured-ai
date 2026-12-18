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

    def test_size_and_format_limits(self):
        for data in (b'\x00' * (MAX_FILE + 1), png(MAX_SIDE + 1, 1, b''), png(1, 1, b'', colour=3),
                     png(1, 1, b'', interlace=1), png(1, 1, b'', prefix=chunk(b'acTL', b'12345678')),
                     png(1, 1, b'', prefix=chunk(b'tRNS', b'123456')), png(1, 1, b'', prefix=chunk(b'ABCD', b''))):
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
