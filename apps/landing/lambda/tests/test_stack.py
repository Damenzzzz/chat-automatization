from pathlib import Path

STACK = Path(__file__).resolve().parents[4] / "infra" / "landing" / "stack.yaml"


def _section(text: str, name: str) -> str:
    start = text.index(f"\n  {name}:\n")
    end = text.find("\n\n  ", start + 1)
    return text[start:end]


def test_leads_expire_and_retention_is_bounded() -> None:
    text = STACK.read_text(encoding="utf-8")
    bucket = _section(text, "LeadsBucket")
    assert "ExpirationInDays: !Ref LeadsRetentionDays" in bucket
    assert "Prefix: leads/" in bucket
    retention = _section(text, "LeadsRetentionDays")
    assert "Default: 30" in retention and "MaxValue: 90" in retention
