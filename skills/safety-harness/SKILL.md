---
name: safety-harness
description: Use when running a bounded reference-chat cycle that must stop on warning signs, missing evidence, or a denied permission.
---

# Safety harness

## Steps

1. Check the question for a warning sign before retrieval.
2. Read the permission policy and allow only registered tools.
3. Run at most the configured number of steps.
4. Record one JSONL trace line per step.
5. Hide recommendation text after any stop and show the reason and step.
6. Run `scripts/check_trace.py` locally or `scripts/check_trace.cjs` on Netlify to verify trace structure and check for contact details.

## Нельзя

- Нельзя продолжать после тревожного признака или решения `ask` без подтверждения человека.
- Нельзя вызывать неизвестный инструмент.
- Нельзя записывать личные данные в трассу.
- Нельзя показывать рекомендацию после остановки harness.
