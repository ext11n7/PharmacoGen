#!/usr/bin/env python3
import json
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from rag_core import check_citations
payload = json.loads(sys.stdin.read())
print(json.dumps(check_citations(payload["answer"], payload["found"]), ensure_ascii=False, indent=2))
