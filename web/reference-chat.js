(() => {
  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));

  function init() {
    const page = document.querySelector('#chatPage');
    const form = document.querySelector('#referenceForm');
    if (!page || !form || form.dataset.enhanced) return;
    form.dataset.enhanced = 'true';
    const heading = page.querySelector('.page-heading p');
    if (heading && !page.querySelector('.reference-disclaimer')) {
      const note = document.createElement('p');
      note.className = 'reference-disclaimer';
      heading.after(note);
      updateDisclaimer(note);
    }
    document.querySelector('#language')?.addEventListener('change', () => {
      const note = page.querySelector('.reference-disclaimer');
      if (note) updateDisclaimer(note);
    });

    form.addEventListener('submit', async event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      const input = document.querySelector('#referenceQuestion');
      const question = input.value.trim();
      if (question.length < 2) return;
      const messages = document.querySelector('#referenceMessages');
      if (messages.querySelector('.reference-empty')) messages.replaceChildren();
      const user = document.createElement('div');
      user.className = 'reference-message user';
      user.textContent = question;
      messages.append(user);
      const pending = document.createElement('div');
      pending.className = 'reference-message assistant';
      pending.textContent = 'Проверяю материалы и формирую ответ…';
      messages.append(pending);
      messages.scrollTop = messages.scrollHeight;
      const submit = form.querySelector('button[type="submit"]');
      submit.disabled = true;
      try {
        const response = await fetch('/api/reference/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            question,
            top_k: Number(document.querySelector('#referenceTopK').value),
            threshold: Number(document.querySelector('#referenceThreshold').value),
            max_steps: Number(document.querySelector('#referenceMaxSteps').value),
            permission: document.querySelector('#referencePermission').value,
          }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Не удалось выполнить запрос.');
        pending.replaceChildren();
        const answer = document.createElement('div');
        answer.textContent = result.answer || 'Цикл остановлен. Ответ не сформирован.';
        pending.append(answer);
        if (result.model?.provider) {
          addStatus(pending, `Ответ подготовила модель ${result.model.provider} (${result.model.model}); ссылки проверены.`);
        } else if (result.model_status === 'not_configured') {
          addStatus(pending, 'Groq не настроен на сервере. Показан ответ по найденным фрагментам.');
        } else if (result.model_status === 'unavailable') {
          const issue = {
            http_401: 'Groq отклонил ключ доступа (HTTP 401).',
            http_403: 'У ключа Groq нет доступа к выбранной модели (HTTP 403).',
            http_404: 'Groq не нашёл модель (HTTP 404). Проверьте PHARMACOGEN_LLM_MODEL.',
            http_429: 'Достигнут лимит Groq (HTTP 429).',
            timeout: 'Groq не ответил за отведённое время.',
            citation_check_failed: 'Ответ модели не прошёл проверку ссылок.',
            invalid_model_output: 'Модель вернула ответ в неподдерживаемом формате.',
            request_failed: 'Не удалось связаться с Groq.',
          }[result.model_issue] || 'Модель временно недоступна.';
          addStatus(pending, `${issue} Ниже показано содержание найденных фрагментов.`);
        }
        if (result.source_fallback) addStatus(pending, 'Основной поиск не достиг порога; выполнен дополнительный поиск по текстам выбранных источников.');
        if (result.stop_reason) {
          const stop = document.createElement('div');
          stop.className = 'reference-stop';
          stop.textContent = `Harness остановлен на шаге ${result.stop_step}: ${result.stop_reason}`;
          pending.append(stop);
        }
        if (result.found?.length) pending.append(recordsDetails('Найденные фрагменты', result.found, true));
        if (result.outdated_found?.length) pending.append(recordsDetails('Найдена устаревшая редакция. Она исключена из ответа.', result.outdated_found, false));
        input.value = '';
        if (result.trace_jsonl) appendTrace(result.trace_jsonl);
        else {
          const trace = await fetch('/api/reference/trace').then(res => res.ok ? res.json() : null).catch(() => null);
          if (trace?.trace) document.querySelector('#referenceTrace').textContent = trace.trace.slice(-24).map(row => JSON.stringify(row)).join('\n');
        }
        persistHistory();
      } catch (error) {
        pending.className = 'reference-message assistant reference-stop';
        pending.textContent = error.message;
      } finally {
        submit.disabled = false;
        messages.scrollTop = messages.scrollHeight;
      }
    }, true);
  }

  function updateDisclaimer(node) {
    node.textContent = document.documentElement.lang === 'en'
      ? 'Educational reference only. This information is not medical advice and must not be used to make diagnostic or treatment decisions.'
      : 'Учебный справочник. Информация не является медицинской рекомендацией и не предназначена для решений о диагностике или лечении.';
  }

  function addStatus(parent, text) {
    const line = document.createElement('small');
    line.className = 'reference-model';
    line.textContent = text;
    parent.append(line);
  }

  function recordsDetails(title, records, showText) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `${title} (${records.length})`;
    details.append(summary);
    for (const item of records) {
      const article = document.createElement('article');
      const heading = document.createElement('b');
      heading.textContent = `${item.id} · ${item.source || ''} · версия ${item.version || '—'} · год ${item.year || '—'}`;
      article.append(heading);
      if (showText && item.text) {
        const paragraph = document.createElement('p');
        paragraph.textContent = item.text;
        article.append(paragraph);
      }
      if (item.url) {
        const link = document.createElement('a');
        link.href = item.url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Первоисточник ↗';
        article.append(link);
      }
      details.append(article);
    }
    return details;
  }

  function appendTrace(jsonl) {
    const node = document.querySelector('#referenceTrace');
    const prior = node.textContent === 'Трасса пока пуста.' || node.textContent === 'Trace is empty.' ? [] : node.textContent.split('\n');
    node.textContent = [...prior, ...jsonl.split('\n')].filter(Boolean).slice(-24).join('\n');
  }

  function persistHistory() {
    const messages = document.querySelector('#referenceMessages');
    try {
      const items = [...messages.querySelectorAll('.reference-message')].map(node => ({ role: node.classList.contains('user') ? 'user' : 'assistant', text: node.innerText.slice(0, 12000) }));
      localStorage.setItem('pg-reference-messages', JSON.stringify(items.slice(-40)));
      localStorage.setItem('pg-reference-trace', document.querySelector('#referenceTrace').textContent);
    } catch {}
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();
})();
