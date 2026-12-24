import { internationalPhone } from './brevo.js';

const BASE_ID = 'appNbwmEyVQsXA25U';
const TABLE_ID = 'tbl2K2rz483T9kP6X';
export const PARTICIPANT_FIELDS = {
  name: 'fldeHGh6cMlasdzNV', email: 'fldboihCUNCDVAezp', date: 'fldCYyviOGOlTtHvk',
  status: 'fldcyDW1A2hvG4Upa', score: 'fldNYHobfZIXHwWwO', level: 'fldxcPfKIi8ElX2a7',
  contest: 'fldedVpop9MZR0XL0', mistakes: 'fldzHr4TbwOiGLtQd', details: 'fldQ2bbMbsONrP0aX',
  attempt: 'fld5gEhXDbwEhYozH', count: 'fldY4GqeVy7Yg4TSs', change: 'fldlhvDZ7R4MMasps',
  suppress: 'fld4tmRydS3AlQn29', sent: 'fldJZxDLlQIduyimR',
  track: 'fldsHwEPGpZhfC2f7', accountantsScore: 'fldnC2x6Dry0EJavV', accountantsTotal: 'fld7VqTR2ZEX2UW0C',
  phone: 'fldePwYSwJg4PcVLi', professionalOulpans: 'fldak3FiX12utri2J',
};
export const PROFESSIONAL_OULPANS = {
  medical: 'Médical',
  experts_comptables: 'Experts-comptables',
  audioprothesistes: 'Audioprothésistes',
  ingenieurs: 'Ingénieurs',
  non_merci: 'Non merci',
};
const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';

export function normalizeMistakes(value) {
  if (value == null) return null; // An older browser does not know the errors: keep them unknown.
  if (!Array.isArray(value) || value.length > 150) throw new Error('Invalid mistakes');
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)
      || typeof item.question !== 'string' || typeof item.answer !== 'string' || typeof item.expected !== 'string') {
      throw new Error('Invalid mistake');
    }
    return {
      question_id: clean(item.question_id, 100), question: clean(item.question, 4000),
      answer: clean(item.answer, 2000), expected: clean(item.expected, 2000), skipped: item.skipped === true,
    };
  });
}

export function participantFields(payload, started = false) {
  const f = PARTICIPANT_FIELDS;
  const fields = {
    [f.name]: `${payload.prenom} ${payload.nom}`.trim(), [f.email]: payload.email,
    [f.date]: payload.date_test, [f.status]: started ? 'Commencé' : 'Terminé',
    [f.contest]: payload.jeu_concours_hanouka === true,
  };
  if (payload.parcours === 'experts-comptables') fields[f.track] = 'Experts-comptables';
  if (payload.parcours === 'general') fields[f.track] = 'Général';
  const phone = internationalPhone(payload.telephone);
  if (phone) fields[f.phone] = phone;
  if (started && payload.preselection_oulpan) {
    fields[f.professionalOulpans] = [PROFESSIONAL_OULPANS[payload.preselection_oulpan]];
  }
  if (!started) {
    fields[f.score] = payload.score;
    fields[f.level] = String(payload.niveau_lavi);
    if (Array.isArray(payload.oulpans_professionnels)) {
      fields[f.professionalOulpans] = payload.oulpans_professionnels.map(code => PROFESSIONAL_OULPANS[code]);
    }
    if (Array.isArray(payload.erreurs)) {
      fields[f.mistakes] = payload.erreurs.length;
      fields[f.details] = (payload.erreurs.length ? payload.erreurs.map((item, i) =>
        `${i + 1}. ${item.question}${item.question_id ? ` [${item.question_id}]` : ''}\nRéponse donnée : ${item.skipped ? 'Question passée' : item.answer}\nBonne réponse : ${item.expected}`
      ).join('\n\n') : 'Aucune faute.').slice(0, 95000);
    }
  }
  return fields;
}

async function recordSync(db, payload, fields, result) {
  if (!db) return;
  try {
    await db.prepare(`CREATE TABLE IF NOT EXISTS airtable_sync (
      participation_id TEXT PRIMARY KEY, email TEXT NOT NULL, fields_json TEXT NOT NULL,
      status TEXT NOT NULL, http_status INTEGER, record_id TEXT, updated_at TEXT NOT NULL
    )`).run();
    await db.prepare(`INSERT INTO airtable_sync
      (participation_id, email, fields_json, status, http_status, record_id, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(participation_id) DO UPDATE SET fields_json = excluded.fields_json, status = excluded.status,
        http_status = excluded.http_status, record_id = excluded.record_id, updated_at = excluded.updated_at`)
      .bind(payload.participation_id, payload.email, JSON.stringify(fields), result.status,
        result.httpStatus ?? null, result.recordId ?? null, new Date().toISOString()).run();
  } catch { console.error('Unable to record Airtable sync status in D1'); }
}

export function validAttemptId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}

const endpoint = `https://api.airtable.com/v0/${BASE_ID}/${TABLE_ID}`;
export { endpoint as PARTICIPANT_ENDPOINT };
const f = PARTICIPANT_FIELDS;

async function history(call, email, id) {
  const query = new URL(endpoint);
  const escaped = email.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  query.searchParams.set('filterByFormula', `OR(LOWER(TRIM({E-mail}))='${escaped}',{ID tentative}='${id}')`);
  query.searchParams.set('returnFieldsByFieldId', 'true');
  for (const key of ['email', 'date', 'status', 'level', 'attempt', 'count', 'suppress', 'sent']) {
    query.searchParams.append('fields[]', f[key]);
  }
  const records = [];
  const offsets = new Set();
  let page;
  do {
    if (page) {
      if (typeof page.offset !== 'string' || offsets.has(page.offset)) throw new Error('Invalid history offset');
      offsets.add(page.offset);
      query.searchParams.set('offset', page.offset);
    }
    page = await call(query);
    if (!Array.isArray(page.records)) throw new Error('Invalid history');
    for (const row of page.records) {
      if (!row.id || row.fields?.[f.email]?.trim().toLowerCase() !== email) throw new Error('Unrelated attempt');
      records.push(row);
    }
  } while (page.offset);
  const time = row => Date.parse(row.fields[f.date] || row.createdTime) || 0;
  return records.sort((a, b) => time(b) - time(a) || (Date.parse(b.createdTime) - Date.parse(a.createdTime)));
}

async function saveAttempt(call, fields, started, legacy) {
  const rows = await history(call, fields[f.email], fields[f.attempt]);
  const matches = rows.filter(row => row.fields[f.attempt] === fields[f.attempt]);
  if (matches.length > 1) throw new Error('Ambiguous attempt');
  let current = matches[0];
  // An old open tab has no UUID. Only attach it to a recent, unfinished legacy intake.
  if (!current && legacy && !started) {
    current = rows.find(row => row.fields[f.status] === 'Commencé'
      && (!row.fields[f.attempt] || row.fields[f.attempt].startsWith('legacy-'))
      && Date.now() - Date.parse(row.createdTime) < 86400000);
    if (current?.fields[f.attempt]) fields[f.attempt] = current.fields[f.attempt];
  }
  if (current && (started || current.fields[f.status] === 'Terminé' || current.fields[f.level])) {
    if (current.fields[f.level] && current.fields[f.status] === 'Commencé') {
      await call(endpoint, { records: [{ id: current.id, fields: { [f.status]: 'Terminé' } }] });
    }
    return { status: 'accepted', recordId: current.id, replayed: true };
  }

  const other = rows.filter(row => row !== current);
  const last = other.find(row => row.fields[f.status] === 'Terminé');
  fields[f.count] = current?.fields[f.count] || other.reduce((n, row) => Math.max(n, row.fields[f.count] || 0), other.length) + 1;
  if (!started) {
    const previous = last?.fields[f.level]?.trim();
    if (previous && Number.isFinite(Number(previous))) fields[f.change] = Number(fields[f.level]) - Number(previous);
  } else if (last || other.some(row => row.fields[f.sent])) {
    fields[f.suppress] = true;
  }

  // An existing attempt is always addressed by its own server-side record ID.
  // Concurrent creations merge only on the UUID and the normalized email together.
  const body = current ? { records: [{ id: current.id, fields }] } : {
    performUpsert: { fieldsToMergeOn: [f.attempt, f.email] }, records: [{ fields }],
  };
  const saved = await call(endpoint, body);
  const record = saved.records?.[0];
  if (!record?.id || (current && record.id !== current.id)) throw new Error('Missing record receipt');
  // A slow intake may have raced a completed result after a lost response.
  if (started && (record.fields?.[f.level] || record.fields?.['Niveau obtenu'])
    && (record.fields[f.status] || record.fields.Statut) === 'Commencé') {
    await call(endpoint, { records: [{ id: record.id, fields: { [f.status]: 'Terminé' } }] });
  }
  // The abandonment automation should see at most one pending test per address.
  const pending = other.filter(({ fields: prior }) => prior[f.status] === 'Commencé' && !prior[f.suppress] && !prior[f.sent]);
  while (pending.length) {
    await call(endpoint, { records: pending.splice(0, 10).map(({ id }) => ({ id, fields: { [f.suppress]: true } })) });
  }
  return { status: 'accepted', recordId: record.id };
}

export async function syncAirtableParticipant(env, payload, db, { started = false, attemptId } = {}) {
  if (env.AIRTABLE_PARTICIPANTS_ENABLED !== 'true') return { status: 'disabled' };
  const fields = participantFields(payload, started);
  if (attemptId !== undefined && !validAttemptId(attemptId)) return { status: 'failed' };
  fields[f.attempt] = attemptId ?? `legacy-${crypto.randomUUID()}`;
  let result;
  if (!env.AIRTABLE_TOKEN) result = { status: 'not_configured' };
  else {
    await recordSync(db, payload, fields, { status: 'pending' });
    try {
      const headers = { Authorization: `Bearer ${env.AIRTABLE_TOKEN}`, 'Content-Type': 'application/json' };
      const signal = AbortSignal.timeout(8000);
      const call = async (url, body) => {
        const response = await fetch(url, { headers, signal, redirect: 'manual',
          ...(body ? { method: 'PATCH', body: JSON.stringify(body) } : {}) });
        if (!response.ok) throw { httpStatus: response.status };
        return response.json();
      };
      result = { ...await saveAttempt(call, fields, started, attemptId === undefined), httpStatus: 200 };
    } catch (error) {
      result = { status: 'failed', ...(Number.isInteger(error?.httpStatus) ? { httpStatus: error.httpStatus } : {}) };
      // Never log the token, email, answers or API error body.
      console.error('Unable to sync Airtable participant', result.httpStatus || 'network');
    }
  }
  await recordSync(db, payload, fields, result);
  return result;
}
