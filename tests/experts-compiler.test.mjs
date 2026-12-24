import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { createQuizEngine } from '../engine.js';
import { compileQuestionSet, FIELDS as F, parseBaseScript } from '../lib/question-set.js';

const base = parseBaseScript(readFileSync('questions.js', 'utf8'));
const { selfAssessmentIds, tests, textTests: [reading] } = base.parcours.adaptive;
const compile = records => compileQuestionSet(base, records, { audioEnabled: true, requireReady: true });
const select = (records, id) => records.find(record => record.fields[F.id] === id).fields;
const exclude = (records, ...ids) => {
  for (const id of ids) select(records, id)[F.track] = 'Général uniquement';
};
const jsonChoices = JSON.stringify([{ libelle: 'נכון', valeur: 'vrai' }, { libelle: 'לא נכון', valeur: 'faux' }]);

function fixture(withLevelNine = false) {
  const records = base.questions.filter(q => selfAssessmentIds.includes(q.id) || q.bonneReponse != null).map(q => {
    const block = base.parcours.blocs.find(item => item.questions.includes(q.id));
    return { id: `rec-${q.id}`, fields: {
      [F.id]: q.id, [F.text]: q.texte, [F.type]: q.type, [F.points]: q.points, [F.level]: q.niveau,
      [F.choices]: JSON.stringify(q.choix), [F.answer]: JSON.stringify(q.bonneReponse),
      [F.phase]: 'Test', [F.editorialState]: 'Importée', [F.mediaType]: q.media?.type, [F.mediaUrl]: q.media?.url,
      [F.blockId]: block.id, [F.blockPosition]: block.questions.indexOf(q.id) + 1,
    } };
  });
  for (const [index, key] of ['identite', 'email', 'telephone', 'format_cours'].entries()) records.push({ id: key, fields: {
    [F.id]: `profil-${key}`, [F.text]: key, [F.type]: 'text', [F.phase]: 'Profil',
    [F.editorialState]: 'Validée', [F.blockPosition]: index + 1,
  } });
  if (withLevelNine) for (let i = 1; i <= 7; i++) records.push({ id: `row-${i}`, fields: {
    [F.id]: `lavi-9-${i}`, [F.text]: `שאלה ${i}`, [F.phase]: 'Test', [F.editorialState]: 'Validée',
    [F.type]: i === 1 ? 'audio_response' : 'qcm', [F.points]: 1, [F.level]: 9, [F.blockId]: reading.blockId,
    [F.blockPosition]: i, [F.supportGroup]: reading.supportGroup,
    ...(i === 1 ? { [F.supportText]: 'טקסט לרמה תשע', [F.audioPrompt]: 'Une réponse fidèle.' }
      : { [F.choices]: jsonChoices, [F.answer]: '"vrai"' }),
  } });
  return records;
}

function mini(index = 1, changes = {}) {
  return { id: `rec-ec-${index}`, fields: {
    [F.track]: { name: 'Experts-comptables' }, [F.editorialState]: 'Validée',
    [F.text]: `שאלה מקצועית ${index}`, [F.miniChoices]: 'חשבונית\r\n\n * קבלה\n דוח ',
    ...changes,
  } };
}

function group() {
  return [3, 1, 2].map(position => mini(position, {
    [F.phase]: 'Test', [F.supportGroup]: reading.supportGroup, [F.blockPosition]: position,
    ...(position === 2 ? { [F.supportText]: 'רואה החשבון מכין דוח.' } : {}),
  }));
}

test('Champ vide, Tous et questions métier non validées conservent exactement l’ancienne banque', () => {
  const records = fixture(), old = compile(records);
  assert.deepEqual(old.errors, []);
  assert.equal(old.snapshot.questions.length, 72);
  assert.equal('accountants' in old.snapshot, false);
  assert.equal('accountantsQuestions' in old.summary, false);
  records.forEach((row, i) => row.fields[F.track] = i % 2 ? 'Tous' : '');
  for (const state of ['Brouillon', 'Archivée', 'Importée', '']) {
    records.push(mini(1, { [F.editorialState]: state, [F.blockId]: reading.blockId, [F.supportGroup]: reading.supportGroup,
      [F.phase]: 'Test', [F.miniChoices]: 'invalide' }));
  }
  assert.deepEqual(compile(records), old);
  assert.deepEqual(compileQuestionSet(base, records, { audioEnabled: true, includeAudioDrafts: true }), old);
});

test('Les QCM métier utilisent les propositions en clair ou le JSON sans modifier le niveau ni le laboratoire', () => {
  const records = fixture(true), old = compile(records);
  assert.deepEqual(old.errors, []);
  const lab = rows => compileQuestionSet(base, rows, { audioEnabled: true, includeAudioDrafts: true, labMode: true });
  const oldLab = lab(records);
  const rows = group();
  // Même nom de support et même bloc que le niveau 9, isolés dès la lecture.
  rows.forEach(row => row.fields[F.blockId] = reading.blockId);
  rows[0].fields[F.globalPosition] = 2;
  rows[1].fields[F.instruction] = 'Choisir une réponse.';
  rows[1].fields[F.choices] = 'JSON obsolète ignoré';
  const single = mini(4, { [F.miniChoices]: '', [F.id]: 'indépendante', [F.phase]: 'Test', [F.type]: 'qcm',
    [F.points]: 1, [F.language]: 'he', [F.globalPosition]: 1, [F.choices]: jsonChoices, [F.answer]: '"faux"' });
  records.push(...rows, single);
  const before = structuredClone(records);
  const { snapshot, summary, errors } = compile(records);
  assert.deepEqual(errors, []);
  const { accountants, ...general } = snapshot;
  assert.deepEqual(general, old.snapshot);
  assert.deepEqual(summary, { ...old.summary, accountantsExcluded: 0, accountantsQuestions: 4 });
  assert.deepEqual(accountants.parcours, general.parcours);
  assert.deepEqual(accountants.questions[0], { id: 'indépendante', texte: single.fields[F.text],
    choix: JSON.parse(jsonChoices), bonneReponse: 'faux' });
  assert.deepEqual(accountants.questions.slice(1).map(q => q.id), ['rec-ec-1', 'rec-ec-2', 'rec-ec-3']);
  assert.ok(accountants.questions.slice(1).every(q => q.supportText === 'רואה החשבון מכין דוח.' && q.supportGroup === reading.supportGroup));
  assert.deepEqual(accountants.questions[1].choix, [
    { libelle: 'חשבונית', valeur: '1' }, { libelle: 'קבלה', valeur: '2' }, { libelle: 'דוח', valeur: '3' },
  ]);
  assert.equal(accountants.questions[1].bonneReponse, '2');
  assert.equal(accountants.questions[1].instruction, 'Choisir une réponse.');
  assert.deepEqual(lab(records), oldLab);
  assert.deepEqual(compile(records.slice().reverse()).snapshot.accountants, accountants);
  assert.deepEqual(records, before);
});

test('Un texte unique ou une question seule fonctionnent sans ordre global ni configuration du QCM', () => {
  const solo = mini(1, { [F.miniChoices]: '*Oui\nNon' });
  const result = compileQuestionSet(base, [...fixture(), solo]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.snapshot.accountants.questions[0].bonneReponse, '1');
  const grouped = compile([...fixture(), ...group()]);
  assert.deepEqual(grouped.errors, []);
  assert.deepEqual(grouped.snapshot.accountants.questions.map(q => q.id), ['rec-ec-1', 'rec-ec-2', 'rec-ec-3']);
  assert.equal(grouped.snapshot.parcours.adaptive.maxLevel, 8);
});

test('Les exclusions ne touchent que la variante, avec départage promu, seuils proportionnels et blocs filtrés', () => {
  const records = fixture(true), old = compile(records);
  const ids = [tests[1].primary[0], tests[2].primary[1], tests[3].tiebreaker,
    ...tests[5].primary.slice(0, 3), ...tests[6].primary.slice(3), 'lavi-9-1', 'lavi-9-2'];
  exclude(records, ...ids);
  const { snapshot, summary, errors } = compile(records);
  assert.deepEqual(errors, []);
  const { accountants, ...general } = snapshot;
  assert.deepEqual(general, old.snapshot);
  assert.deepEqual(accountants.questions, []);
  assert.equal(summary.accountantsExcluded, ids.length);
  assert.equal(summary.accountantsQuestions, 0);
  const { blocs, adaptive } = accountants.parcours;
  assert.ok(blocs.every(block => block.questions.length && !block.questions.some(id => ids.includes(id))));
  assert.deepEqual(adaptive.selfAssessmentIds, selfAssessmentIds);
  assert.deepEqual(adaptive.tests[1], { primary: [...tests[1].primary.slice(1), tests[1].tiebreaker] });
  assert.deepEqual(adaptive.tests[2], { primary: [tests[2].primary[0], tests[2].primary[2], tests[2].tiebreaker] });
  assert.deepEqual(adaptive.tests[3], { primary: tests[3].primary });
  assert.deepEqual(adaptive.tests[5], { primary: tests[5].primary.slice(3), minCorrect: 3 });
  assert.deepEqual(adaptive.tests[6], { primary: tests[6].primary.slice(0, 3), minCorrect: 3 });
  assert.deepEqual(adaptive.tests[9], { primary: [3, 4, 5, 6, 7].map(i => `lavi-9-${i}`), minCorrect: 5 });
  const engine = createQuizEngine(general.questions.filter(q => !ids.includes(q.id)), accountants.parcours);
  let count = 0;
  while (!engine.state.finished) {
    assert.ok(count++ < 60);
    assert.ok(!ids.includes(engine.current().id));
    engine.submit(engine.state.mode === 'orientation' ? false : engine.current().bonneReponse);
    engine.next();
  }
  assert.equal(engine.state.variables.niveau_lavi, '10');
  assert.deepEqual(engine.state.levelResults[9], { correct: 5, total: 5, passed: true });
});

test('Impossible de retirer le profil ou l’orientation, de casser un support ou de descendre sous 3 questions', () => {
  for (const [ids, expected] of [
    [[selfAssessmentIds[0]], /orientation/], [['profil-format_cours'], /profil/],
    [[tests[1].primary[0], tests[1].tiebreaker], /au moins 3 questions principales/],
    [[tests[5].primary[0]], /vidéo/], [[tests[6].primary[5]], /texte/],
    [[...tests[7].primary], /au moins 3 questions principales/],
    [[1, 2, 3, 4, 5].map(i => `lavi-9-${i}`), /au moins 3 questions principales/],
  ]) {
    const records = fixture(true);
    exclude(records, ...ids);
    const result = compile(records);
    assert.match(result.errors.join(' '), expected);
    assert.equal(result.snapshot.accountants, undefined);
  }
  const broken = structuredClone(base);
  broken.parcours.adaptive.tests[2].minCorrect = 5;
  assert.match(compileQuestionSet(broken, [...fixture(), mini()]).errors.join(' '), /Seuil adaptatif invalide/);
});

test('Une ligne métier invalide bloque la publication et signale la colonne à corriger', () => {
  const json = { [F.miniChoices]: '', [F.choices]: jsonChoices, [F.answer]: '"vrai"' };
  for (const [changes, expected] of [
    [{ [F.track]: 'Expert inconnu' }, /parcours inconnu/],
    [{ [F.id]: tests[1].primary[0] }, /identifiant en double/],
    [{ [F.id]: 'profil-email' }, /identifiant en double/],
    [{ [F.phase]: 'Audio DEV' }, /Phase = Test/],
    [{ [F.type]: 'text' }, /type qcm/],
    [{ [F.multiple]: true }, /réponse unique/],
    [{ [F.points]: 0 }, /1 point/],
    [{ [F.language]: 'fr' }, /langue he/],
    [{ [F.mediaType]: 'video' }, /sans média/],
    [{ [F.text]: '' }, /texte manquant/],
    [{ [F.supportText]: 'טקסט' }, /Groupe support/],
    [{ [F.globalPosition]: 1.5 }, /Ordre global/],
    [{ [F.miniChoices]: '*Oui' }, /2 à 10/],
    [{ [F.miniChoices]: 'Oui\nNon' }, /Réponses du mini-test/],
    [{ [F.miniChoices]: '* Oui\n*Non' }, /Réponses du mini-test/],
    [{ [F.miniChoices]: '*\nNon' }, /chaînes non vides/],
    [{ [F.miniChoices]: '*Oui\n Oui' }, /en double/],
    [{ ...json, [F.answer]: 'vrai' }, /JSON invalide/],
    [{ ...json, [F.answer]: '"absent"' }, /valeur d’un choix/],
    [{ ...json, [F.choices]: '{}' }, /2 à 10/],
    [{ ...json, [F.choices]: '[null,{}]' }, /chaînes non vides/],
    [{ ...json, [F.choices]: '[{"libelle":"A","valeur":1},{"libelle":"B","valeur":2}]' }, /chaînes non vides/],
    [{ ...json, [F.choices]: '[{"libelle":"A","valeur":"a"},{"libelle":"B","valeur":"a"}]' }, /en double/],
  ]) {
    const result = compile([...fixture(), mini(1, changes)]);
    assert.match(result.errors.join(' '), expected, JSON.stringify(changes));
    assert.equal(result.snapshot.accountants, undefined);
  }
  assert.match(compile([...fixture(), mini(1), mini(1)]).errors.join(' '), /en double/);
});

test('Les positions, le texte unique par groupe et la limite de 50 questions sont vérifiés après filtrage', () => {
  for (const [change, expected] of [
    [rows => rows[0].fields[F.blockPosition] = 2, /Position dans le bloc/],
    [rows => rows[0].fields[F.supportText] = 'Texte concurrent', /un seul texte commun/],
    [rows => delete rows[2].fields[F.supportText], /un seul texte commun/],
    [rows => rows[0].fields[F.editorialState] = 'Brouillon', /au moins 3 questions/],
    [rows => rows.push(mini(4)), /Ordre global/],
  ]) {
    const rows = group();
    change(rows);
    assert.match(compile([...fixture(), ...rows]).errors.join(' '), expected);
  }
  const valid = Array.from({ length: 50 }, (_, index) => mini(index + 1, { [F.globalPosition]: index + 1 }));
  const records = [...fixture(), ...valid, mini(51, { [F.editorialState]: 'Archivée' })];
  const result = compile(records);
  assert.deepEqual(result.errors, []);
  assert.equal(result.snapshot.accountants.questions.length, 50);
  assert.match(compile([...records, mini(52, { [F.globalPosition]: 52 })]).errors.join(' '), /maximum 50/);
});
