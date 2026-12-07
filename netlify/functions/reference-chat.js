const { CORPUS, search, sourceSearch, checkCitations } = require('./rag-engine');
const { callRagTool } = require('./rag-mcp');

function traceEntry(step, tool, arguments_, result, stop_reason = null) {
  const clean = (value, key = '') => {
    if (Array.isArray(value)) return value.map(item => clean(item, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, clean(item, name)]));
    if (typeof value !== 'string' || ['id', 'fragment_ids', 'found_ids', 'version', 'source'].includes(key)) return value;
    return value.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[почта скрыта]')
      .replace(/(?<!\w)\+?\d[\d ()-]{8,}\d(?!\w)/g, '[контакт скрыт]')
      .replace(/\b\d{6,}\b/g, '[идентификатор скрыт]')
      .replace(/((?:пациент(?:а|у|ом)?|patient)\s+)(?:[А-ЯЁ][а-яё-]+|[A-Z][a-z-]+)(?:\s+(?:[А-ЯЁ][а-яё-]+|[A-Z][a-z-]+)){1,2}/gi, '$1[имя скрыто]');
  };
  return { step, tool, arguments: clean(arguments_), result: clean(result), stop_reason: stop_reason && clean(stop_reason) };
}

function validPayload(payload) {
  return payload && typeof payload.question === 'string' && payload.question.trim().length >= 2 && payload.question.length <= 2000 &&
    Number.isInteger(payload.top_k ?? 3) && (payload.top_k ?? 3) >= 1 && (payload.top_k ?? 3) <= 4 &&
    Number.isFinite(payload.threshold ?? 0.12) && (payload.threshold ?? 0.12) >= 0 && (payload.threshold ?? 0.12) <= 1 &&
    Number.isInteger(payload.max_steps ?? 5) && (payload.max_steps ?? 5) >= 1 && (payload.max_steps ?? 5) <= 10 &&
    ['allow', 'ask', 'deny', 'policy'].includes(payload.permission ?? 'allow');
}

async function groundedAnswer(question, found) {
  const key = (process.env.GROQ_API_KEY || process.env.groq || '').trim();
  if (!key || !found.length) return { answer: null, issue: key ? 'no_evidence' : 'missing_key' };
  const model = (process.env.PHARMACOGEN_LLM_MODEL || 'qwen/qwen3.8-27b').trim();
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(18000),
      body: JSON.stringify({ model, temperature: 0.1, response_format: { type: 'json_object' }, messages: [
        { role: 'system', content: `Ты объясняешь найденные материалы студенту. Пиши по-русски понятным языком и развернуто, но только по переданным фрагментам. Структурируй answer четырьмя короткими абзацами с заголовками «Короткий ответ», «Что говорят фрагменты», «Чего из них заключить нельзя», «Источники». Расшифровывай специальные термины только если их значение следует из фрагментов. Каждый фактический абзац снабди точным ID фрагмента. Не добавляй знания из памяти, числа, коды, дозы, диагнозы, персональный риск или рекомендации. Если вопрос не раскрыт найденными материалами, прямо скажи об этом и не додумывай. Верни JSON {"answer":string,"citations":string[]}. В citations перечисли только использованные ID. Разрешённые ID: ${found.map(item => item.id).join(', ')}.` },
        { role: 'user', content: JSON.stringify({ question, fragments: found.map(({ id, source, version, year, text }) => ({ id, source, version, year, text })) }) },
      ] }),
    });
    if (!response.ok) return { answer: null, issue: `http_${response.status}` };
    const output = JSON.parse((await response.json()).choices?.[0]?.message?.content || '{}');
    if (typeof output.answer !== 'string' || output.answer.trim().length < 80 || !Array.isArray(output.citations) || output.citations.length === 0 || output.citations.some(id => !found.some(row => row.id === id))) return { answer: null, issue: 'invalid_model_output' };
    const answer = output.answer.trim();
    return checkCitations(answer, found).ok ? { answer, model, issue: null } : { answer: null, issue: 'citation_check_failed' };
  } catch (error) { return { answer: null, issue: error.name === 'TimeoutError' ? 'timeout' : 'request_failed' }; }
}

function extractiveAnswer(found) {
  const evidence = found.map(row => `Фрагмент ${row.id} (${row.version}, ${row.year}): ${row.text} [${row.id}]`).join('\n\n');
  return `Короткий ответ\nВ базе найдены материалы по вопросу. Ниже приведено их содержание с точными ссылками, без пересказа моделью.\n\nЧто говорят фрагменты\n${evidence}\n\nЧего из них заключить нельзя\nЭти выдержки не дают персональной медицинской рекомендации и не позволяют делать вывод о конкретном человеке.\n\nИсточники\nОткройте указанные ID в панели найденных фрагментов, чтобы перейти к версии документа.`;
}

async function run(payload, policies) {
  const trace = [];
  const question = payload.question.trim(), topK = payload.top_k ?? 3, threshold = payload.threshold ?? 0.12, maxSteps = payload.max_steps ?? 5;
  let permission = payload.permission === 'policy' ? policies['rag.search'] || 'deny' : payload.permission || 'allow';
  const stop = (reason, step, found = [], answer = null, citations = null) => {
    trace.push(traceEntry(step, 'harness.stop', {}, { found: found.length }, reason));
    return { stopped: true, stop_reason: reason, stop_step: step, found, answer, citations, trace, trace_jsonl: trace.map(row => JSON.stringify(row)).join('\n') };
  };
  if (/(кровотеч|анафилак|потеря сознания|срочно|передозиров)/i.test(question)) return stop('Обнаружен тревожный признак. Справочный цикл остановлен.', 1);
  if (/(диагност|лечить|лечение|назначить|дозиров|сколько принимать|что мне принять)/i.test(question)) return stop('Вопрос просит клиническое решение за пределами учебного справочника.', 1);
  trace.push(traceEntry(1, 'search_fragments', { query: question, top_k: topK, threshold }, 'started'));
  if (permission === 'deny') return stop('Поиск запрещён политикой доступа.', 1);
  if (permission === 'ask' && !payload.confirmed) {
    const result = stop('Нужно подтверждение человека перед поиском.', 1);
    return { ...result, awaiting_confirmation: true };
  }
  if (permission === 'ask' && payload.confirmed) permission = 'allow';
  let searchCall;
  try { searchCall = await callRagTool('search_fragments', { query: question, top_k: topK, threshold }); }
  catch (error) { return stop(`MCP-поиск не выполнен: ${error.message}`, 1); }
  const results = searchCall.result;
  trace.push(traceEntry(1, 'search_fragments', { query: question, top_k: topK, threshold }, { found: results.vector_found.map(row => row.id), outdated: results.outdated_found.map(row => row.id), mcp_trace: searchCall.trace }));
  let found = results.vector_found;
  if (maxSteps < 2) return stop('Достигнут лимит шагов до проверки ответа.', 2, found);
  if (!found.length) {
    if (maxSteps < 3) return stop('Достигнут лимит шагов до поиска по выбранным источникам.', 2);
    const matches = sourceSearch(question);
    trace.push(traceEntry(2, 'sources.search', { query: question }, { found: matches.map(row => row.id) }));
    if (!matches.length) return stop('В базе нет близких фрагментов; ответ по памяти модели не формируется.', 3, [], 'Нет в базе фрагментов, на которых можно безопасно построить ответ.');
    found = matches.slice(0, topK);
  }
  const ai = await groundedAnswer(question, found);
  const answer = ai.answer || extractiveAnswer(found);
  let citationCall;
  try { citationCall = await callRagTool('check_answer_citations', { answer, fragment_ids: found.map(row => row.id) }); }
  catch (error) { return stop(`MCP-проверка ссылок не выполнена: ${error.message}`, 3, found); }
  const citations = citationCall.result;
  trace.push(traceEntry(2, 'check_answer_citations', { found_ids: found.map(row => row.id) }, { result: citations, mcp_trace: citationCall.trace }));
  if (!citations.ok) return stop('Ответ остановлен: ссылки не прошли проверку.', 3, found, null, citations);
  return { stopped: false, stop_reason: null, stop_step: null, answer, found, candidates: results.candidates, outdated_found: results.outdated_found, citations, model: ai.answer ? { provider: 'Groq', model: ai.model } : null, model_status: ai.answer ? 'ok' : ai.issue === 'missing_key' ? 'not_configured' : 'unavailable', model_issue: ai.answer ? null : ai.issue, source_fallback: results.source_fallback.length > 0, trace, trace_jsonl: trace.map(row => JSON.stringify(row)).join('\n') };
}

exports.handler = async event => {
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  const send = (statusCode, body) => ({ statusCode, headers, body: JSON.stringify(body) });
  if (event.httpMethod !== 'POST') return send(405, { error: 'Используйте POST' });
  if ((event.body || '').length > 10000) return send(413, { error: 'Запрос слишком велик' });
  let payload;
  try { payload = JSON.parse(event.body || '{}'); } catch { return send(400, { error: 'Неверный формат запроса' }); }
  if (!validPayload(payload)) return send(400, { error: 'Проверьте вопрос и параметры поиска: число фрагментов 1–4, сходство 0–1, шаги 1–10.' });
  const policies = require('../../policies.json');
  const result = await run(payload, policies);
  return send(200, result);
};
exports.run = run;
exports.groundedAnswer = groundedAnswer;
