const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
const SKILLS = path.join(ROOT, 'skills');
const registry = require('../../harness_registry.json');
const policies = require('../../policies.json');

function getCatalog() {
  return fs.readdirSync(SKILLS, { withFileTypes: true }).filter(entry => entry.isDirectory()).sort((a, b) => a.name.localeCompare(b.name)).flatMap(entry => {
    const folder = path.join(SKILLS, entry.name), skillPath = path.join(folder, 'SKILL.md');
    if (!fs.existsSync(skillPath)) return [];
    const text = fs.readFileSync(skillPath, 'utf8');
    const name = text.match(/^name:\s*(.+)$/m)?.[1]?.trim() || entry.name;
    const description = text.match(/^description:\s*(.+)$/m)?.[1]?.trim() || '';
    const scriptsPath = path.join(folder, 'scripts');
    const scripts = fs.existsSync(scriptsPath) ? fs.readdirSync(scriptsPath).filter(file => file.endsWith('.cjs')).sort() : [];
    return [{ name, description, scripts }];
  });
}

function safeTrace(value, key = '') {
  if (Array.isArray(value)) return value.map(item => safeTrace(item, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, safeTrace(item, name)]));
  if (typeof value !== 'string' || ['id', 'version', 'source'].includes(key)) return value;
  return value.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[почта скрыта]')
    .replace(/(?<!\w)\+?\d[\d ()-]{8,}\d(?!\w)/g, '[контакт скрыт]')
    .replace(/\b\d{6,}\b/g, '[идентификатор скрыт]');
}

function validate(tool, args) {
  const definition = registry.tools.find(item => item.name === tool);
  if (!definition) throw new Error('Неизвестный инструмент отклонён реестром harness.');
  const schema = definition.inputSchema;
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => !Object.hasOwn(schema.properties, key))) throw new Error('Параметры не соответствуют строгой схеме инструмента.');
  for (const key of schema.required || []) if (!Object.hasOwn(args, key)) throw new Error(`Не заполнен обязательный параметр: ${key}`);
  for (const [key, value] of Object.entries(args)) {
    const field = schema.properties[key];
    if (field.type === 'string' && (typeof value !== 'string' || value.length > (field.maxLength || 20000))) throw new Error(`Поле ${key} не соответствует схеме.`);
    if (field.type === 'integer' && (!Number.isInteger(value) || typeof value === 'boolean')) throw new Error(`Поле ${key} должно быть целым числом.`);
    if (field.type === 'array' && (!Array.isArray(value) || value.length > (field.maxItems || 20) || value.some(item => typeof item !== 'string' || item.length > 2000))) throw new Error(`Поле ${key} не соответствует схеме списка.`);
    if (field.enum && !field.enum.includes(value)) throw new Error(`Недопустимое значение поля ${key}.`);
  }
  return definition;
}

function invoke(tool, args, confirmed) {
  const definition = validate(tool, args);
  const permission = policies[`harness.${tool}`] || 'deny';
  let result, stopReason = null, awaiting = false;
  if (permission === 'deny') { stopReason = 'Инструмент запрещён политикой доступа.'; }
  else if (permission === 'ask' && !confirmed) { stopReason = 'Нужно подтверждение человека перед запуском инструмента.'; awaiting = true; }
  else if (tool === 'scan') result = { count: getCatalog().length, skills: getCatalog().map(item => ({ name: item.name, has_description: !!item.description, scripts: item.scripts })) };
  else if (tool === 'catalog') result = getCatalog();
  else if (tool === 'read_skill') {
    const skill = getCatalog().find(item => item.name === args.skill);
    if (!skill) throw new Error('Неизвестный skill.');
    const text = fs.readFileSync(path.join(SKILLS, args.skill, 'SKILL.md'), 'utf8');
    const body = text.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '').trim();
    const heading = body.match(/^#\s+(.+)$/m)?.[1] || args.skill;
    result = args.level === 2
      ? { skill: args.skill, level: args.level, title: heading, content: body }
      : { skill: args.skill, level: args.level, title: heading, content: skill.description };
  } else if (tool === 'run_script') {
    const skill = getCatalog().find(item => item.name === args.skill);
    if (!skill || !skill.scripts.includes(args.script)) throw new Error('Разрешены только скрипты из scripts выбранного skill.');
    const allowed = path.resolve(SKILLS, args.skill, 'scripts'), target = path.resolve(allowed, args.script);
    if (!target.startsWith(`${allowed}${path.sep}`) || !fs.statSync(target).isFile()) throw new Error('Путь скрипта вне разрешённого каталога.');
    const run = spawnSync(process.execPath, [target, ...(args.args || [])], { cwd: ROOT, input: args.input || '', encoding: 'utf8', timeout: 15000, maxBuffer: 25000 });
    if (run.error) throw new Error(run.error.code === 'ETIMEDOUT' ? 'Скрипт превысил лимит времени 15 секунд.' : 'Не удалось запустить скрипт.');
    if (run.status !== 0) throw new Error((run.stderr || 'Скрипт завершился с ошибкой.').slice(-2000));
    result = { stdout: run.stdout.slice(0, 20000) };
  }
  const line = { step: 1, tool, arguments: safeTrace(args), result: safeTrace(result || { stopped: true, awaiting_confirmation: awaiting, stop_reason: stopReason }), stop_reason: stopReason && safeTrace(stopReason) };
  return { stopped: !!stopReason, awaiting_confirmation: awaiting, ...(stopReason ? { stop_reason: stopReason } : { result }), trace_jsonl: JSON.stringify(line) };
}

exports.handler = async event => {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
  try {
    if (event.httpMethod === 'GET') return { statusCode: 200, headers, body: JSON.stringify({ catalog: getCatalog(), scan: { count: getCatalog().length } }) };
    if (event.httpMethod !== 'POST') return { statusCode: 405, headers, body: JSON.stringify({ error: 'Метод не поддерживается.' }) };
    const payload = JSON.parse(event.body || '{}');
    const output = invoke(payload.tool, payload.arguments || {}, payload.confirmed === true);
    return { statusCode: 200, headers, body: JSON.stringify(output) };
  } catch (error) {
    return { statusCode: 400, headers, body: JSON.stringify({ error: error.message || 'Ошибка инструмента.' }) };
  }
};
