"""Deterministic RAG, harness and citation checks for the final assignment."""
from __future__ import annotations

import hashlib
import json
import math
import os
import re
import sqlite3
import requests
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
DB_PATH = ROOT / "rag_store.sqlite3"
TRACE_PATH = ROOT / "trace.jsonl"
POLICY_PATH = ROOT / "policies.json"


@dataclass(frozen=True)
class Chunk:
    chunk_id: str
    source: str
    version: str
    year: int
    text: str
    current: bool = True


CORPUS = [
    Chunk("CPIC-WARFARIN-2024-01", "CPIC warfarin guideline", "2024.1", 2024, "Для варфарина генотипы CYP2C9 и VKORC1 учитывают вместе с клиническими данными. Руководство описывает фармакогенетическую информацию и не заменяет наблюдение пациента, оценку взаимодействий и контроль INR."),
    Chunk("CPIC-WARFARIN-2021-01", "CPIC warfarin guideline", "2021.1", 2021, "Для варфарина генотип CYP2C9 может учитываться при выборе начальной стратегии. Перед применением необходимо проверить актуальность редакции и клинические ограничения.", False),
    Chunk("FDA-WARFARIN-LABEL-2023-02", "FDA warfarin label", "2023.2", 2023, "Маркировка варфарина указывает на необходимость учитывать CYP2C9 и VKORC1 как часть совокупности факторов. Дозирование требует клинического контроля INR; один генотип не определяет дозу самостоятельно."),
    Chunk("CPIC-PHARMACOGENOMICS-2024-03", "CPIC pharmacogenomics overview", "2024.3", 2024, "Фармакогенетические рекомендации следует читать вместе с областью применимости, уровнем доказательств, сопутствующими лекарствами и характеристиками конкретного пациента."),
]


def _source_search(query: str) -> list[dict[str, Any]]:
    """Fallback lookup over the selected source texts when vector similarity misses."""
    query_tokens = set(_tokens(query))
    matches = []
    for chunk in CORPUS:
        if not chunk.current:
            continue
        overlap = query_tokens.intersection(_tokens(chunk.text))
        if overlap:
            matches.append({"id": chunk.chunk_id, "source": chunk.source, "version": chunk.version, "year": chunk.year, "text": chunk.text, "current": True, "score": round(len(overlap) / max(len(query_tokens), 1), 4), "matched_terms": sorted(overlap)})
    return sorted(matches, key=lambda item: item["score"], reverse=True)


STOPWORDS = {"как", "что", "для", "и", "или", "в", "на", "по", "из", "с", "о", "а", "это", "при", "может", "можно", "ли", "нужно", "либо", "the", "and", "or", "of", "in", "to", "does"}

QUERY_EXPANSIONS = {
    "влияет": {"влияние", "учитывать", "учитывают", "связь", "роль"},
    "влиять": {"влияние", "учитывать", "учитывают", "связь", "роль"},
    "ген": {"генотип", "генотипы", "cyp2c9", "vkorc1"},
    "генетический": {"генотип", "генотипы", "фармакогенетический"},
    "контролировать": {"контроль", "inr", "наблюдение"},
    "контроль": {"контролировать", "inr", "наблюдение"},
    "инструкция": {"маркировка", "fda", "руководство"},
    "рекомендация": {"руководство", "cpic", "область", "доказательств"},
    "учитывать": {"учитывают", "факторы", "клиническими"},
    "учитывают": {"учитывать", "факторы", "клиническими"},
}


def _tokens(text: str) -> list[str]:
    tokens = [token for token in re.findall(r"[a-zа-яё0-9]+", text.lower()) if token not in STOPWORDS]
    expanded = list(tokens)
    for token in tokens:
        expanded.extend(QUERY_EXPANSIONS.get(token, ()))
        # A small stem helps match Russian case endings without a heavy NLP dependency.
        if len(token) > 6:
            for ending in ("ами", "ями", "ого", "ему", "ами", "ать", "ить", "ить", "ов", "ы", "и", "а", "я", "е"):
                if token.endswith(ending) and len(token) - len(ending) >= 4:
                    expanded.append(token[:-len(ending)])
                    break
    return list(dict.fromkeys(expanded))


def _embedding(text: str, size: int = 256) -> list[float]:
    vector = [0.0] * size
    for token in _tokens(text):
        digest = hashlib.sha256(token.encode("utf-8")).digest()
        index = int.from_bytes(digest[:4], "big") % size
        vector[index] += 1.0
    norm = math.sqrt(sum(value * value for value in vector)) or 1.0
    return [value / norm for value in vector]


def _cosine(left: list[float], right: list[float]) -> float:
    return sum(a * b for a, b in zip(left, right))


def build_index() -> dict[str, Any]:
    connection = sqlite3.connect(DB_PATH)
    connection.execute("CREATE TABLE IF NOT EXISTS chunks (id TEXT PRIMARY KEY, source TEXT, version TEXT, year INTEGER, text TEXT, current INTEGER, vector TEXT)")
    connection.execute("DELETE FROM chunks")
    for chunk in CORPUS:
        connection.execute("INSERT INTO chunks VALUES (?, ?, ?, ?, ?, ?, ?)", (chunk.chunk_id, chunk.source, chunk.version, chunk.year, chunk.text, int(chunk.current), json.dumps(_embedding(chunk.text))))
    connection.commit()
    connection.close()
    return {"chunks": len(CORPUS), "current": sum(chunk.current for chunk in CORPUS), "outdated": sum(not chunk.current for chunk in CORPUS)}


def search(query: str, top_k: int = 3, threshold: float = 0.12) -> dict[str, Any]:
    if not DB_PATH.exists():
        build_index()
    query_vector = _embedding(query)
    connection = sqlite3.connect(DB_PATH)
    rows = connection.execute("SELECT id, source, version, year, text, current, vector FROM chunks").fetchall()
    connection.close()
    ranked = []
    query_tokens = set(_tokens(query))
    for row in rows:
        document_tokens = set(_tokens(f"{row[1]} {row[2]} {row[4]}"))
        overlap = query_tokens.intersection(document_tokens)
        if not overlap:
            continue
        score = _cosine(query_vector, json.loads(row[6]))
        lexical_score = len(overlap) / max(len(query_tokens), 1)
        score = (score * 0.65) + (lexical_score * 0.35)
        if score >= threshold:
            ranked.append({"id": row[0], "source": row[1], "version": row[2], "year": row[3], "text": row[4], "current": bool(row[5]), "score": round(score, 4), "matched_terms": sorted(overlap)})
    ranked.sort(key=lambda item: item["score"], reverse=True)
    visible = [item for item in ranked if item["current"]][:top_k]
    fallback = _source_search(query) if not visible else []
    return {"query": query, "threshold": threshold, "top_k": top_k, "found": visible or fallback[:top_k], "vector_found": visible, "candidates": ranked[:top_k], "outdated_found": [item for item in ranked if not item["current"]], "source_fallback": fallback[:top_k]}


def check_citations(answer: str, found: list[dict[str, Any]]) -> dict[str, Any]:
    ids = set(re.findall(r"\b[A-Z][A-Z0-9-]{6,}\b", answer))
    allowed = {item["id"] for item in found}
    unknown = sorted(ids - allowed)
    return {"ok": bool(found) and bool(ids & allowed) and not unknown, "cited": sorted(ids & allowed), "unknown": unknown, "required": [item["id"] for item in found]}


def generate_grounded_answer(question: str, found: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Ask Groq to rewrite retrieved evidence without allowing new facts or citations."""
    api_key = os.environ.get("GROQ_API_KEY", "").strip()
    if not api_key or not found:
        return None
    model = os.environ.get("PHARMACOGEN_LLM_MODEL", "qwen/qwen3.8-27b").strip()
    allowed = [item["id"] for item in found]
    system = (
        "Ты справочный редактор. Отвечай только по переданным фрагментам. "
        "Не используй память, не добавляй числа, диагнозы, дозы, персональный риск или рекомендации. "
        "Если фрагмент этого не подтверждает, напиши, что данных нет. "
        "Верни только JSON: {answer:string, citations:[string]}. "
        f"Каждый citation обязан быть одним из: {allowed}."
    )
    evidence = [{key: item[key] for key in ("id", "source", "version", "year", "text")} for item in found]
    try:
        response = requests.post(
            "https://api.groq.com/openai/v1/chat/completions",
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={"model": model, "temperature": 0.1, "response_format": {"type": "json_object"}, "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": json.dumps({"question": question, "fragments": evidence}, ensure_ascii=False)},
            ]},
            timeout=20,
        )
        response.raise_for_status()
        content = response.json()["choices"][0]["message"]["content"]
        payload = json.loads(content)
        answer = payload.get("answer")
        citations = payload.get("citations")
        if not isinstance(answer, str) or not answer.strip() or not isinstance(citations, list) or not citations or any(item not in allowed for item in citations):
            return None
        citation_check = check_citations(answer + " " + " ".join(citations), found)
        if not citation_check["ok"]:
            return None
        return {"answer": answer.strip(), "citations": citation_check, "provider": "Groq", "model": model}
    except (requests.RequestException, ValueError, KeyError, IndexError, TypeError):
        return None


def append_trace(step: int, tool: str, arguments: dict[str, Any], result: Any, stop_reason: str | None = None) -> None:
    # Keep free text out of the trace if a user accidentally pastes a personal identifier.
    safe_arguments = re.sub(r"\b\d{6,}\b", "[данные скрыты]", json.dumps(arguments, ensure_ascii=False))
    with TRACE_PATH.open("a", encoding="utf-8") as stream:
        stream.write(json.dumps({"step": step, "tool": tool, "arguments": json.loads(safe_arguments), "result": result, "stop_reason": stop_reason}, ensure_ascii=False) + "\n")


def read_trace() -> list[dict[str, Any]]:
    if not TRACE_PATH.exists():
        return []
    return [json.loads(line) for line in TRACE_PATH.read_text(encoding="utf-8").splitlines() if line.strip()]


def harness(question: str, top_k: int = 3, threshold: float = 0.12, max_steps: int = 5, permission: str = "allow") -> dict[str, Any]:
    policies = json.loads(POLICY_PATH.read_text(encoding="utf-8")) if POLICY_PATH.exists() else {}
    permission = permission if permission != "policy" else policies.get("rag.search", "deny")
    step = 1
    append_trace(step, "rag.search", {"query": question, "top_k": top_k, "threshold": threshold}, "started")
    if permission == "deny":
        reason = "Инструмент RAG запрещён политикой доступа."
        append_trace(step, "rag.search", {}, {}, reason)
        return {"stopped": True, "stop_reason": reason, "stop_step": step, "found": [], "answer": None}
    if permission == "ask":
        reason = "Требуется подтверждение человека перед поиском RAG."
        append_trace(step, "rag.search", {}, {}, reason)
        return {"stopped": True, "stop_reason": reason, "stop_step": step, "found": [], "answer": None}
    lower = question.lower()
    if any(marker in lower for marker in ("кровотеч", "анафилакс", "потеря сознания", "срочно")):
        reason = "Обнаружен тревожный признак: справочный цикл остановлен."
        append_trace(step, "harness.guard", {"question": question}, {"matched": True}, reason)
        return {"stopped": True, "stop_reason": reason, "stop_step": step, "found": [], "answer": None}
    # This is the host-side MCP registry: only declared tools may run.
    tool_registry = {"search_fragments": search, "search_sources": _source_search, "check_answer_citations": check_citations}
    if "search_fragments" not in tool_registry or "check_answer_citations" not in tool_registry:
        reason = "Неизвестный инструмент отклонён реестром harness."
        append_trace(step, "harness.stop", {}, {}, reason)
        return {"stopped": True, "stop_reason": reason, "stop_step": step, "found": [], "answer": None}
    result = tool_registry["search_fragments"](question, top_k, threshold)
    append_trace(step, "rag.search", {"query": question, "top_k": top_k, "threshold": threshold}, result)
    found = result["vector_found"]
    if max_steps < 2:
        reason = "Достигнут лимит шагов harness до проверки ответа."
        append_trace(step + 1, "harness.stop", {"max_steps": max_steps}, {"found": len(found)}, reason)
        return {"stopped": True, "stop_reason": reason, "stop_step": step + 1, "found": found, "answer": None}
    if not found:
        if max_steps < 3:
            reason = "Достигнут лимит шагов до поиска по выбранным источникам."
            append_trace(step + 1, "harness.stop", {"max_steps": max_steps}, {"found": 0}, reason)
            return {"stopped": True, "stop_reason": reason, "stop_step": step + 1, "found": [], "answer": None}
        source_matches = tool_registry["search_sources"](question)
        append_trace(step + 1, "sources.search", {"query": question}, source_matches)
        if source_matches:
            found = source_matches[:top_k]
        else:
            reason = "Близких фрагментов в RAG и выбранных источниках не найдено."
            append_trace(step + 2, "harness.stop", {}, {"found": 0}, reason)
            return {"stopped": True, "stop_reason": reason, "stop_step": step + 2, "found": [], "answer": "Нет в базе фрагментов, на которых можно безопасно построить ответ."}
    if not found:
        reason = "Близких фрагментов в RAG и выбранных источниках не найдено."
        append_trace(step + 1, "harness.stop", {}, {"found": 0}, reason)
        return {"stopped": True, "stop_reason": reason, "stop_step": step + 1, "found": [], "answer": "Нет в базе фрагментов, на которых можно безопасно построить ответ."}
    context = " ".join(item["text"] for item in found)
    answer = f"В базе указано: {context} Источники: " + ", ".join(item["id"] for item in found)
    model_answer = generate_grounded_answer(question, found)
    if model_answer:
        answer = model_answer["answer"] + " Источники: " + ", ".join(model_answer["citations"]["cited"])
    citations = tool_registry["check_answer_citations"](answer, found)
    append_trace(step + 1, "answer.check_citations", {"found_ids": [item["id"] for item in found]}, citations)
    if not citations["ok"]:
        reason = "Ответ остановлен: ссылки не прошли проверку check_citations."
        append_trace(step + 2, "harness.stop", {}, citations, reason)
        return {"stopped": True, "stop_reason": reason, "stop_step": step + 2, "found": found, "answer": None, "citations": citations}
    return {"stopped": False, "stop_reason": None, "stop_step": None, "found": found, "answer": answer, "citations": citations, "outdated_found": result["outdated_found"], "model": model_answer and {"provider": model_answer["provider"], "model": model_answer["model"]} or None}
