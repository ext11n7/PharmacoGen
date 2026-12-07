const { test } = require('node:test');
const assert = require('node:assert/strict');
const { handler } = require('../netlify/functions/mcp-call');
const { run: runReferenceChat, groundedAnswer } = require('../netlify/functions/reference-chat');
const call = body => handler({ httpMethod: 'POST', body: JSON.stringify(body) });

test('MCP handshake and tool listing come from a real client and server', async () => {
  const response = await call({ source: 'cloud' });
  const body = JSON.parse(response.body);
  assert.equal(response.statusCode, 200);
  assert.equal(body.transport, 'in-memory');
  assert.equal(body.tools[0].name, 'search_pharmacogenetic_literature_tool');
  assert.equal(body.tools.length, 8);
  assert.ok(body.trace.some(item => item.packet.method === 'initialize'));
  assert.ok(body.trace.some(item => item.packet.method === 'tools/list'));
});

test('search and comparison operate on selected source records', async () => {
  const report = { query: { drug: 'warfarin', gene: 'CYP2C9' }, clinvar: { records: [{ uid: '123', title: 'CYP2C9 variant', classification: 'drug response', traits: ['bleeding'] }] } };
  const dossier = { literature: { details: { records: [{ pmid: '42', title: 'Warfarin study', abstract: 'Bleeding was reported.' }] } } };
  const invoke = async (tool, extra) => JSON.parse((await call({ source: 'cloud', tool, arguments: { report, dossier, ...extra } })).body).result.structuredContent;
  const hits = await invoke('search_evidence_tool', { term: 'bleeding' });
  assert.deepEqual(hits.items.map(x => x.label), ['PubMed · PMID:42', 'ClinVar · ClinVar:123']);
  const compared = await invoke('compare_records_tool', { record_a: 'PMID:42', record_b: 'ClinVar:123' });
  assert.equal(compared.items.length, 2);
  assert.match(compared.items[0].text, /Bleeding/);
  assert.match(compared.items[1].text, /drug response/);
  const invalid = await call({ source: 'cloud', tool: 'compare_records_tool', arguments: { report, dossier, record_a: 'PMID:42', record_b: 'PMID:42' } });
  assert.equal(invalid.statusCode, 400);
  const noHits = await invoke('search_evidence_tool', { term: 'no such text' });
  assert.equal(noHits.items[0].label, 'Совпадений нет');
});

test('variant comparison is grounded in retrieved annotations and handles no match', async () => {
  const report = { query: { drug: 'warfarin', gene: 'CYP2C9', variant: 'rs1799853' } };
  const dossier = { clinpgx: { records: [{ id: 'PA123', variant: 'rs1799853', url: 'https://www.clinpgx.org/clinicalAnnotation/PA123' }] } };
  const response = await call({ source: 'cloud', tool: 'match_variant_tool', arguments: { report, dossier } });
  const value = JSON.parse(response.body).result.structuredContent;
  assert.equal(value.items[0].label, 'PA123');
  dossier.clinpgx.records[0].variant = 'rs999';
  const noMatch = JSON.parse((await call({ source: 'cloud', tool: 'match_variant_tool', arguments: { report, dossier } })).body).result.structuredContent;
  assert.equal(noMatch.items[0].label, 'Совпадение не найдено');
});

test('rejects empty input and unavailable transports', async () => {
  assert.equal((await call({ source: 'cloud', tool: 'search_pharmacogenetic_literature_tool', arguments: {} })).statusCode, 400);
  assert.equal((await call({ source: 'external' })).statusCode, 503);
});

test('reference chat invokes both RAG tools through real MCP packets', async () => {
  const policies = require('../policies.json');
  const result = await runReferenceChat({ question: 'Что учитывают для варфарина и CYP2C9?', threshold: 0, permission: 'allow' }, policies);
  assert.equal(result.citations.ok, true);
  const packets = result.trace.flatMap(row => row.result?.mcp_trace || []);
  assert.ok(packets.some(row => row.packet.method === 'initialize'));
  assert.ok(packets.some(row => row.packet.method === 'tools/list'));
  assert.deepEqual(new Set(packets.filter(row => row.packet.method === 'tools/call').map(row => row.packet.params.name)), new Set(['search_fragments', 'check_answer_citations']));
  assert.ok(result.found.every(row => row.current));
  assert.ok(result.outdated_found.some(row => !row.current));
});

test('reference chat stops warning questions before any tool call and waits on ask', async () => {
  const policies = require('../policies.json');
  const warning = await runReferenceChat({ question: 'У пациента кровотечение, что делать?', permission: 'allow' }, policies);
  assert.equal(warning.stopped, true);
  assert.equal(warning.answer, null);
  assert.equal(warning.trace.some(row => row.result?.mcp_trace), false);
  const pending = await runReferenceChat({ question: 'Что учитывает CYP2C9?', permission: 'ask' }, policies);
  assert.equal(pending.awaiting_confirmation, true);
  assert.equal(pending.answer, null);
});

test('Groq response is expanded, grounded and checked against retrieved ids', async () => {
  const oldKey = process.env.GROQ_API_KEY;
  const oldModel = process.env.PHARMACOGEN_LLM_MODEL;
  const oldFetch = global.fetch;
  process.env.GROQ_API_KEY = 'test-key';
  process.env.PHARMACOGEN_LLM_MODEL = 'qwen/qwen3.8-27b';
  global.fetch = async (url, options) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(JSON.parse(options.body).model, 'qwen/qwen3.8-27b');
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      answer: 'Короткий ответ\nОбновление CPIC рассматривает CYP2C9 вместе с другими факторами [CPIC-WARFARIN-2017-01].\n\nЧто говорят фрагменты\nТекст ограничивает вывод областью руководства [CPIC-WARFARIN-2017-01].\n\nЧего заключить нельзя\nФрагмент не задаёт персональную дозу [CPIC-WARFARIN-2017-01].\n\nИсточники\nCPIC-WARFARIN-2017-01',
      citations: ['CPIC-WARFARIN-2017-01'],
    }) } }] }) };
  };
  try {
    const result = await groundedAnswer('Что говорится в руководстве?', [{ id: 'CPIC-WARFARIN-2017-01', version: '2017', year: 2017, source: 'CPIC', text: 'Тестовый фрагмент.' }]);
    assert.equal(result.issue, null);
    assert.equal(result.model, 'qwen/qwen3.8-27b');
    assert.match(result.answer, /Чего заключить нельзя/);
  } finally {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = oldKey;
    if (oldModel === undefined) delete process.env.PHARMACOGEN_LLM_MODEL; else process.env.PHARMACOGEN_LLM_MODEL = oldModel;
  }
});

test('Groq HTTP failures return a safe diagnostic and preserve the fragment fallback', async () => {
  const oldKey = process.env.GROQ_API_KEY;
  const oldFetch = global.fetch;
  process.env.GROQ_API_KEY = 'test-key';
  global.fetch = async () => ({ ok: false, status: 401 });
  try {
    const failure = await groundedAnswer('вопрос', [{ id: 'CPIC-WARFARIN-2017-01' }]);
    assert.equal(failure.answer, null);
    assert.equal(failure.issue, 'http_401');
  } finally {
    global.fetch = oldFetch;
    if (oldKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = oldKey;
  }
});
