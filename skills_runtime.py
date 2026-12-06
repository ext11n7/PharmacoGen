"""Small deterministic skills registry required by the final assignment."""
from __future__ import annotations

import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SKILLS = ROOT / "skills"


def catalog() -> list[dict[str, str]]:
    result = []
    for path in sorted(SKILLS.glob("*/SKILL.md")):
        text = path.read_text(encoding="utf-8")
        name = re.search(r"^name:\s*(.+)$", text, re.MULTILINE)
        description = re.search(r"^description:\s*(.+)$", text, re.MULTILINE)
        result.append({"name": name.group(1).strip() if name else path.parent.name, "description": description.group(1).strip() if description else "", "path": str(path)})
    return result


def read_skill(name: str, level: int = 1) -> str:
    if name not in {item["name"] for item in catalog()}:
        raise ValueError("Неизвестный skill")
    path = SKILLS / name / "SKILL.md"
    text = path.read_text(encoding="utf-8")
    return text if level == 2 else text.split("## Steps", 1)[0].strip()


def run_script(skill: str, script: str) -> str:
    allowed = (SKILLS / skill / "scripts").resolve()
    target = (allowed / script).resolve()
    if allowed not in target.parents or not target.is_file():
        raise ValueError("Скрипт разрешён только из scripts выбранного skill")
    return str(target)
