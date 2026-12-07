const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { ListToolsRequestSchema, CallToolRequestSchema } = require('@modelcontextprotocol/sdk/types.js');
const registry = require('../../mcp_registry.json');
const { search, checkCitations } = require('./rag-engine');

async function callRagTool(name, args) {
  const declaration = registry.tools.find(tool => tool.name === name);
  if (!declaration) throw new Error('Неизвестный инструмент отклонён реестром MCP.');
  const trace = [];
  const server = new Server({ name: 'pharmacogen-rag', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: registry.tools }));
  server.setRequestHandler(CallToolRequestSchema, async request => {
    const payload = request.params.arguments || {};
    let value;
    if (request.params.name === 'search_fragments') {
      if (typeof payload.query !== 'string' || payload.query.trim().length < 2 || Object.keys(payload).some(key => !['query', 'top_k', 'threshold'].includes(key))) throw new Error('Параметры поиска не прошли проверку схемы.');
      value = search(payload.query, payload.top_k ?? 3, payload.threshold ?? 0.12);
    } else if (request.params.name === 'check_answer_citations') {
      if (typeof payload.answer !== 'string' || !Array.isArray(payload.fragment_ids) || Object.keys(payload).some(key => !['answer', 'fragment_ids'].includes(key))) throw new Error('Параметры проверки ссылок не прошли проверку схемы.');
      value = checkCitations(payload.answer, payload.fragment_ids.map(id => ({ id })));
    } else throw new Error('Неизвестный инструмент отклонён сервером.');
    return { content: [{ type: 'text', text: JSON.stringify(value) }], structuredContent: value };
  });
  const client = new Client({ name: 'pharmacogen-harness', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  for (const [transport, direction] of [[clientTransport, 'request'], [serverTransport, 'response']]) {
    const sendMessage = transport.send.bind(transport);
    transport.send = async (message, options) => { trace.push({ direction, packet: message }); return sendMessage(message, options); };
  }
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    await client.listTools();
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(result.content?.[0]?.text || 'MCP-инструмент вернул ошибку.');
    const output = result.structuredContent || JSON.parse(result.content?.[0]?.text || 'null');
    return { result: output, trace };
  } finally {
    await client.close();
    await server.close();
  }
}

module.exports = { callRagTool };
