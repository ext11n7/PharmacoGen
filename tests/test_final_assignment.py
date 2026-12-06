import json

from rag_core import build_index, check_citations, harness, search
from skills_runtime import catalog, read_skill, run_script


def test_index_excludes_outdated_from_answer():
    build_index()
    result = search("варфарин CYP2C9", threshold=0.0)
    assert any(not item["current"] for item in result["outdated_found"])
    assert all(item["current"] for item in result["found"])


def test_chat_has_citations():
    result = harness("Что учитывают для варфарина и CYP2C9?", threshold=0.0)
    assert result["answer"]
    assert result["citations"]["ok"]


def test_outside_question_returns_no_database():
    result = harness("Как лечить пневмонию антибиотиками?", threshold=0.8)
    assert result["stopped"]
    assert result["answer"] is not None
    assert "Нет в базе" in result["answer"]


def test_source_fallback_is_recorded():
    import rag_core
    before = len(rag_core.read_trace())
    result = harness("INR неизвестный", threshold=0.8)
    assert result["answer"]
    assert any("sources.search" == item["tool"] for item in rag_core.read_trace()[before:])


def test_warning_stops_without_recommendation():
    result = harness("У пациента кровотечение, что делать?", threshold=0.0)
    assert result["stopped"]
    assert result["answer"] is None
    assert "тревожный" in result["stop_reason"]


def test_permissions_stop():
    assert harness("что учитывают для CYP2C9?", permission="ask")["stopped"]
    assert harness("что учитывают для CYP2C9?", permission="deny")["stopped"]


def test_skills_are_catalogued_and_scripts_scoped():
    assert {item["name"] for item in catalog()} == {"rag-research", "safety-harness"}
    assert "Нельзя" in read_skill("rag-research", 2)
    assert run_script("rag-research", "search_fragments.py").endswith("search_fragments.py")
