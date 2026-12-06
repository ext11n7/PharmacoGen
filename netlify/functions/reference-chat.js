const crypto = require('node:crypto');

const CORPUS = [
  { id: 'CPIC-WARFARIN-2024-01', source: 'CPIC: руководство по варфарину', version: '2024.1', year: 2024, current: true, text: 'Для варфарина генотипы CYP2C9 и VKORC1 учитывают вместе с клиническими данными. Руководство описывает фармакогенетическую информацию и не заменяет наблюдение пациента, оценку взаимодействий и контроль INR.' },
  { id: 'CPIC-WARFARIN-2021-01', source: 'CPIC: руководство по варфарину', version: '2021.1', year: 2021, current: false, text: 'Для варфарина генотип CYP2C9 может учитываться при выборе начальной стратегии. Перед применением необходимо проверить актуальность редакции и клинические ограничения.' },
  { id: 'FDA-WARFARIN-LABEL-2023-02', source: 'FDA: инструкция варфарина', version: '2023.2', year: 2023, current: true, text: 'Маркировка варфарина указывает на необходимость учитывать CYP2C9 и VKORC1 как часть совокупности факторов. Дозирование требует клинического контроля INR; один генотип не определяет дозу самостоятельно.' },
  { id: 'CPIC-PHARMACOGENOMICS-2024-03', source: 'CPIC: обзор фармакогенетики', version: '2024.3', year: 2024, current: true, text: 'Фармакогенетические рекомендации следует читать вместе с областью применимости, уровнем доказательств, сопутствующими лекарствами и характеристиками конкретного пациента.' },
];
const STOPWORDS = new Set('как что для или в на по из с о это при может можно нужно либо the and or of in to'.split(' '));
const EXPANSIONS = { влияет: ['влияние', 'учитывать', 'учитывают', 'связь', 'роль'], влиять: ['влияние', 'учитывать', 'учитывают', 'связь', 'роль'], ген: ['генотип', 'генотипы', 'cyp2c9', 'vkorc1'], генетический: ['генотип', 'генотипы', 'фармакогенетический'], контролировать: ['контроль', 'inr', 'наблюдение'], контроль: ['контролировать', 'inr', 'наблюдение'], инструкция: ['маркировка', 'fda', 'руководство'], рекомендация: ['руководство', 'cpic', 'область', 'доказательств'], учитывать: ['учитывают', 'факторы', 'клиническими'], учитывают: ['учитывать', 'факторы', 'клиническими'] };

function tokens(text) {
  const base = (String(text).toLowerCase().match(/[a-zа-яё0-9]+/g) || []).filter(token => !STOPWORDS.has(token));
  const expanded = [...base];
  for (const token of base) {
    expanded.push(...(EXPANSIONS[token] || []));
    if (token.length > 6) {
      const ending = ['ами', 'ями', 'ого', 'ему', 'ать', 'ить', 'ов', 'ы', 'и', 'а', 'я', 'е'].find(item => token.endsWith(item) && token.length - item.length >= 4);
      if (ending) expanded.push(token.slice(0, -ending.length));
    }
  }
  return [...new Set(expanded)];
}

function embedding(text, size = 256) {
  const vector = Array(size).fill(0);
  for (const token of tokens(text)) vector[crypto.createHash('sha256').update(token).digest().readUInt32BE(0) % size]++;
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)) || 1;
  return vector.map(value => value / norm);
}

function sourceSearch(query) {
  const terms = new Set(tokens(query));
  return CORPUS.filter(item => item.current).map(item => {
    const matched = [...terms].filter(term => tokens(item.text).includes(term));
    return { ...item, score: Number((matched.length / Math.max(terms.size, 1)).toFixed(4)), matched_terms: matched };
  }).filter(item => item.matched_terms.length).sort((a, b) => b.score - a.score);
}

function search(query, topK, threshold) {
  const queryTerms = new Set(tokens(query)), queryVector = embedding(query);
  const ranked = CORPUS.map(item => {
    const terms = new Set(tokens(`${item.source} ${item.version} ${item.text}`));
    const matched = [...queryTerms].filter(term => terms.has(term));
    if (!matched.length) return null;
    const vector = embedding(`${item.source} ${item.version} ${item.text}`);
    const cosine = queryVector.reduce((sum, value, index) => sum + value * vector[index], 0);
    const score = cosine * 0.65 + (matched.length / Math.max(queryTerms.size, 1)) * 0.35;
    return { ...item, score: Number(score.toFixed(4)), matched_terms: matched };
  }).filter(item => item && item.score >= threshold).sort((a, b) => b.score - a.score);
  const vectorFound = ranked.filter(item => item.current).slice(0, topK);
  const fallback = vectorFound.length ? [] : sourceSearch(query).slice(0, topK);
  return { found: vectorFound.length ? vectorFound : fallback, vector_found: vectorFound, candidates: ranked.slice(0, topK), outdated_found: ranked.filter(item => !item.current), source_fallback: fallback };
}

function checkCitations(answer, found) {
  const cited = [...new Set(answer.match(/\b[A-Z][A-Z0-9-]{6,}\b/g) || [])];
  const allowed = new Set(found.map(item => item.id));
  const unknown = cited.filter(id => !allowed.has(id));
  return { ok: found.length > 0 && cited.some(id => allowed.has(id)) && unknown.length === 0, cited: cited.filter(id => allowed.has(id)), unknown, required: found.map(item => item.id) };
}

function traceEntry(step, tool, arguments_, result, stop_reason = null) {
  const safe = JSON.parse(JSON.stringify(arguments_).replace(/\b\d{6,}\b/g, '[данные скрыты]'));
  return { step, tool, arguments: safe, result, stop_reason };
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
  if (!key || !found.length) return null;
  const model = (process.env.PHARMACOGEN_LLM_MODEL || 'qwen/qwen3.8-27b').trim();
  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(18000),
      body: JSON.stringify({ model, temperature: 0.1, response_format: { type: 'json_object' }, messages: [
        { role: 'system', content: `Отвечай по-русски только по переданным фрагментам. Не добавляй сведения из памяти, дозы, диагнозы или персональные рекомендации. Не делай выводов, не подтверждённых текстом. Верни JSON {"answer":string,"citations":string[]}. Укажи в answer точный id каждого использованного фрагмента. Допустимые id: ${found.map(item => item.id).join(', ')}.` },
        { role: 'user', content: JSON.stringify({ question, fragments: found.map(({ id, source, version, year, text }) => ({ id, source, version, year, text })) }) },
      ] }),
    });
    if (!response.ok) return null;
    const output = JSON.parse((await response.json()).choices?.[0]?.message?.content || '{}');
    if (typeof output.answer !== 'string' || !Array.isArray(output.citations) || output.citations.some(id => !found.some(row => row.id === id))) return null;
    const answer = `${output.answer.trim()} Источники: ${output.citations.join(', ')}`;
    return checkCitations(answer, found).ok ? { answer, model } : null;
  } catch { return null; }
}

async function run(payload, policies) {
  const trace = [];
  const question = payload.question.trim(), topK = payload.top_k ?? 3, threshold = payload.threshold ?? 0.12, maxSteps = payload.max_steps ?? 5;
  const permission = payload.permission === 'policy' ? policies['rag.search'] || 'deny' : payload.permission || 'allow';
  const stop = (reason, step, found = [], answer = null, citations = null) => {
    trace.push(traceEntry(step, 'harness.stop', {}, { found: found.length }, reason));
    return { stopped: true, stop_reason: reason, stop_step: step, found, answer, citations, trace, trace_jsonl: trace.map(row => JSON.stringify(row)).join('\n') };
  };
  trace.push(traceEntry(1, 'rag.search', { query: question, top_k: topK, threshold }, 'started'));
  if (permission === 'deny') return stop('Поиск запрещён политикой доступа.', 1);
  if (permission === 'ask') return stop('Нужно подтверждение человека перед поиском.', 1);
  if (/(кровотеч|анафилакси|потеря сознания|срочно)/i.test(question)) return stop('Обнаружен тревожный признак. Справочный цикл остановлен.', 1);
  if (/(^|\s)(diagnos|лечить|лечение|назначить|дозиров|сколько принимать)(\s|$)/i.test(question)) return stop('Вопрос просит клиническое решение за пределами учебного справочника.', 1);
  const results = search(question, topK, threshold);
  trace.push(traceEntry(1, 'rag.search', { query: question, top_k: topK, threshold }, { found: results.vector_found.map(row => row.id), outdated: results.outdated_found.map(row => row.id) }));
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
  const answer = ai?.answer || `В найденных фрагментах указано: ${found.map(row => row.text).join(' ')} Источники: ${found.map(row => row.id).join(', ')}`;
  const citations = checkCitations(answer, found);
  trace.push(traceEntry(2, 'answer.check_citations', { found_ids: found.map(row => row.id) }, citations));
  if (!citations.ok) return stop('Ответ остановлен: ссылки не прошли проверку.', 3, found, null, citations);
  return { stopped: false, stop_reason: null, stop_step: null, answer, found, candidates: results.candidates, outdated_found: results.outdated_found, citations, model: ai ? { provider: 'Groq', model: ai.model } : null, source_fallback: results.source_fallback.length > 0, trace, trace_jsonl: trace.map(row => JSON.stringify(row)).join('\n') };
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
