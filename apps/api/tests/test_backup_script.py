import os
import subprocess
from collections.abc import Callable
from pathlib import Path

import pytest

Runner = Callable[..., tuple[subprocess.CompletedProcess[str], list[str]]]
SCRIPT = Path(__file__).resolve().parents[3] / "infra" / "backup" / "backup.sh"

PG_DUMP = """#!/bin/sh
[ -n "${FAIL_DUMP:-}" ] && exit 3
while [ $# -gt 0 ]; do [ "$1" = "-f" ] && printf 'PGDMP' > "$2"; shift; done
"""
AWS = """#!/bin/sh
echo "$@" >> "$CALLS"
[ -n "${FAIL_UPLOAD:-}" ] && exit 4
exit 0
"""
WGET = """#!/bin/sh
echo "ping $*" >> "$CALLS"
"""


@pytest.fixture
def run(tmp_path: Path) -> Runner:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    for name, body in {"pg_dump": PG_DUMP, "aws": AWS, "wget": WGET}.items():
        stub = bin_dir / name
        stub.write_text(body)
        stub.chmod(0o755)
    calls = tmp_path / "calls"

    def _run(**extra: str) -> tuple[subprocess.CompletedProcess[str], list[str]]:
        env = {
            "PATH": f"{bin_dir}:{os.environ['PATH']}",
            "CALLS": str(calls),
            "PGDATABASE": "satushy",
            "BACKUP_S3_BUCKET": "backups",
            "BACKUP_S3_ENDPOINT_URL": "https://s3.example.kz",
            "TMPDIR": str(tmp_path),
            **extra,
        }
        result = subprocess.run(  # noqa: S603 — свой скрипт с заглушками
            ["/bin/sh", str(SCRIPT), "once"], env=env, capture_output=True, text=True, check=False
        )
        lines = calls.read_text().splitlines() if calls.exists() else []
        return result, lines

    return _run


def test_dump_is_uploaded_and_temp_file_removed(run: Runner, tmp_path: Path) -> None:
    result, calls = run(BACKUP_PING_URL="https://hc.example/abc")
    assert result.returncode == 0, result.stderr
    upload = calls[0].split()
    assert upload[:2] == ["s3", "cp"]
    assert upload[3].startswith("s3://backups/postgres/satushy-") and upload[3].endswith(".dump")
    assert "https://s3.example.kz" in upload
    assert calls[1].startswith("ping ") and "https://hc.example/abc" in calls[1]
    assert "backup ok" in result.stdout
    assert not [p for p in tmp_path.iterdir() if p.name.startswith("tmp")]


@pytest.mark.parametrize(("flag", "word"), [("FAIL_DUMP", "pg_dump"), ("FAIL_UPLOAD", "upload")])
def test_failures_exit_nonzero_without_ping(run: Runner, flag: str, word: str) -> None:
    result, calls = run(**{flag: "1"}, BACKUP_PING_URL="https://hc.example/abc")
    assert result.returncode != 0
    assert word in result.stderr
    assert not any(c.startswith("ping") for c in calls)


def test_required_settings(run: Runner) -> None:
    result, _ = run(BACKUP_S3_BUCKET="")
    assert result.returncode != 0
