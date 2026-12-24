import { syncAirtableParticipant, validAttemptId } from '../../lib/airtable-participants.js';
import { internationalPhone } from '../../lib/brevo.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});

// Intake capture only: no result email or Brevo contact before the test finishes.
export async function onRequestPost({ request, env }) {
  let input;
  try { input = await request.json(); } catch { return json({ ok: false }, 400); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) return json({ ok: false }, 400);
  const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
  if (input.submission_id !== undefined && !validAttemptId(input.submission_id)) {
    return json({ ok: false, error: 'Identifiant de passage invalide.' }, 400);
  }
  const payload = {
    prenom: clean(input.prenom, 80), nom: clean(input.nom, 80), email: clean(input.email, 160).toLowerCase(),
    telephone: internationalPhone(input.telephone),
    jeu_concours_hanouka: input.jeu_concours_hanouka === true,
    date_test: new Date().toISOString(), participation_id: crypto.randomUUID(),
  };
  payload.parcours = input.parcours;
  if (input.preselection_oulpan === 'experts_comptables') payload.preselection_oulpan = input.preselection_oulpan;
  if (!payload.prenom || !payload.nom || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)
    || !payload.telephone) return json({ ok: false }, 400);
  const result = await syncAirtableParticipant(env, payload, env.QUIZ_DB, { started: true, attemptId: input.submission_id });
  return json({ ok: result.status === 'accepted' || result.status === 'disabled' }, result.status === 'failed' ? 502 : 200);
}

export function onRequestGet() { return json({ ok: false }, 405); }
