"""Streamlit reference chat for the final assignment."""
import json
import streamlit as st

from rag_core import CORPUS, DB_PATH, build_index, harness, read_trace, search

st.set_page_config(page_title="PharmacoGen — справочный чат", layout="wide")
st.title("Справочный чат PharmacoGen")
st.caption("Тема: фармакогенетика варфарина и CYP2C9. Учебный справочник, не система диагностики и лечения.")

if not DB_PATH.exists():
    build_index()

with st.sidebar:
    st.header("Настройки поиска")
    top_k = st.slider("Число фрагментов", 1, 4, 3)
    threshold = st.slider("Порог сходства", 0.0, 0.8, 0.12, 0.01)
    max_steps = st.number_input("Лимит шагов harness", 1, 10, 5)
    permission = st.selectbox("Права для RAG", ["allow", "ask", "deny", "policy"], index=0)
    if st.button("Перестроить индекс"):
        st.json(build_index())
    st.markdown("**Корпус**")
    st.write(f"{len(CORPUS)} фрагмента · {sum(c.current for c in CORPUS)} актуальных · 1 устаревший")

if "messages" not in st.session_state:
    st.session_state.messages = []
for message in st.session_state.messages:
    with st.chat_message(message["role"]):
        st.markdown(message["content"])
        if message.get("found"):
            with st.expander("Найденные фрагменты"):
                for item in message["found"]:
                    st.markdown(f"**{item['id']}** · {item['source']} · версия {item['version']} · сходство {item['score']}")
                    st.write(item["text"])
        if message.get("stop"):
            st.error(f"Harness остановлен на шаге {message['step']}: {message['stop']}")

question = st.chat_input("Задайте вопрос по корпусу, например: что учитывают для варфарина?")
if question:
    st.session_state.messages.append({"role": "user", "content": question})
    result = harness(question, int(top_k), float(threshold), int(max_steps), permission)
    if result.get("awaiting_confirmation"):
        st.session_state.pending_question = question
        content = f"Поиск остановлен на шаге {result['stop_step']}: {result['stop_reason']}"
    elif result["stopped"] and result["answer"] is None:
        content = "Цикл остановлен. Ответ-рекомендация не показывается."
    else:
        content = result["answer"] or "Нет в базе фрагментов, на которых можно построить ответ."
    if result.get("model"):
        content += f"\n\n_Сформировано с поддержкой {result['model']['provider']} · {result['model']['model']}. Факты ограничены найденными фрагментами._"
    st.session_state.messages.append({"role": "assistant", "content": content, "found": result.get("found"), "stop": result.get("stop_reason"), "step": result.get("stop_step")})
    st.rerun()

if st.session_state.get("pending_question") and st.button("Разрешить поиск по этому вопросу"):
    pending = st.session_state.pop("pending_question")
    result = harness(pending, int(top_k), float(threshold), int(max_steps), "ask", confirmed=True)
    content = result.get("answer") or "Цикл остановлен. Ответ-рекомендация не показывается."
    st.session_state.messages.append({"role": "assistant", "content": content, "found": result.get("found"), "stop": result.get("stop_reason"), "step": result.get("stop_step")})
    st.rerun()

st.divider()
st.subheader("Трасса harness")
st.caption("Одна строка JSONL на шаг. В трассу не записываются персональные данные.")
st.code("\n".join(json.dumps(item, ensure_ascii=False) for item in read_trace()) or "Трасса пока пуста.", language="json")

with st.expander("Проверка индекса"):
    st.json({"build_index": {"chunks": len(CORPUS), "outdated_chunk": "CPIC-WARFARIN-2011-01"}, "search_example": search("warfarin CYP2C9")})
