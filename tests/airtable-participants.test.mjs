import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { normalizeMistakes, participantFields, PARTICIPANT_FIELDS as f, syncAirtableParticipant } from '../lib/airtable-participants.js';
import { onRequestPost as finish } from '../functions/api/results.js';
import { onRequestPost as start } from '../functions/api/participants.js';
const { createQuizEngine } = createRequire(import.meta.url)('../engine.js');
const payload = {
  prenom:'Test', nom:'Connexion', email:'test@example.com', telephone:'+33612345678',
  participation_id:'test-id', date_test:'2026-11-11T10:00:00Z', jeu_concours_hanouka:true,
  niveau_lavi:3, score:2, points_possibles:3, questions_evaluees:3, raison_fin:'adaptive',
  erreurs:[{question_id:'q1',question:'איך קוראים לך?',answer:'בוקר טוב',expected:'אני דנה',skipped:false}],
};
const env = { AIRTABLE_PARTICIPANTS_ENABLED:'true', AIRTABLE_TOKEN:'test-token', MAKE_WEBHOOK_URL:'https://make.test/webhook' };
const request = body => new Request('https://test.oulpanlavi.com/api/results', {
  method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
});
function database() {
  const sqlite = new DatabaseSync(':memory:');
  return {sqlite,binding:{prepare(sql) { const s=sqlite.prepare(sql); return {
    run:async()=>s.run(), all:async()=>({results:s.all()}), bind:(...values)=>({run:async()=>s.run(...values),first:async()=>s.get(...values)}),
  }; }}};
}

test('The grading engine records readable mistakes, skips and reset for either quiz engine', () => {
  const questions=[{id:'q1',texte:'Question',type:'qcm',points:1,bonneReponse:'yes',choix:[{valeur:'yes',libelle:'Oui hébreu'},{valeur:'no',libelle:'Non hébreu'}]}];
  const quiz=createQuizEngine(questions,{variables:{},blocs:[{id:'b',questions:['q1'],niveau:1}]});
  quiz.submit('no');
  assert.deepEqual(quiz.state.mistakes,[{question_id:'q1',question:'Question',answer:'Non hébreu',expected:'Oui hébreu',skipped:false}]);
  quiz.reset(); assert.deepEqual(quiz.state.mistakes,[]);
  quiz.submit(null); assert.equal(quiz.state.mistakes[0].skipped,true);
  assert.equal(quiz.state.mistakes[0].answer,'Question passée');
  quiz.reset(); quiz.submit('yes'); assert.equal(quiz.state.mistakes.length,0);
});

test('Mistakes preserve Hebrew, reject malformed submissions and do not invent errors for old clients', () => {
  assert.deepEqual(normalizeMistakes(payload.erreurs),payload.erreurs);
  assert.equal(normalizeMistakes(undefined),null);
  for(const value of [{},[null],[{}],Array(151).fill({})]) assert.throws(()=>normalizeMistakes(value));
  const fields=participantFields(payload);
  assert.equal(fields[f.phone],payload.telephone);
  assert.equal(participantFields({...payload,telephone:'0033 6 12 34 56 78'},true)[f.phone],payload.telephone);
  assert.ok(!(f.phone in participantFields({...payload,telephone:undefined})));
  assert.equal(fields[f.contest],true); assert.equal(fields[f.mistakes],1);
  assert.match(fields[f.details],/בוקר טוב/); assert.match(fields[f.details],/אני דנה/);
  assert.equal(fields[f.status],'Terminé');
  const unknown=participantFields({...payload,erreurs:null});
  assert.ok(!(f.mistakes in unknown)); assert.ok(!(f.details in unknown));
  assert.equal(participantFields({...payload,erreurs:[]})[f.mistakes],0);
});

test('Completed tests map professional oulpans to Airtable without changing placement or clearing older results', async t => {
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === env.MAKE_WEBHOOK_URL) return new Response('Accepted');
    if (!options.method) return Response.json({ records: [] });
    assert.equal(url, 'https://api.airtable.com/v0/appNbwmEyVQsXA25U/tbl2K2rz483T9kP6X');
    assert.equal(options.method, 'PATCH');
    writes.push(JSON.parse(options.body).records[0].fields);
    return Response.json({ records: [{ id: 'recTest' }] });
  });
  for (const choices of [['medical', 'experts_comptables', 'audioprothesistes', 'ingenieurs'], ['non_merci'], undefined]) {
    const response = await finish({ request: request({ ...payload, oulpans_professionnels: choices }), env });
    assert.equal(response.status, 200);
  }
  assert.equal(writes.length, 3);
  assert.equal(f.professionalOulpans, 'fldak3FiX12utri2J');
  assert.deepEqual(writes[0][f.professionalOulpans], ['Médical', 'Experts-comptables', 'Audioprothésistes', 'Ingénieurs']);
  assert.deepEqual(writes[1][f.professionalOulpans], ['Non merci']);
  assert.ok(!(f.professionalOulpans in writes[2]));
  for (const fields of writes) {
    assert.equal(fields[f.score], payload.score);
    assert.equal(fields[f.level], String(payload.niveau_lavi));
  }
});

const firstId = 'c0d8c150-62ea-4aa3-9778-feee7d9d4def';
const secondId = 'c0d8c150-62ea-4aa3-9778-feee7d9d4dee';

function mockServices(t, initial = []) {
  const rows = structuredClone(initial);
  const emails = [], contacts = [], writes = [], reads = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === env.MAKE_WEBHOOK_URL) {
      emails.push(JSON.parse(options.body));
      return new Response('Accepted');
    }
    if (url === 'https://api.brevo.com/v3/contacts') {
      contacts.push(JSON.parse(options.body));
      return new Response(null, {status:204});
    }
    assert.equal(options.headers.Authorization, 'Bearer test-token');
    assert.equal(new URL(url).pathname, '/v0/appNbwmEyVQsXA25U/tbl2K2rz483T9kP6X');
    if (!options.method) {
      reads.push(new URL(url).searchParams);
      return Response.json({records: rows});
    }
    assert.equal(options.method, 'PATCH');
    const body = JSON.parse(options.body);
    writes.push(body);
    const records = body.records.map(({id, fields}) => {
      let row;
      if (id) {
        row = rows.find(row => row.id === id);
        assert.ok(row);
      } else {
        assert.deepEqual(body.performUpsert.fieldsToMergeOn, [f.attempt, f.email]);
        row = rows.find(row => row.fields[f.attempt] === fields[f.attempt] && row.fields[f.email] === fields[f.email]);
        if (!row) {
          row = { id: 'recTest' + rows.length, createdTime:new Date().toISOString(), fields:{} };
          rows.push(row);
        }
      }
      Object.assign(row.fields, fields);
      return row;
    });
    return Response.json({records});
  });
  return { rows, emails, contacts, writes, reads };
}

test('Two real attempts, one row per attempt, no duplicate deliveries or downgrade on replay', async t => {
  const db = database(); t.after(() => db.sqlite.close());
  const { rows, contacts, emails, reads } = mockServices(t);
  const live = { ...env, QUIZ_DB: db.binding, BREVO_API_KEY: 'test-key' };
  const submit = async (handler, body) => assert.equal((await handler({ request: request(body), env: live })).status, 200);
  const first = { ...payload, submission_id:firstId, preselection_oulpan:'experts_comptables' };
  await submit(start, first);
  await submit(start, first);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].fields[f.status], 'Commencé');
  assert.equal(rows[0].fields[f.count], 1);
  assert.deepEqual(rows[0].fields[f.professionalOulpans], ['Experts-comptables']);
  assert.ok(!rows[0].fields[f.suppress]);
  assert.equal(contacts.length + emails.length, 0);
  await submit(finish, {...first, oulpans_professionnels:['non_merci']});
  assert.equal(rows[0].fields[f.status], 'Terminé');
  assert.equal(rows[0].fields[f.level], '3');
  assert.equal(rows[0].fields[f.change], undefined);
  assert.deepEqual(rows[0].fields[f.professionalOulpans], ['Non merci']);
  const old = structuredClone(rows[0]);
  const second = { ...payload, email:'TEST@example.com', telephone:'+33712345678', submission_id:secondId, niveau_lavi:5, erreurs:[] };
  await submit(start, second);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].fields[f.count], 2);
  assert.equal(rows[1].fields[f.suppress], true);
  assert.equal(rows[1].fields[f.status], 'Commencé');
  assert.equal(rows[1].fields[f.score], undefined);
  assert.equal(contacts.length, 1);
  await submit(finish, second);
  await submit(start, second);
  await submit(finish, first);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], old);
  assert.equal(rows[1].fields[f.status], 'Terminé');
  assert.equal(rows[1].fields[f.change], 2);
  assert.equal(rows[1].fields[f.mistakes], 0);
  assert.equal(rows[1].fields[f.phone], second.telephone);
  assert.equal(emails.length, 2);
  assert.ok(emails.every(value => !('submission_id' in value)));
  assert.deepEqual(contacts.map(c => c.attributes.NIVEAU_LAVI), [3, 5]);
  assert.ok(contacts.every(c => c.updateEnabled && c.email === payload.email));
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM test_participations').get().n, 2);
  assert.equal(db.sqlite.prepare("SELECT count(*) AS n FROM airtable_sync WHERE status != 'accepted'").get().n, 0);
  assert.ok(reads[0].get('filterByFormula').includes(firstId));
  assert.ok(!reads[0].getAll('fields[]').includes(f.details));
});

test('Latest unfinished intake is eligible once and a completion cancels pending alerts', async t => {
  const { rows } = mockServices(t);
  const intake = attemptId => syncAirtableParticipant(env, payload, null, {started:true, attemptId});
  await intake(firstId);
  await intake(secondId);
  assert.deepEqual(rows.map(row => !!row.fields[f.suppress]), [true, false]);
  await syncAirtableParticipant(env, payload, null, {attemptId:firstId});
  assert.equal(rows[0].fields[f.status], 'Terminé');
  assert.equal(rows[1].fields[f.suppress], true);
  assert.equal(rows[1].fields[f.status], 'Commencé');
});

test('Missed intake, earlier alerts and old completed rows are handled without overwriting history', async t => {
  const prior = [
    {id:'recRecent',fields:{[f.email]:payload.email,[f.date]:'2026-10-10',[f.status]:'Terminé',[f.level]:'5',[f.phone]:'+33700000000'}},
    {id:'recPast',fields:{[f.email]:payload.email,[f.date]:'2026-10-01',[f.status]:'Terminé',[f.level]:'2'}},
    {id:'recSent',fields:{[f.email]:payload.email,[f.date]:'2026-10-11',[f.status]:'Commencé',[f.sent]:true}},
  ];
  const {rows, emails} = mockServices(t, prior);
  for (let i=0; i<2; i++) await finish({request:request({...payload, submission_id:firstId}),env});
  assert.equal(rows.length,4);
  assert.deepEqual(rows.slice(0,3),prior);
  assert.equal(rows[3].fields[f.change], -2);
  assert.equal(rows[3].fields[f.count], 4);
  assert.equal(rows[3].fields[f.status], 'Terminé');
  assert.equal(emails.length, 1);
  await start({request:request(payload),env});
  await finish({request:request(payload),env});
  assert.equal(rows.length,5);
  assert.equal(rows[4].fields[f.change],0);
  assert.equal(rows[4].fields[f.status], 'Terminé');
});

test('Malformed IDs and attempts belonging to another address cannot modify a record', async t => {
  t.mock.method(console,'error',()=>{});
  const {writes,emails,reads} = mockServices(t,[{id:'recSomeone',fields:{[f.email]:'other@example.com',[f.attempt]:firstId}}]);
  for (const submission_id of ['bad', null, [firstId], "abc' OR(1)"]) {
    for(const handler of [start,finish]) assert.equal((await handler({request:request({...payload,submission_id}),env})).status,400);
  }
  assert.equal(reads.length,0);
  assert.equal((await start({request:request({...payload,submission_id:firstId}),env})).status,502);
  assert.equal(emails.length+writes.length,0);
});

test('Intake stores the opt-in but cannot send Make emails or Brevo contacts',async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.match(String(url),/^https:\/\/api.airtable.com\//); calls.push(options);
    return Response.json({records:options.method==='PATCH'?[{id:'recTest'}]:[]});
  });
  assert.equal((await start({request:request({...payload,email:'TEST@example.com',oulpans_professionnels:['medical']}),env})).status,200);
  const fields=JSON.parse(calls[1].body).records[0].fields;
  assert.equal(fields[f.email],'test@example.com'); assert.equal(fields[f.contest],true);
  assert.equal(fields[f.status],'Commencé'); assert.ok(!(f.score in fields));
  assert.ok(!(f.professionalOulpans in fields));
  assert.equal(fields[f.phone],payload.telephone);
  assert.equal((await start({request:request({...payload,email:'invalid'}),env})).status,400);
  assert.equal(calls.length,2);
});

test('Only the experts-comptables intake marker adds a provisional choice, superseded by the final answer', async t => {
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === env.MAKE_WEBHOOK_URL) return new Response('Accepted');
    if (options.method !== 'PATCH') return Response.json({ records: [] });
    writes.push(JSON.parse(options.body).records[0].fields);
    return Response.json({ records: [{ id: 'recTest' }] });
  });
  for (const marker of ['medical', 'non_merci', 'experts-comptables', ['experts_comptables'], 'experts_comptables']) {
    const body = { ...payload, preselection_oulpan: marker, oulpans_professionnels: ['ingenieurs'] };
    assert.equal((await start({ request: request(body), env })).status, 200);
    const fields = writes.at(-1);
    assert.equal(fields[f.status], 'Commencé');
    if (marker === 'experts_comptables') assert.deepEqual(fields[f.professionalOulpans], ['Experts-comptables']);
    else assert.ok(!(f.professionalOulpans in fields));
  }
  const final = { ...payload, preselection_oulpan: 'experts_comptables', oulpans_professionnels: ['non_merci'] };
  assert.equal((await finish({ request: request(final), env })).status, 200);
  assert.equal(writes.at(-1)[f.status], 'Terminé');
  assert.deepEqual(writes.at(-1)[f.professionalOulpans], ['Non merci']);
});

test('Airtable failure preserves the complete data and does not block existing result deliveries',async t=>{
  const db=database();t.after(()=>db.sqlite.close());
  t.mock.method(console,'error',()=>{});
  let make=0,brevo=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(String(url).startsWith('https://api.airtable.com')) return new Response(null,{status:403});
    if(url==='https://make.test/webhook') {make++;assert.ok(!('erreurs' in JSON.parse(options.body)));}
    else { assert.equal(url,'https://api.brevo.com/v3/contacts');brevo++; }
    return new Response(null,{status:204});
  });
  assert.equal((await finish({request:request(payload),env:{...env,QUIZ_DB:db.binding,BREVO_API_KEY:'test-key'}})).status,200);
  assert.equal(make,1);assert.equal(brevo,1);
  const row=db.sqlite.prepare('SELECT * FROM airtable_sync').get();
  assert.equal(row.status,'failed');assert.equal(row.http_status,403);
  assert.equal(JSON.parse(row.fields_json)[f.mistakes],1);
  assert.match(row.fields_json,/אני דנה/);
  assert.equal(db.sqlite.prepare('SELECT count(*) AS n FROM test_participations').get().n,1);
});

test('Airtable still saves when Make fails, malformed errors never reach any service',async t=>{
  t.mock.method(console,'error',()=>{});
  let airtable=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    if(!options.method) return Response.json({records:[]});
    if(String(url).startsWith('https://api.airtable.com')) {airtable++;return Response.json({records:[{id:'recTest'}]});}
    return new Response(null,{status:503});
  });
  assert.equal((await finish({request:request(payload),env})).status,502); assert.equal(airtable,1);
  assert.equal((await finish({request:request({...payload,erreurs:[null]}),env})).status,400);assert.equal(airtable,1);
});

test('Replaying after D1 recovery cannot send an old level to Brevo or email twice', async t => {
  const db = database(); t.after(() => db.sqlite.close());
  const { rows, emails, contacts } = mockServices(t);
  const body = {...payload, submission_id:firstId};
  for (const QUIZ_DB of [undefined, db.binding, db.binding]) {
    const response = await finish({request:request(body), env:{...env,QUIZ_DB,BREVO_API_KEY:'test'}});
    assert.equal(response.status,200);
  }
  assert.equal(rows.length,1);
  assert.equal(emails.length,1);
  assert.equal(contacts.length,1);
  assert.equal(db.sqlite.prepare('SELECT webhook_status FROM test_participations').get().webhook_status, 'duplicate');
});

test('Two concurrent requests for the same result have only one delivery', async t => {
  const db = database(); t.after(() => db.sqlite.close());
  const { rows, emails, contacts } = mockServices(t);
  const submit = () => finish({request:request({...payload,submission_id:firstId}),env:{...env,QUIZ_DB:db.binding,BREVO_API_KEY:'test'}});
  const result = await Promise.all([submit(),submit()]);
  assert.ok(result.every(response => response.ok));
  assert.equal(rows.length,1);
  assert.equal(emails.length,1);
  assert.equal(contacts.length,1);
});

test('Le parcours experts est indépendant des préférences et ne modifie aucun envoi à Brevo ou Make', async t => {
  const { rows, emails, contacts } = mockServices(t);
  const live = { ...env, BREVO_API_KEY:'test-key' };
  const submit = async (handler, body) => assert.equal((await handler({request:request(body),env:live})).status,200);
  for (const [parcours, submission_id, label, interest] of [
    ['experts-comptables', firstId, 'Experts-comptables', 'non_merci'],
    ['general', secondId, 'Général', 'experts_comptables'],
  ]) {
    const body = {...payload, submission_id, parcours, accountantsScore:99, accountantsTotal:100};
    await submit(start,body);
    assert.equal(rows.at(-1).fields[f.track],label);
    await submit(finish,{...body,oulpans_professionnels:[interest]});
    const fields = rows.at(-1).fields;
    assert.equal(fields[f.track],label);
    assert.equal(fields[f.accountantsScore],undefined);
    assert.equal(fields[f.accountantsTotal],undefined);
    assert.equal(fields[f.score],payload.score);
    assert.equal(fields[f.level],String(payload.niveau_lavi));
  }
  assert.equal(contacts.length,2);
  assert.equal(emails.length,2);
  assert.doesNotMatch(JSON.stringify([contacts,emails]),/parcours|accountants|experts-comptables/);
});
