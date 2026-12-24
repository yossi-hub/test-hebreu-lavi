import { PARTICIPANT_ENDPOINT, PARTICIPANT_FIELDS as f, validAttemptId } from '../../lib/airtable-participants.js';
import { validateAccountantsQuestion } from '../../lib/question-set.js';
import { published } from './question-set.js';

const MAX_BYTES = 128 * 1024;
const MAX_QUESTIONS = 50;
const unavailable = 'Le mini-test de comptabilité est indisponible pour le moment.';
const unsaved = 'Impossible de confirmer l’enregistrement du mini-test. Réessaie dans un instant.';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const error = (status, message) => json({ ok: false, error: message }, status);
const text = (value, limit) => typeof value === 'string' && value.length <= limit && value.trim().length > 0;
const exactFields = (value, names) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));

async function readInput(request) {
  if (Number(request.headers.get('Content-Length')) > MAX_BYTES) throw new RangeError();
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, body = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      throw new RangeError();
    }
    body += decoder.decode(value, { stream: true });
  }
  return JSON.parse(body + decoder.decode());
}

function validInput(input) {
  return exactFields(input, ['submission_id', 'email', 'version', 'answers'])
    && validAttemptId(input.submission_id)
    && text(input.email, 160) && !/[\x00-\x1f\x7f]/.test(input.email)
    && /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(input.email.trim())
    && text(input.version, 100)
    && Array.isArray(input.answers) && input.answers.length >= 1 && input.answers.length <= MAX_QUESTIONS
    && input.answers.every(item => exactFields(item, ['id', 'answer']) && text(item.id, 100)
      && (item.answer === null || text(item.answer, 200)));
}

async function saveScore(env, input, score, total) {
  if (env.AIRTABLE_PARTICIPANTS_ENABLED !== 'true' || !env.AIRTABLE_TOKEN) return error(503, unsaved);
  const options = {
    headers: { Authorization: `Bearer ${env.AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(8000), redirect: 'manual',
  };
  // Only the validated UUID goes in the URL. Check the email and track on the returned row.
  const url = new URL(PARTICIPANT_ENDPOINT);
  url.searchParams.set('filterByFormula', `{ID tentative}='${input.submission_id}'`);
  url.searchParams.set('maxRecords', '2');
  url.searchParams.set('returnFieldsByFieldId', 'true');
  for (const field of [f.attempt, f.email, f.status, f.track, f.accountantsScore, f.accountantsTotal]) {
    url.searchParams.append('fields[]', field);
  }
  const lookup = await fetch(url, options);
  if (!lookup.ok) return error(502, unsaved);
  const { records, offset } = await lookup.json();
  if (!Array.isArray(records)) return error(502, unsaved);
  const row = records[0];
  const fields = row?.fields;
  if (offset || records.length !== 1 || !text(row?.id, 100) || fields?.[f.attempt] !== input.submission_id
    || typeof fields[f.email] !== 'string' || fields[f.email].trim().toLowerCase() !== input.email.trim().toLowerCase()
    || fields[f.status] !== 'Terminé' || fields[f.track] !== 'Experts-comptables') {
    return error(404, 'Bilan Lavi du parcours experts-comptables introuvable. Vérifie que le test de niveau est terminé, puis réessaie.');
  }

  // A retry after a lost response must preserve the first result, including zero.
  const savedScore = fields[f.accountantsScore], savedTotal = fields[f.accountantsTotal];
  if (savedScore != null || savedTotal != null) {
    if (savedScore === score && savedTotal === total) return json({ ok: true, score, total });
    return error(409, 'Un autre résultat est déjà enregistré pour cette tentative.');
  }

  const update = { [f.accountantsScore]: score, [f.accountantsTotal]: total };
  const response = await fetch(PARTICIPANT_ENDPOINT, {
    ...options, method: 'PATCH',
    body: JSON.stringify({ records: [{ id: row.id, fields: update }] }),
  });
  if (!response.ok) return error(502, unsaved);
  const receipt = (await response.json()).records?.[0];
  const confirmed = receipt?.fields;
  if (receipt?.id !== row.id || !confirmed
    || (confirmed[f.accountantsScore] ?? confirmed['Score comptabilité']) !== score
    || (confirmed[f.accountantsTotal] ?? confirmed['Total comptabilité']) !== total) return error(502, unsaved);
  return json({ ok: true, score, total });
}

export async function onRequestPost({ request, env }) {
  if (request.headers.get('Origin') !== new URL(request.url).origin) return error(403, 'Origine non autorisée.');
  if (request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return error(415, 'Une requête JSON est requise.');
  }
  let input;
  try { input = await readInput(request); }
  catch (cause) {
    return cause instanceof RangeError ? error(413, 'Requête trop volumineuse.') : error(400, 'Corps JSON invalide.');
  }
  if (!validInput(input)) return error(400, 'Données du mini-test manquantes ou invalides.');

  let questions;
  try {
    const row = await published(env);
    if (!row) return error(503, unavailable);
    if (row.version !== input.version) return error(409, 'Le mini-test a changé. Recharge la page pour accéder à la nouvelle version.');
    questions = JSON.parse(row.snapshot)?.accountants?.questions;
    if (!Array.isArray(questions) || !questions.length || questions.length > MAX_QUESTIONS
      || questions.some(q => validateAccountantsQuestion(q).length)
      || new Set(questions.map(q => q.id)).size !== questions.length) return error(503, unavailable);
  } catch { return error(503, unavailable); }

  const answers = new Map(input.answers.map(({ id, answer }) => [id, answer]));
  if (answers.size !== questions.length || answers.size !== input.answers.length) {
    return error(400, 'Il faut une réponse par question, même si tu as passé la question.');
  }
  let score = 0;
  for (const question of questions) {
    const answer = answers.get(question.id);
    if (!answers.has(question.id) || (answer !== null && !question.choix.some(choice => choice.valeur === answer))) {
      return error(400, 'Question ou réponse inconnue.');
    }
    if (answer === question.bonneReponse) score += 1;
  }
  try { return await saveScore(env, input, score, questions.length); }
  catch { return error(502, unsaved); }
}

export function onRequestGet() {
  return error(405, 'Méthode non autorisée.');
}
