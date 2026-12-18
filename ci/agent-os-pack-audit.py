"""Offline, read-only check of the private fixture's actual npm tarball."""

import argparse
import base64
import gzip
import hashlib
import io
import json
import re
import subprocess
import sys
import tarfile
from collections import Counter
from pathlib import Path

MIB = 1024 * 1024
REPO = Path(__file__).resolve().parent.parent
RULES = {
    "private-key-block": re.compile(rb"-----BEGIN (?:[A-Z0-9]+ ){0,4}PRIVATE KEY-----"),
    "aws-access-key-id": re.compile(rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b"),
    "github-classic-token": re.compile(rb"\bgh[pousr]_[A-Za-z0-9]{36}\b"),
    "github-fine-grained-token": re.compile(rb"\bgithub_pat_[A-Za-z0-9_]{82}\b"),
    "npm-token": re.compile(rb"\bnpm_[A-Za-z0-9]{36}\b"),
}


class AuditError(ValueError):
    pass


def require(check, reason):
    if not check:
        raise AuditError(reason)


def limited(file, limit):
    data = file.read(limit + 1)
    require(len(data) <= limit, "Archive or metadata exceeded the fixture size bound.")
    return data


def blob_id(data):
    return hashlib.sha1(f"blob {len(data)}\0".encode("ascii") + data, usedforsecurity=False).hexdigest()


def git_inventory(repo, sha):
    require(re.fullmatch(r"[a-f0-9]{40}", sha), "Pass the full Git checkout SHA.")
    command = ["node", str(repo / "ci/agent-os-pack-candidate.js"), "--inventory", str(repo), sha]
    output = subprocess.run(command, capture_output=True, check=True, timeout=30)
    return json.loads(output.stdout)


def inspect(compressed, pack, source):
    expected = {item["name"]: item for item in source}
    inventory = {item["path"]: item for item in pack["files"]}
    require(0 < len(expected) <= 4000 and set(expected) == set(inventory),
            "npm inventory does not contain exactly the selected Git entries.")
    require(len(expected) == len(source) == len(pack["files"]) == pack["entryCount"],
            "Duplicated or missing inventory records.")
    sha256 = hashlib.sha256(compressed).hexdigest()
    integrity = "sha512-" + base64.b64encode(hashlib.sha512(compressed).digest()).decode("ascii")
    require(pack["size"] == len(compressed) and pack["integrity"] == integrity,
            "Compressed archive does not match the npm inventory's integrity or size.")
    with gzip.GzipFile(fileobj=io.BytesIO(compressed)) as stream:
        raw = limited(stream, 40 * MIB)
    seen = set()
    bytes_checked = 0
    findings = Counter()
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:", encoding="utf-8", errors="strict") as archive:
        end = 0
        for entry in archive:
            name = entry.name.removeprefix("package/")
            require(entry.name.startswith("package/") and name in expected and name not in seen,
                    "Unexpected or duplicate tar member.")
            require(entry.type == tarfile.REGTYPE and not entry.pax_headers and entry.offset == end
                    and entry.offset_data == entry.offset + tarfile.BLOCKSIZE,
                    "Tar member is not an ordinary single-header regular file.")
            item = inventory[name]
            require(entry.size == item["size"] and 0 <= entry.size <= 4 * MIB,
                    "Tar member size disagrees with inventory or exceeds the per-file bound.")
            git_mode = 0o755 if expected[name]["mode"] == "100755" else 0o644
            require(entry.mode == item["mode"] == git_mode, "Tar mode disagrees with npm or Git inventory.")
            with archive.extractfile(entry) as member:
                data = member.read()
            require(len(data) == entry.size and blob_id(data) == expected[name]["blob"],
                    "Tar member content differs from the selected Git blob.")
            seen.add(name)
            bytes_checked += len(data)
            # Count affected files by rule only. Never log or copy a match.
            for rule, pattern in RULES.items():
                if pattern.search(data):
                    findings[rule] += 1
            end = entry.offset_data + (entry.size + tarfile.BLOCKSIZE - 1) // tarfile.BLOCKSIZE * tarfile.BLOCKSIZE
            require(not any(raw[entry.offset_data + entry.size:end]), "Unexpected data in tar member padding.")
        trailer = raw[end:]
        require(len(trailer) >= 2 * tarfile.BLOCKSIZE and len(raw) % tarfile.BLOCKSIZE == 0 and not any(trailer),
                "Tar archive lacks a clean terminator or contains trailing data.")
    require(seen == set(expected) and bytes_checked == pack["unpackedSize"],
            "Actual tarball does not contain all selected files and expected bytes.")
    return {"files": len(seen), "bytesChecked": bytes_checked, "archiveSha256": sha256,
            "credentialFormatFindings": dict(findings), "exactPayloadPass": True,
            "releaseReview": "blocked-by-credential-format" if findings else "manual-review-required"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("pack_inventory", type=Path)
    parser.add_argument("checkout_sha")
    args = parser.parse_args()
    try:
        with args.pack_inventory.open("rb") as file:
            pack = json.loads(limited(file, 2 * MIB))
        require(isinstance(pack, list) and len(pack) == 1, "Expected one npm pack inventory.")
        with args.archive.open("rb") as file:
            compressed = limited(file, 16 * MIB)
        result = inspect(compressed, pack[0], git_inventory(REPO, args.checkout_sha))
    except AuditError as error:
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, TypeError, KeyError, EOFError, subprocess.SubprocessError, tarfile.TarError):
        print("Could not read a valid archive, npm inventory, or selected Git tree.", file=sys.stderr)
        return 1
    result["schemaVersion"] = 1
    result["testedSha"] = args.checkout_sha
    result["limits"] = "Fixed credential patterns and exact source payload only, not a full secret or dependency audit."
    print(json.dumps(result, indent=2, sort_keys=True))
    return 1 if result["credentialFormatFindings"] else 0


if __name__ == "__main__":
    sys.exit(main())
