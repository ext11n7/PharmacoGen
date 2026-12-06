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

## Нельзя

- Нельзя continue after a warning sign or `ask` decision.
- Нельзя call an unknown tool.
- Нельзя write personal data into the trace.
- Нельзя show a recommendation after the harness stopped.
