import { internalLocationHtml, locationFromRequest } from '../../lib/location.js';
import { claimResult, markNotification, saveParticipation } from '../../lib/participations.js';
import { internationalPhone, syncBrevoContact } from '../../lib/brevo.js';
import { normalizeMistakes, PROFESSIONAL_OULPANS, syncAirtableParticipant, validAttemptId } from '../../lib/airtable-participants.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  },
});

const clean = (value, maxLength = 200) => String(value ?? '').trim().slice(0, maxLength);

function validProfessionalChoices(choices) {
  return Array.isArray(choices) && choices.length > 0 && choices.length <= Object.keys(PROFESSIONAL_OULPANS).length
    && choices.every(choice => typeof choice === 'string' && Object.hasOwn(PROFESSIONAL_OULPANS, choice))
    && new Set(choices).size === choices.length
    && (choices.length === 1 || !choices.includes('non_merci'));
}

export async function onRequestPost({ request, env }) {
  let input;
  try {
    input = await request.json();
  } catch {
    return json({ ok: false, error: 'Corps JSON invalide' }, 400);
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return json({ ok: false, error: 'Corps JSON invalide' }, 400);
  }

  if (input.submission_id !== undefined && !validAttemptId(input.submission_id)) {
    return json({ ok: false, error: 'Identifiant de passage invalide.' }, 400);
  }
  const payload = {
    prenom: clean(input.prenom, 80),
    nom: clean(input.nom, 80),
    email: clean(input.email, 160).toLowerCase(),
    telephone: internationalPhone(input.telephone),
    jeu_concours_hanouka: input.jeu_concours_hanouka === true,
    niveau_lavi: Number(input.niveau_lavi),
    score: Number(input.score),
    points_possibles: Number(input.points_possibles),
    questions_evaluees: Number(input.questions_evaluees),
    raison_fin: clean(input.raison_fin, 40),
    date_test: new Date().toISOString(),
    source: 'Test Hébreu Lavi',
  };

  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email);
  const validNumbers = [payload.niveau_lavi, payload.score, payload.points_possibles, payload.questions_evaluees]
    .every(Number.isFinite);
  if (!payload.telephone) {
    return json({ ok: false, error: 'Numéro de téléphone international requis, par exemple +33612345678.' }, 400);
  }
  if (!payload.prenom || !payload.nom || !validEmail || !payload.telephone || !validNumbers) {
    return json({ ok: false, error: 'Données manquantes ou invalides' }, 400);
  }

  if (input.format_cours != null && input.format_cours !== '') {
    if (!['presentiel', 'distanciel'].includes(input.format_cours)) return json({ ok: false, error: 'Préférence de cours invalide.' }, 400);
    payload.format_cours = input.format_cours;
  }
  const choices = input.oulpans_professionnels;
  if (choices !== undefined && !validProfessionalChoices(choices)) {
    return json({ ok: false, error: 'Choix d’oulpan professionnel invalide.' }, 400);
  }

  payload.participation_id = crypto.randomUUID();
  let erreurs;
  try { erreurs = normalizeMistakes(input.erreurs); }
  catch { return json({ ok: false, error: 'Détail des fautes invalide.' }, 400); }
  payload.location = locationFromRequest(request);
  // This additional field is mapped only in Make's internal notification.
  payload.internal_location_html = internalLocationHtml(payload.location);
  // The client UUID is an idempotency key, never the ID of an internal participation.
  const prior = await claimResult(env.QUIZ_DB, input.submission_id, payload);
  if (prior === 'failed') return json({ ok: false, error: 'Transmission refusée' }, 502);
  if (prior) return json({ ok: true }, prior === 'pending' ? 202 : 200);
  const saved = await saveParticipation(env.QUIZ_DB, payload);
  const mark = status => saved ? markNotification(env.QUIZ_DB, payload.participation_id, status) : Promise.resolve();

  // Independent delivery: Brevo still receives the result when Make is unavailable.
  // Awaited before returning so Pages does not discard an unfinished request.
  const airtableSync = syncAirtableParticipant(env, { ...payload, erreurs, oulpans_professionnels: choices, parcours: input.parcours },
    env.QUIZ_DB, { attemptId: input.submission_id });
  // A prior delivery may have happened during a D1 outage, before we had a receipt.
  if (input.submission_id && (await airtableSync).replayed) {
    await mark('duplicate');
    return json({ ok: true });
  }
  const brevoSync = syncBrevoContact(env, payload, saved ? env.QUIZ_DB : undefined);
  try {
    return await sendToMake(env, payload, mark);
  } finally {
    await Promise.all([brevoSync, airtableSync]);
  }
}

async function sendToMake(env, payload, mark) {

  if (!env.MAKE_WEBHOOK_URL) {
    console.error('MAKE_WEBHOOK_URL is not configured');
    await mark('failed');
    return json({ ok: false, error: 'Configuration incomplète' }, 503);
  }

  try {
    const response = await fetch(env.MAKE_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      console.error(`Make webhook returned ${response.status}`);
      await mark('failed');
      return json({ ok: false, error: 'Transmission refusée' }, 502);
    }
    await mark('accepted');
    return json({ ok: true });
  } catch (error) {
    console.error('Unable to reach Make webhook');
    await mark('failed');
    return json({ ok: false, error: 'Service indisponible' }, 502);
  }
}

export function onRequestGet() {
  return json({ ok: false, error: 'Méthode non autorisée' }, 405);
}
