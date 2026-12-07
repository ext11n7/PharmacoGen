const test = require('node:test');
const assert = require('node:assert/strict');
const endpoint = require('../netlify/functions/reference-skills');

test('Netlify exposes both skills and deterministic scripts', async () => {
  const response = await endpoint.handler({ httpMethod: 'GET' });
  const body = JSON.parse(response.body);
  assert.equal(body.catalog.length, 2);
  assert.ok(body.catalog.every(skill => skill.scripts.length > 0));
});

test('Netlify read_skill returns readable levels without YAML metadata', async () => {
  for (const [level, expected] of [[1, 'Use when answering'], [2, '## Steps']]) {
    const response = await endpoint.handler({ httpMethod: 'POST', body: JSON.stringify({
      tool: 'read_skill', arguments: { skill: 'rag-research', level },
    }) });
    const body = JSON.parse(response.body);
    assert.equal(response.statusCode, 200);
    assert.equal(body.result.title, 'RAG research');
    assert.match(body.result.content, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.doesNotMatch(body.result.content, /^---/);
  }
});

test('Netlify skill handler runs the RAG search script and returns trace', async () => {
  const response = await endpoint.handler({ httpMethod: 'POST', body: JSON.stringify({
    tool: 'run_script', arguments: { skill: 'rag-research', script: 'search_fragments.cjs', args: ['warfarin', 'CYP2C9'] },
  }) });
  assert.equal(response.statusCode, 200);
  const body = JSON.parse(response.body);
  assert.match(body.result.stdout, /CPIC-WARFARIN-2017/);
  assert.equal(JSON.parse(body.trace_jsonl).tool, 'run_script');
});

test('Netlify runner rejects unknown tools and script path traversal', async () => {
  const unknown = await endpoint.handler({ httpMethod: 'POST', body: JSON.stringify({ tool: 'shell', arguments: {} }) });
  assert.equal(unknown.statusCode, 400);
  const traversal = await endpoint.handler({ httpMethod: 'POST', body: JSON.stringify({ tool: 'run_script', arguments: { skill: 'rag-research', script: '../SKILL.md' } }) });
  assert.equal(traversal.statusCode, 400);
});

test('Netlify citation script validates returned fragment ids', async () => {
  const response = await endpoint.handler({ httpMethod: 'POST', body: JSON.stringify({
    tool: 'run_script', arguments: { skill: 'rag-research', script: 'check_citations.cjs', input: JSON.stringify({ answer: 'Evidence CPIC-WARFARIN-2017-01', found: [{ id: 'CPIC-WARFARIN-2017-01' }] }) },
  }) });
  assert.equal(response.statusCode, 200);
  assert.match(JSON.parse(response.body).result.stdout, /"ok": true/);
});
