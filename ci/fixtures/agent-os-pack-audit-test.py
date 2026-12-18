"""Local synthetic checks for the private archive reviewer. No real credentials."""

import base64
import gzip
import hashlib
import importlib.util
import io
import tarfile
import unittest
from pathlib import Path

spec = importlib.util.spec_from_file_location("pack_audit", Path(__file__).resolve().parents[1] / "agent-os-pack-audit.py")
audit = importlib.util.module_from_spec(spec)
spec.loader.exec_module(audit)

FILE = "agent/fixture.js"
BODY = b"const harmless = true;\n"


def archive(members, extra=b""):
    stream = io.BytesIO()
    sizes = []
    with tarfile.open(fileobj=stream, mode="w", format=tarfile.USTAR_FORMAT) as writer:
        for name, data, kind in members:
            entry = tarfile.TarInfo("package/" + name)
            entry.mode = 0o644
            entry.type = kind
            entry.size = len(data)
            writer.addfile(entry, io.BytesIO(data))
            sizes.append({"path": name, "size": len(data), "mode": entry.mode})
    compressed = gzip.compress(stream.getvalue() + extra)
    pack = {"files": sizes, "size": len(compressed), "entryCount": len(sizes),
            "unpackedSize": sum(member["size"] for member in sizes),
            "integrity": "sha512-" + base64.b64encode(hashlib.sha512(compressed).digest()).decode()}
    return compressed, pack


def source(data=BODY):
    return [{"name": FILE, "mode": "100644", "blob": audit.blob_id(data)}]


class PackAuditTest(unittest.TestCase):
    def test_exact_archive_demands_manual_review(self):
        result = audit.inspect(*archive([(FILE, BODY, tarfile.REGTYPE)]), source())
        self.assertEqual(result["releaseReview"], "manual-review-required")
        self.assertEqual(result["bytesChecked"], len(BODY))
        self.assertEqual(result["credentialFormatFindings"], {})

    def test_repacked_and_rehashed_data_still_must_match_git(self):
        with self.assertRaisesRegex(audit.AuditError, "Git blob"):
            audit.inspect(*archive([(FILE, BODY.replace(b"true", b"null"), tarfile.REGTYPE)]), source())

    def test_tarball_and_metadata_are_independently_checked(self):
        binary, pack = archive([(FILE, BODY, tarfile.REGTYPE)])
        pack["integrity"] = "sha512-invalid"
        with self.assertRaisesRegex(audit.AuditError, "npm inventory's integrity"):
            audit.inspect(binary, pack, source())

    def test_unlisted_or_duplicate_entries_refused(self):
        for extra_name in ("ci/unlisted.js", FILE):
            binary, pack = archive([(FILE, BODY, tarfile.REGTYPE), (extra_name, BODY, tarfile.REGTYPE)])
            with self.assertRaises(audit.AuditError):
                audit.inspect(binary, pack, source())
            pack["files"].pop()  # Claimed inventory hides the member still present in the archive.
            pack["entryCount"] -= 1
            with self.assertRaisesRegex(audit.AuditError, "Unexpected or duplicate tar member"):
                audit.inspect(binary, pack, source())

    def test_non_regular_tar_member_refused(self):
        with self.assertRaisesRegex(audit.AuditError, "ordinary single-header regular file"):
            audit.inspect(*archive([(FILE, b"", tarfile.SYMTYPE)]), source(b""))

    def test_nonzero_trailing_content_refused(self):
        with self.assertRaisesRegex(audit.AuditError, "trailing data"):
            audit.inspect(*archive([(FILE, BODY, tarfile.REGTYPE)], b"x" * 512), source())

    def test_exactly_tracked_synthetic_token_blocks_review_without_display(self):
        fixture_only = b"ghp_" + b"Z" * 36
        result = audit.inspect(*archive([(FILE, fixture_only, tarfile.REGTYPE)]), source(fixture_only))
        self.assertEqual(result["releaseReview"], "blocked-by-credential-format")
        self.assertEqual(result["credentialFormatFindings"], {"github-classic-token": 1})
        self.assertNotIn(fixture_only.decode(), str(result))


if __name__ == "__main__":
    unittest.main(verbosity=2)
