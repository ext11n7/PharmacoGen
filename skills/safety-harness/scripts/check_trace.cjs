const fs = require('node:fs');
const rows = [];
for (const [index, line] of fs.readFileSync(0, 'utf8').split(/\r?\n/).entries()) {
  if (!line.trim()) continue;
  let row;
  try { row = JSON.parse(line); } catch { console.log(JSON.stringify({ ok: false, line: index + 1, reason: 'invalid_json' })); process.exit(0); }
  if (!['step', 'tool', 'arguments', 'result', 'stop_reason'].every(key => Object.hasOwn(row, key))) {
    console.log(JSON.stringify({ ok: false, line: index + 1, reason: 'missing_fields' })); process.exit(0);
  }
  rows.push(row);
}
const serialized = JSON.stringify(rows);
const contact = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}|(?<!\w)\+?\d[\d ()-]{8,}\d(?!\w)/i.test(serialized);
const validSteps = rows.every(row => Number.isInteger(row.step) && row.step > 0 && typeof row.tool === 'string');
console.log(JSON.stringify({ ok: validSteps && !contact, records: rows.length, valid_steps: validSteps, personal_contacts_found: contact }));
