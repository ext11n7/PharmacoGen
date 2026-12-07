#!/usr/bin/env python3
import json
import re
import sys

rows = []
for number, line in enumerate(sys.stdin.read().splitlines(), start=1):
    if not line.strip():
        continue
    try:
        row = json.loads(line)
    except json.JSONDecodeError:
        print(json.dumps({"ok": False, "line": number, "reason": "invalid_json"}))
        raise SystemExit(0)
    required = {"step", "tool", "arguments", "result", "stop_reason"}
    if not required.issubset(row):
        print(json.dumps({"ok": False, "line": number, "reason": "missing_fields"}))
        raise SystemExit(0)
    rows.append(row)

serialized = json.dumps(rows, ensure_ascii=False)
has_contact = bool(re.search(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?<!\w)\+?\d[\d ()-]{8,}\d(?!\w)", serialized, re.I))
valid_steps = all(isinstance(row["step"], int) and row["step"] > 0 and isinstance(row["tool"], str) for row in rows)
print(json.dumps({"ok": valid_steps and not has_contact, "records": len(rows), "valid_steps": valid_steps, "personal_contacts_found": has_contact}, ensure_ascii=False))
