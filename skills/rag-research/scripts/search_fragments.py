#!/usr/bin/env python3
import json
import sys
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[3]))
from rag_core import search
print(json.dumps(search(" ".join(sys.argv[1:]) or "warfarin CYP2C9"), ensure_ascii=False, indent=2))
