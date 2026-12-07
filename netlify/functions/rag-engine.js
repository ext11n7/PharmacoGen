const crypto = require('node:crypto');

const documents = [require('../../knowledge_base/cpic_warfarin_2017.json'), require('../../knowledge_base/cpic_warfarin_2011.json')];
const CORPUS = documents.flatMap(document => document.text.split(/\n\s*\n/).filter(Boolean).map((text, index) => ({
  id: `${document.document_id}-${String(index + 1).padStart(2, '0')}`, source: document.source,
  version: document.version, year: document.year, current: document.current, url: document.url, text: text.trim(),
})));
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

function search(query, topK = 3, threshold = 0.12) {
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
  return { query, found: vectorFound.length ? vectorFound : fallback, vector_found: vectorFound, candidates: ranked.slice(0, topK), outdated_found: ranked.filter(item => !item.current), source_fallback: fallback };
}

function checkCitations(answer, found) {
  const cited = [...new Set(String(answer).match(/\b[A-Z][A-Z0-9-]{6,}\b/g) || [])];
  const allowed = new Set(found.map(item => item.id));
  const unknown = cited.filter(id => !allowed.has(id));
  return { ok: found.length > 0 && cited.some(id => allowed.has(id)) && unknown.length === 0, cited: cited.filter(id => allowed.has(id)), unknown, required: found.map(item => item.id) };
}

module.exports = { CORPUS, search, sourceSearch, checkCitations };
