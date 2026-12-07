---
name: rag-research
description: Use when answering pharmacogenomics questions from the local versioned fragment index. Do not use for diagnosis, dosing, or unsupported clinical advice.
---

# RAG research

## Steps

1. Search the versioned fragment index with `scripts/search_fragments.py` locally or `scripts/search_fragments.cjs` on Netlify.
2. Keep only current fragments returned by the search.
3. Draft an answer using only their text.
4. Include every cited fragment id and run `scripts/check_citations.py` locally or `scripts/check_citations.cjs` on Netlify.
5. Stop with «нет в базе», when no relevant current fragment is found.

## Нельзя

- Нельзя достраивать ответ из памяти модели.
- Нельзя использовать устаревшую редакцию в финальном ответе.
- Нельзя рассчитывать дозу или принимать клиническое решение.
