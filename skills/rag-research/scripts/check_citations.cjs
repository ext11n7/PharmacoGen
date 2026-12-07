const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const { checkCitations } = require(path.join(root, 'netlify/functions/rag-engine'));
const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
if (!payload || typeof payload.answer !== 'string' || !Array.isArray(payload.found)) throw new Error('Ожидается JSON с answer и found');
process.stdout.write(`${JSON.stringify(checkCitations(payload.answer, payload.found), null, 2)}\n`);
