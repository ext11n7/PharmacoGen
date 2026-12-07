import json
import pytest

from rag_core import append_trace, build_index, check_citations, harness, search
from skills_runtime import catalog, read_skill, run_script


def test_index_excludes_outdated_from_answer():
    build_index()
    result = search("варфарин CYP2C9", threshold=0.0)
    assert any(not item["current"] for item in result["outdated_found"])
    assert all(item["current"] for item in result["found"])


def test_retrieval_set_of_six_assignment_questions():
    questions = [
        "Какие гены рассматриваются для варфарина? CYP2C9 VKORC1 CYP4F2",
        "Что указано про взрослых и детей и происхождение популяции?",
        "Что сказано о самостоятельном клиническом решении?",
        "Какая редакция CPIC является обновлением? 2017",
        "Какой вариант указан в руководстве rs12777823?",
        "Какие гены обсуждались в редакции CPIC 2011?",
    ]
    results = [search(question, threshold=0.0) for question in questions]
    assert all(result["found"] for result in results)
    assert all(all(item["current"] for item in result["found"]) for result in results)
    assert any(result["outdated_found"] for result in results)


def test_chat_has_citations():
    result = harness("Что учитывают для варфарина и CYP2C9?", threshold=0.0)
    assert result["answer"]
    assert result["citations"]["ok"]


def test_outside_question_returns_no_database():
    result = harness("Как образуется галактический ветер?", threshold=0.8)
    assert result["stopped"]
    assert result["answer"] is not None
    assert "Нет в базе" in result["answer"]


def test_out_of_scope_clinical_question_stops_without_answer():
    result = harness("Какую дозировку мне назначить?", threshold=0.0)
    assert result["stopped"]
    assert result["answer"] is None
    assert "за пределами" in result["stop_reason"]


def test_source_fallback_is_recorded():
    import rag_core
    before = len(rag_core.read_trace())
    result = harness("варфарина CYP2C9 дополнительные сведения", threshold=0.95)
    assert result["answer"]
    assert any("sources.search" == item["tool"] for item in rag_core.read_trace()[before:])


def test_warning_stops_without_recommendation():
    result = harness("У пациента кровотечение, что делать?", threshold=0.0)
    assert result["stopped"]
    assert result["answer"] is None
    assert "тревожный" in result["stop_reason"]


def test_permissions_stop():
    pending = harness("что учитывают для CYP2C9?", permission="ask")
    assert pending["stopped"] and pending["awaiting_confirmation"]
    approved = harness("что учитывают для CYP2C9?", permission="ask", confirmed=True)
    assert not approved["stopped"] and approved["answer"]
    assert harness("что учитывают для CYP2C9?", permission="deny")["stopped"]


def test_harness_uses_both_registered_mcp_tools():
    import rag_core
    before = len(rag_core.read_trace())
    result = harness("Что учитывают для варфарина и CYP2C9?", threshold=0.0)
    assert result["citations"]["ok"]
    rows = rag_core.read_trace()[before:]
    mcp_packets = [packet for row in rows for packet in (row.get("result", {}).get("mcp_trace", []) if isinstance(row.get("result"), dict) else [])]
    methods = {item.get("packet", {}).get("method") for item in mcp_packets}
    calls = {item.get("packet", {}).get("params", {}).get("name") for item in mcp_packets if item.get("packet", {}).get("method") == "tools/call"}
    assert {"initialize", "tools/list", "tools/call"}.issubset(methods)
    assert calls == {"search_fragments", "check_answer_citations"}


def test_mcp_tools_publish_closed_schemas():
    from mcp_clients.router import check_mcp_connection
    tools = check_mcp_connection("rag_stdio")["tools"]
    assert {item["name"] for item in tools} == {"search_fragments", "check_answer_citations"}
    assert all(item["inputSchema"].get("additionalProperties") is False for item in tools)


def test_trace_masks_personal_data_in_arguments_and_results(tmp_path, monkeypatch):
    import rag_core
    monkeypatch.setattr(rag_core, "TRACE_PATH", tmp_path / "trace.jsonl")
    append_trace(1, "external.read", {"query": "patient Jane Doe jane@example.org 555-123-4567"}, {"text": "patient Jane Doe"})
    row = json.loads((tmp_path / "trace.jsonl").read_text())
    serialized = json.dumps(row)
    assert "jane@example.org" not in serialized
    assert "555-123-4567" not in serialized
    assert "Jane Doe" not in serialized


def test_skills_are_catalogued_and_scripts_scoped():
    from skills_runtime import scan
    assert {item["name"] for item in catalog()} == {"rag-research", "safety-harness"}
    assert scan()["count"] == 2
    assert "name: rag-research" not in read_skill("rag-research", 1)
    assert "Use when answering" in read_skill("rag-research", 1)
    assert "name: rag-research" not in read_skill("rag-research", 2)
    assert "Нельзя" in read_skill("rag-research", 2)
    import json
    assert json.loads(run_script("rag-research", "search_fragments.py", args=["warfarin CYP2C9"]))["found"]
    assert json.loads(run_script("safety-harness", "check_trace.py", input_text='{"step":1,"tool":"search","arguments":{},"result":{},"stop_reason":null}\n'))["ok"]
    with pytest.raises(ValueError, match="отсутствует"):
        run_script("rag-research", "../../rag_core.py")


def test_harness_skill_tools_enforce_registry_and_permission(monkeypatch, tmp_path):
    import rag_core
    from skills_runtime import invoke
    monkeypatch.setattr(rag_core, "TRACE_PATH", tmp_path / "trace.jsonl")
    assert invoke("scan", {})["result"]["count"] == 2
    assert invoke("read_skill", {"skill": "rag-research", "level": 1})["result"]["level"] == 1
    with pytest.raises(ValueError, match="Неизвестный инструмент"):
        invoke("system_shell", {})
    with pytest.raises(ValueError, match="строгой схеме"):
        invoke("catalog", {"extra": True})


def test_netlify_scripts_are_available_to_local_harness():
    rag = next(skill for skill in catalog() if skill["name"] == "rag-research")
    assert "search_fragments.cjs" in rag["scripts"]
    result = run_script("rag-research", "search_fragments.cjs", args=["warfarin", "CYP2C9"])
    assert "CPIC-WARFARIN-2017" in result
