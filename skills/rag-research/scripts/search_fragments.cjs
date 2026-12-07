const path = require('node:path');
const root = path.resolve(__dirname, '../../..');
const { search } = require(path.join(root, 'netlify/functions/rag-engine'));
const query = process.argv.slice(2).join(' ').trim() || 'warfarin CYP2C9';
process.stdout.write(`${JSON.stringify(search(query), null, 2)}\n`);
