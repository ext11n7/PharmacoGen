"""Skill registry and bounded script runner for the reference-chat harness."""
from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
SKILLS = ROOT / "skills"


def catalog() -> list[dict[str, Any]]:
    result = []
    for path in sorted(SKILLS.glob("*/SKILL.md")):
        text = path.read_text(encoding="utf-8")
        name = re.search(r"^name:\s*(.+)$", text, re.MULTILINE)
        description = re.search(r"^description:\s*(.+)$", text, re.MULTILINE)
        result.append({
            "name": name.group(1).strip() if name else path.parent.name,
            "description": description.group(1).strip() if description else "",
            "scripts": sorted(script.name for suffix in ("*.py", "*.cjs") for script in (path.parent / "scripts").glob(suffix)),
        })
    return result


def scan() -> dict[str, Any]:
    skills = catalog()
    return {"count": len(skills), "skills": [{"name": item["name"], "has_description": bool(item["description"]), "scripts": item["scripts"]} for item in skills]}


def read_skill(name: str, level: int = 1) -> str:
    if isinstance(level, bool) or level not in {1, 2}:
        raise ValueError("Уровень чтения должен быть 1 или 2")
    if name not in {item["name"] for item in catalog()}:
        raise ValueError("Неизвестный skill")
    text = (SKILLS / name / "SKILL.md").read_text(encoding="utf-8")
    content = re.sub(r"\A---\s*\n[\s\S]*?\n---\s*\n?", "", text).strip()
    if level == 2:
        return content
    return next(item["description"] for item in catalog() if item["name"] == name)


def run_script(skill: str, script: str, *, args: list[str] | None = None, input_text: str = "") -> str:
    if skill not in {item["name"] for item in catalog()}:
        raise ValueError("Неизвестный skill")
    available = next(item["scripts"] for item in catalog() if item["name"] == skill)
    if script not in available:
        raise ValueError("Скрипт отсутствует в scripts выбранного skill")
    allowed = (SKILLS / skill / "scripts").resolve()
    target = (allowed / script).resolve()
    if allowed not in target.parents or not target.is_file() or target.suffix not in {".py", ".cjs"}:
        raise ValueError("Скрипт разрешён только из scripts выбранного skill")
    if len(input_text) > 20000 or any(len(value) > 2000 for value in (args or [])):
        raise ValueError("Входные данные скрипта превышают допустимый размер")
    if args is not None and any(not isinstance(value, str) for value in args):
        raise ValueError("Аргументы скрипта должны быть строками")
    try:
        executable = sys.executable if target.suffix == ".py" else "node"
        completed = subprocess.run(
            [executable, str(target), *(args or [])], cwd=ROOT, input=input_text,
            capture_output=True, text=True, timeout=15, check=False,
        )
    except subprocess.TimeoutExpired as exc:
        raise ValueError("Скрипт превысил лимит времени 15 секунд") from exc
    if completed.returncode:
        raise ValueError((completed.stderr or "Скрипт завершился с ошибкой")[-2000:])
    return completed.stdout[:20000]


def invoke(tool: str, arguments: dict[str, Any], confirmed: bool = False) -> dict[str, Any]:
    registry = json.loads((ROOT / "harness_registry.json").read_text(encoding="utf-8"))
    definition = next((item for item in registry["tools"] if item["name"] == tool), None)
    if definition is None:
        raise ValueError("Неизвестный инструмент отклонён реестром harness")
    schema = definition["inputSchema"]
    if not isinstance(arguments, dict) or any(key not in schema["properties"] for key in arguments):
        raise ValueError("Параметры не соответствуют строгой схеме инструмента")
    missing = [key for key in schema.get("required", []) if key not in arguments]
    if missing:
        raise ValueError("Не заполнены обязательные параметры: " + ", ".join(missing))
    for key, value in arguments.items():
        field = schema["properties"][key]
        expected = field.get("type")
        valid_type = {"string": lambda item: isinstance(item, str), "integer": lambda item: isinstance(item, int) and not isinstance(item, bool), "boolean": lambda item: isinstance(item, bool), "array": lambda item: isinstance(item, list)}.get(expected, lambda item: True)
        if not valid_type(value) or ("enum" in field and value not in field["enum"]):
            raise ValueError(f"Поле {key} не соответствует схеме инструмента")
        if expected == "string" and len(value) > field.get("maxLength", 20000):
            raise ValueError(f"Поле {key} превышает допустимую длину")
        if expected == "array" and (len(value) > field.get("maxItems", 20) or any(not isinstance(item, str) or len(item) > 2000 for item in value)):
            raise ValueError(f"Поле {key} не соответствует ограничениям списка")
    policies = json.loads((ROOT / "policies.json").read_text(encoding="utf-8"))
    permission = policies.get(f"harness.{tool}", "deny")
    if permission not in {"allow", "ask", "deny"}:
        permission = "deny"
    if permission == "deny":
        return _stopped(tool, arguments, "Инструмент запрещён политикой доступа.")
    if permission == "ask" and not confirmed:
        return _stopped(tool, arguments, "Нужно подтверждение человека перед запуском инструмента.", awaiting=True)
    if tool == "scan":
        output = scan()
    elif tool == "catalog":
        output = catalog()
    elif tool == "read_skill":
        output = {"skill": arguments["skill"], "level": arguments["level"], "content": read_skill(arguments["skill"], arguments["level"])}
    else:
        output = {"stdout": run_script(arguments["skill"], arguments["script"], args=arguments.get("args", []), input_text=arguments.get("input", ""))}
    _append_trace(tool, arguments, output)
    return {"stopped": False, "result": output}


def _stopped(tool: str, arguments: dict[str, Any], reason: str, awaiting: bool = False) -> dict[str, Any]:
    result = {"stopped": True, "awaiting_confirmation": awaiting, "stop_reason": reason}
    _append_trace(tool, arguments, result, reason)
    return result


def _append_trace(tool: str, arguments: dict[str, Any], result: Any, reason: str | None = None) -> None:
    from rag_core import TRACE_PATH, append_trace

    append_trace(1, tool, arguments, result, reason)
