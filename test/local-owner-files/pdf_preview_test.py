"""Synthetic PDF and sandbox checks; requires the documented Linux tools."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from pdf_fixtures import sample_pdf

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
sys.path.insert(0, str(ROOT / 'local' / 'owner-files'))
import pdf_preview as pdf


class PDFPreviewTest(unittest.TestCase):
    def test_real_poppler_renders_bounded_static_pages(self):
        self.assertEqual(pdf.page_count(sample_pdf()), 2)
        first = pdf.render_pdf(sample_pdf())
        self.assertEqual((first.width, first.height), (1024, 703))
        self.assertEqual(len(first.rgb), first.width * first.height * 3)
        self.assertTrue(bytes((13, 51, 102)) in first.rgb)
        second = pdf.render_pdf(sample_pdf(), 2)
        self.assertEqual((second.width, second.height), (1024, 1024))
        self.assertTrue(bytes((76, 153, 51)) in second.rgb)
        with self.assertRaises(pdf.UnsupportedPDF):
            pdf.render_pdf(sample_pdf(), 3)

    def test_input_and_output_limits_fail_closed(self):
        with patch.object(pdf, '_runtime', side_effect=AssertionError('Invalid inputs must never start a parser')):
            for data, page in [(b'not a PDF', 1), (Path('/tmp/file.pdf'), 1), (b'%PDF-' + b'z' * pdf.MAX_PDF, 1), (b'%PDF-', 21), (b'%PDF-', True)]:
                with self.subTest(page=page), self.assertRaises(pdf.UnsupportedPDF):
                    pdf.render_pdf(data, page)
        for data in (b'P6\n1025 1\n255\n', b'P6\n1 1\n255\ninvalid-length', b'P6\n1 1\n256\n\x01\x02\x03'):
            with self.assertRaises(pdf.UnsupportedPDF):
                pdf._decode(data)
        with self.assertRaises(pdf.UnsupportedPDF):
            pdf.render_pdf(b'%PDF-1.7\nOnly synthetic incomplete PDF data.')

    def test_page_count_rejects_duplicate_or_arbitrary_metadata_and_fails_soft(self):
        self.assertIsNone(pdf._decode_count(b'Title: test\nPages: 9\nPages: 2\n'))
        self.assertIsNone(pdf._decode_count(b'Pages: unknown\n'))
        self.assertIsNone(pdf._decode_count(b'Pages: 2 and a title\n'))
        self.assertEqual(pdf._decode_count(b'Title: fixed text\nPages:           2\nPDF version: 1.4\n'), 2)
        with patch.object(pdf, '_INFO', '/usr/bin/nonexistent-agent-os-fixture-pdfinfo'):
            self.assertIsNone(pdf.page_count(sample_pdf()))
            self.assertEqual(pdf.render_pdf(sample_pdf()).width, 1024)

    def test_missing_sandbox_refuses_without_parser_fallback(self):
        with patch.object(pdf, '_BWRAP', '/usr/bin/nonexistent-agent-os-fixture-bwrap'):
            with self.assertRaisesRegex(pdf.PreviewUnavailable, 'not installed'):
                pdf.render_pdf(sample_pdf())

    def test_same_sandbox_keeps_fixture_host_data_processes_and_sockets_out(self):
        with tempfile.TemporaryDirectory(prefix='agent-os-pdf-boundary-') as folder:
            area = Path(folder)
            marker = area / 'synthetic-host-marker'
            marker.write_bytes(b'Synthetic data outside the sandbox.')
            probe = area / 'fixed-probe'
            subprocess.run(['/usr/bin/cc', '-O2', '-Wall', '-Wextra', '-Werror', str(Path(__file__).with_name('pdf_sandbox_probe.c')),
                            '-o', str(probe)], check=True, timeout=15)
            prlimit, sandbox, mounts = pdf._runtime(pdf._RENDER)
            replaced = [(str(probe) if inside == '/pdf-tool' else host, inside) for host, inside in mounts]
            with patch.object(pdf, '_runtime', return_value=(prlimit, sandbox, replaced)), patch.dict(os.environ, {'AGENT_OS_PDF_TEST_MARKER': 'fixture'}):
                raster = pdf.render_pdf(f'%PDF-fixture\n{marker}\n'.encode())
            self.assertEqual(raster, pdf.Raster(1, 1, b'\1\2\3'))
            self.assertEqual(marker.read_bytes(), b'Synthetic data outside the sandbox.')


if __name__ == '__main__':
    unittest.main(verbosity=2)
