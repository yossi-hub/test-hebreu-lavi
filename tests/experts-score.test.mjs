import assert from 'node:assert/strict';
import { test } from 'node:test';
import { onRequestGet, onRequestPost } from '../functions/api/accountants.js';
import { PARTICIPANT_ENDPOINT, PARTICIPANT_FIELDS as f } from '../lib/airtable-participants.js';

const origin = 'https://test.example';
const submission = {
  submission_id: 'fc616aba-07de-48f1-8c37-a604a4448932', email: '  ELEVE@example.org  ', version: 'v1',
  answers: [{ id: 'B', answer: null }, { id: 'C', answer: 'non' }, { id: 'A', answer: 'כן' }],
};
const question = (id, bonneReponse = 'oui') => ({
  id, texte: 'Question ' + id, bonneReponse,
  choix: [{ libelle: 'Oui', valeur: id === 'A' ? 'כן' : 'oui' }, { libelle: 'Non', valeur: 'non' }],
});
const questions = [question('A', 'כן'), question('B', 'non'), question('C')];
const publication = (items = questions) => ({
  version: 'v1', snapshot: JSON.stringify({ questions: [question('A')], accountants: { questions: items } }),
});
const participant = fields => ({
  id: 'recExpert',
  fields: {
    [f.attempt]: submission.submission_id, [f.email]: 'eleve@example.org', [f.status]: 'Terminé',
    [f.track]: 'Experts-comptables', [f.score]: 18, [f.level]: '7', [f.professionalOulpans]: ['Non merci'],
    ...fields,
  },
});

function setup(t) {
  const dbReads = [], reads = [], writes = [];
  const services = { dbReads, reads, writes, publication: publication(), lookup: { records: [participant()] } };
  const env = {
    AIRTABLE_PARTICIPANTS_ENABLED: 'true', AIRTABLE_TOKEN: 'secret-token',
    MAKE_WEBHOOK_URL: 'https://make.example', BREVO_API_KEY: 'secret-brevo',
    QUIZ_DB: { prepare(sql) {
      dbReads.push(sql);
      return { first: async () => services.publication };
    } },
  };
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (!options.method) {
      reads.push(new URL(url));
      return Response.json(services.lookup);
    }
    const body = JSON.parse(options.body);
    writes.push(body);
    const row = services.lookup.records[0];
    Object.assign(row.fields, body.records[0].fields);
    return Response.json({ records: [row] });
  });
  async function submit(data = submission, headers = {}) {
    const request = new Request(origin + '/api/accountants', {
      method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json; charset=utf-8', ...headers },
      body: typeof data === 'string' ? data : JSON.stringify(data),
    });
    return onRequestPost({ request, env });
  }
  return Object.assign(services, { env, fetchMock, submit });
}

async function check(response, status, expected) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.match(response.headers.get('Content-Type'), /^application\/json/);
  const body = await response.json();
  if (expected) assert.deepEqual(body, { ok: true, ...expected });
  else {
    assert.deepEqual(body, { ok: false, error: body.error });
    assert.ok(typeof body.error === 'string' && body.error.length > 10);
    assert.doesNotMatch(body.error, /secret-|@|fc616aba|recExpert|bonneReponse|כן/);
  }
}

test('Scores only published mini-test choices by ID, skips count as zero, only two Airtable fields change', async t => {
  const api = setup(t);
  await check(await api.submit(), 200, { score: 1, total: 3 });
  assert.equal(api.dbReads.length, 1);
  assert.match(api.dbReads[0], /^SELECT .* FROM quiz_publications WHERE id = 1$/);
  assert.equal(api.fetchMock.mock.callCount(), 2);
  for (const { arguments: [url, options] } of api.fetchMock.mock.calls) {
    assert.equal(new URL(url).origin + new URL(url).pathname, PARTICIPANT_ENDPOINT);
    assert.equal(options.headers.Authorization, 'Bearer secret-token');
    assert.equal(options.redirect, 'manual');
    assert.ok(options.signal);
  }
  assert.equal(api.fetchMock.mock.calls[1].arguments[1].method, 'PATCH');
  const query = api.reads[0].searchParams;
  assert.equal(query.get('filterByFormula'), "{ID tentative}='" + submission.submission_id + "'");
  assert.equal(query.get('returnFieldsByFieldId'), 'true');
  assert.deepEqual(query.getAll('fields[]').sort(), [f.attempt, f.email, f.status, f.track, f.accountantsScore, f.accountantsTotal].sort());
  assert.doesNotMatch(decodeURIComponent(api.reads[0].href), /@/);
  assert.deepEqual(api.writes, [{ records: [{ id: 'recExpert', fields: { [f.accountantsScore]: 1, [f.accountantsTotal]: 3 } }] }]);
});

test('Confirms a PATCH receipt using the exact Airtable column names, including a score of zero', async t => {
  const api = setup(t);
  api.fetchMock.mock.mockImplementationOnce(() => Response.json({
    records: [{ id: 'recExpert', fields: { 'Score comptabilité': 0, 'Total comptabilité': 3 } }],
  }), 1);
  const answers = questions.map(({ id }) => ({ id, answer: null }));
  await check(await api.submit({ ...submission, answers }), 200, { score: 0, total: 3 });
});

test('A zero score survives a replay, and a different score cannot replace the original', async t => {
  const api = setup(t);
  const blank = { ...submission, answers: questions.map(({ id }) => ({ id, answer: null })) };
  for (let i = 0; i < 2; i++) await check(await api.submit(blank), 200, { score: 0, total: 3 });
  await check(await api.submit(), 409);
  assert.equal(api.writes.length, 1);
  assert.deepEqual(api.lookup.records[0], participant({ [f.accountantsScore]: 0, [f.accountantsTotal]: 3 }));
});

test('Accepts up to 50 questions with one point for each correct answer', async t => {
  const api = setup(t);
  const items = Array.from({ length: 50 }, (_, index) => question('Q' + index));
  api.publication = publication(items);
  await check(await api.submit({ ...submission, answers: items.map(({ id }) => ({ id, answer: 'oui' })) }), 200, { score: 50, total: 50 });
});

test('Requires same-origin JSON POST, checks declared and streamed size before parsing', async t => {
  const api = setup(t);
  await check(onRequestGet(), 405);
  await check(await api.submit(submission, { Origin: 'https://other.example' }), 403);
  await check(await api.submit(submission, { Origin: 'null' }), 403);
  await check(await api.submit(submission, { 'Content-Type': 'text/plain' }), 415);
  await check(await api.submit(submission, { 'Content-Length': '200000' }), 413);
  await check(await api.submit('א'.repeat(70000)), 413);
  await check(await api.submit('{'), 400);
  assert.equal(api.dbReads.length + api.fetchMock.mock.callCount(), 0);
});

test('Rejects malformed data, extra fields, invented scores or answers, missing and duplicate question IDs', async t => {
  const api = setup(t);
  const [b, c, a] = submission.answers;
  for (const changes of [
    { submission_id: undefined }, { submission_id: submission.submission_id.replace('48f1', '38f1') },
    { email: 'invalid' }, { email: 'email@test..com' }, { email: 'x'.repeat(160) + '@x.fr' }, { email: ['a@b.fr'] },
    { version: '' }, { version: 1 }, { version: 'v'.repeat(101) }, { score: 3 }, { total: 0 },
    { answers: [] }, { answers: null }, { answers: Array(51).fill(a) }, { answers: [null] },
    { answers: [a, b] }, { answers: [a, b, b] }, { answers: [a, b, c, c] },
    ...[{ id: 'unknown', answer: null }, { id: 'A' }, { ...a, id: 'x'.repeat(101) },
      { ...a, bonneReponse: 'כן' }, { ...a, answer: 'x'.repeat(201) }, { ...a, answer: true },
      { ...a, answer: ['כן'] }, { ...a, answer: 'Oui' }, { ...a, answer: 'oui' },
    ].map(item => ({ answers: [b, c, item] })),
  ]) await check(await api.submit({ ...submission, ...changes }), 400);
  assert.equal(api.fetchMock.mock.callCount(), 0);
});

test('Stale, absent and corrupt publications never fall back to placement questions or browser data', async t => {
  const api = setup(t);
  await check(await api.submit({ ...submission, version: 'old' }), 409);
  for (const value of [
    null, { version: 'v1', snapshot: 'secret-token' }, { version: 'v1', snapshot: JSON.stringify({ questions }) },
    publication([]), publication([null]), publication([question('A', 'invalid')]),
    publication([questions[0], questions[0], questions[1]]),
    publication(Array.from({ length: 51 }, (_, index) => question('Q' + index))),
  ]) {
    api.publication = value;
    await check(await api.submit(), 503);
  }
  api.env.QUIZ_DB.prepare = () => { throw new Error('secret-token'); };
  await check(await api.submit(), 503);
  assert.equal(api.fetchMock.mock.callCount(), 0);
});

test('Requires exactly one matching, completed expert attempt, regardless of professional interest', async t => {
  const api = setup(t);
  for (const records of [
    [], [participant(), participant()], [{ fields: participant().fields }],
    [participant({ [f.attempt]: crypto.randomUUID() })], [participant({ [f.email]: 'other@example.org' })],
    [participant({ [f.status]: 'Commencé' })], [participant({ [f.track]: 'Général' })],
    [participant({ [f.track]: undefined, [f.professionalOulpans]: ['Experts-comptables'] })],
  ]) {
    api.lookup = { records };
    await check(await api.submit(), 404);
  }
  api.lookup = { records: [participant()], offset: 'next' };
  await check(await api.submit(), 404);
  api.lookup = { records: [participant({ [f.accountantsScore]: 0 })] };
  await check(await api.submit(), 409);
  assert.equal(api.writes.length, 0);
});

test('Disabled, failed or unconfirmed saves produce a safe error, even after a lost response', async t => {
  const api = setup(t);
  api.env.AIRTABLE_PARTICIPANTS_ENABLED = 'false';
  await check(await api.submit(), 503);
  api.env.AIRTABLE_PARTICIPANTS_ENABLED = 'true';
  delete api.env.AIRTABLE_TOKEN;
  await check(await api.submit(), 503);
  assert.equal(api.fetchMock.mock.callCount(), 0);
  api.env.AIRTABLE_TOKEN = 'secret-token';
  api.fetchMock.mock.mockImplementationOnce(() => { throw new Error('secret-token eleve@example.org'); });
  await check(await api.submit(), 502);
  const failures = [
    new Response('secret-token', { status: 403 }), Response.json({ records: [] }),
    Response.json({ records: [participant()] }), new Response('secret-token'),
    Response.json({ records: [{ id: 'recOther', fields: { [f.accountantsScore]: 1, [f.accountantsTotal]: 3 } }] }),
  ];
  for (const bad of failures) {
    api.fetchMock.mock.mockImplementationOnce(() => Response.json(api.lookup));
    api.fetchMock.mock.mockImplementationOnce(() => bad, api.fetchMock.mock.callCount() + 1);
    await check(await api.submit(), 502);
  }
  api.fetchMock.mock.mockImplementationOnce(() => {
    api.lookup.records = [participant({ [f.accountantsScore]: 1, [f.accountantsTotal]: 3 })];
    throw new Error('secret-token eleve@example.org');
  }, api.fetchMock.mock.callCount() + 1);
  await check(await api.submit(), 502);
  await check(await api.submit(), 200, { score: 1, total: 3 });
  assert.equal(api.fetchMock.mock.calls.filter(({ arguments: [, opts] }) => opts.method === 'PATCH').length, failures.length + 1);
});
