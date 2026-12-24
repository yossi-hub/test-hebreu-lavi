// Parcours des recommandations : consentement, lieu conditionnel et requêtes concurrentes.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');

class Element {
  constructor(tag = 'div') {
    this.tag = tag;
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.events = {};
    this.attributes = {};
    this.hidden = false;
    this.disabled = false;
    this.value = '';
    this.checked = false;
    this.textContent = '';
    this.validity = { valid: true };
    this.classList = { toggle() {}, add() {}, remove() {} };
  }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  addEventListener(name, listener) { this.events[name] = listener; }
  setAttribute(key, value) { this.attributes[key] = String(value); }
  getAttribute(key) { return this.attributes[key] ?? null; }
  removeAttribute(key) { delete this.attributes[key]; }
  focus() { this.focused = true; }
  remove() {}
  querySelector() { return null; }
  querySelectorAll() { return []; }
  set innerHTML(value) { throw new Error(`HTML brut injecté dans ${this.tag}`); }
}

const tick = () => new Promise(setImmediate);
const response = (data, ok = true) => ({ ok, json: async () => data });
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const descendants = element => [element, ...(element.children || []).flatMap(node => typeof node === 'object' ? descendants(node) : [])];
const text = element => descendants(element).map(node => node.textContent || '').join(' ');
const cards = element => descendants(element).filter(node => node.tag === 'article');
const links = element => descendants(element).filter(node => node.tag === 'a');
function controlledClock() {
  let now = 0;
  let nextId = 0;
  const pending = new Map();
  const delays = [];
  return {
    delays,
    setTimeout(callback, delay = 0) {
      const id = ++nextId;
      delays.push(delay);
      pending.set(id, { callback, at: now + delay });
      return id;
    },
    clearTimeout(id) { pending.delete(id); },
    advance(milliseconds) {
      const end = now + milliseconds;
      while (true) {
        const next = [...pending].filter(([, timer]) => timer.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        pending.delete(next[0]); now = next[1].at; next[1].callback();
      }
      now = end;
    },
  };
}

const zoomClass = {
  id: 'recZoom', nom: 'Classe Zoom 105', niveau: 'Intermédiaire', format: 'Zoom', statut: 'In Progress',
  chapitre_en_cours: '4.2', prochaine_seance: '4.3', ecart_seances: 2, distance_seances: 2,
  jour: 'Mardi', horaires: '19:00–20:30', adresse: '', raison: 'Deux séances à rattraper.',
  places_restantes: 2, nombre_cours_restants: 5, lien: 'https://www.oulpanlavi.com/inscription-105',
};
const inPersonClass = {
  ...zoomClass, id: 'recParis', nom: 'Classe Paris 106', format: 'Présentiel', statut: 'Upcoming',
  lieu: 'Paris 19e · Acting International',
  adresse: '55 rue des Alouettes, 75019 Paris', zone_presentiel: 'Paris et petite couronne',
  date_debut: '2026-12-01', lien: 'https://www.oulpanlavi.com/inscription-106',
};
const result = (zoom = [zoomClass], presentiel = []) => ({
  ok: true, niveau_lavi: 4, source: 'rules', groups: { zoom, presentiel }, recommendations: [...zoom, ...presentiel],
});

function harness(setup = {}) {
  const html = fs.readFileSync('index.html', 'utf8');
  const elements = {};
  for (const match of html.matchAll(/<([a-z][\w-]*)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const [, tag, attributes, id] = match;
    assert.ok(!elements[id], `Identifiant dupliqué : ${id}`);
    elements[id] = new Element(tag);
    elements[id].hidden = /\bhidden(?:\s|>|$)/.test(attributes);
  }
  const calls = [];
  const clock = controlledClock();
  let answer = async () => response(result());
  const context = vm.createContext({
    location: { hash: setup.hash || '', search: '' },
    URL, URLSearchParams, AbortController, console, crypto: require('node:crypto').webcrypto,
    setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout,
    document: {
      getElementById(id) { assert.ok(elements[id], `Identifiant absent : ${id}`); return elements[id]; },
      createElement(tag) { return new Element(tag); },
      documentElement: { scrollHeight: 1000 },
    },
    scrollTo() {},
    fetch: async (url, options = {}) => {
      calls.push({ url, options });
      if (url === '/api/recommendations') return answer(url, options);
      if (url.startsWith('/api/question-set') && setup.questionSetResponse) return setup.questionSetResponse();
      if (url === '/api/results' && setup.submitResult) return setup.submitResult();
      if (url === '/api/accountants' && setup.submitMini) return setup.submitMini();
      return response({ ok: true });
    },
  });
  for (const file of ['questions.js', 'engine.js', 'app.js']) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  }
  const run = source => vm.runInContext(source, context);
  const click = async id => { assert.equal(typeof elements[id].events.click, 'function', `Bouton non connecté : ${id}`); elements[id].events.click({ preventDefault() {} }); await tick(); };
  const submit = async () => { await elements['recommendation-location-form'].events.submit({ preventDefault() {} }); await tick(); };
  const requests = () => calls.filter(call => call.url === '/api/recommendations');
  const ready = async () => {
    await run('questionSetReady');
    if (!run('intakePromptReady')) clock.advance(2000);
    await tick();
  };
  const show = async () => {
    await ready();
    run(`
      intakeIndex = intakeSteps.length;
      userProfile.prenom = 'Alice';
      startTest();
      engine.state.variables.niveau_lavi = '4';
      engine.state.score = 4;
      engine.state.possible = 6;
      engine.state.attempted = 6;
      engine.state.reason = 'adaptive';
      showResults();
    `);
    await tick();
  };
  return { elements, calls, clock, context, run, click, submit, requests, ready, show, answer(fn) { answer = fn; } };
}

(async () => {
  // Une réponse Airtable lente hydrate la première question avant son affichage,
  // sans redémarrer le délai déjà écoulé ni permettre de soumission anticipée.
  const questionSet = deferred();
  const slow = harness({ questionSetResponse: () => questionSet.promise });
  const published = JSON.parse(slow.run('JSON.stringify({questions,parcours,profileQuestions:intakeSteps})'));
  published.profileQuestions[0].question = 'Quel est ton prénom et ton nom, pour commencer ?';
  assert.equal(slow.elements['intake-prompt'].hidden, true);
  assert.equal(slow.elements['intake-form'].hidden, true);
  assert.equal(slow.elements['intake-typing'].hidden, false);
  assert.equal(slow.elements['intake-question'].textContent, '');
  slow.run("beginIntakeConversation(); $('intake-answer').value='Trop tôt'; $('intake-form').events.submit({preventDefault(){}})");
  assert.equal(slow.run('intakeIndex'), 0);
  assert.equal(slow.run('userProfile.prenom'), '');
  assert.equal(slow.clock.delays.filter(delay => delay === 2000).length, 1);
  slow.clock.advance(2000);
  await tick();
  assert.equal(slow.elements['intake-prompt'].hidden, true, 'La question attend encore les données Airtable');
  assert.equal(slow.elements['intake-answer'].disabled, true);
  questionSet.resolve(response({ version: 'initial-hydration', snapshot: published }));
  await slow.run('questionSetReady');
  await tick();
  assert.equal(slow.elements['intake-prompt'].hidden, false);
  assert.equal(slow.elements['intake-form'].hidden, false);
  assert.equal(slow.elements['intake-typing'].hidden, true);
  assert.equal(slow.elements['intake-answer'].disabled, false);
  assert.equal(slow.elements['intake-question'].textContent, published.profileQuestions[0].question);
  assert.equal(slow.clock.delays.filter(delay => delay === 2000).length, 1, 'Aucun délai supplémentaire après le chargement lent');

  // Le lien, et non le choix commercial, détermine le parcours. La note métier
  // reste liée au même identifiant, même lorsque le bilan est encore en vol.
  const miniQuestions = [1,2,3].map(n => ({
    id: 'metier-' + n, texte: 'מָה ' + n + '?', supportGroup: 'compta', supportText: 'טֶקְסְט',
    choix: [{valeur:'1',libelle:'כן'}, {valeur:'2',libelle:'לא'}],
  }));
  function branch(hash, items, send, mini) {
    return harness({
      hash,
      questionSetResponse: () => response({version:'v123',snapshot:{...published, accountantsQuestions:items}}),
      submitResult: send,
      submitMini: mini,
    });
  }
  for (const [hash, items] of [['', miniQuestions], ['#experts-comptables-autre', miniQuestions], ['#experts-comptables', []]]) {
    const regular = branch(hash, items);
    await regular.show();
    assert.equal(regular.elements['accountants-mini'].hidden, true);
    assert.ok(!regular.calls.some(c=>c.url==='/api/accountants'));
    assert.equal(regular.calls[0].url, '/api/question-set' + (hash === '#experts-comptables' ? '?parcours=experts-comptables' : ''));
  }
  const mainSaved = deferred();
  let first = true;
  const accounting = branch('#experts-comptables', miniQuestions, () => mainSaved.promise, () => {
    if (first) { first = false; throw new Error('offline'); }
    return response({ok:true,score:1,total:3});
  });
  await accounting.ready();
  accounting.run("userProfile.email='controle@example.invalid'; $('intake-accountants').checked=false");
  await accounting.show();
  const e = accounting.elements;
  const professionalResults = () => accounting.calls.filter(call => call.url === '/api/accountants');
  const bill = JSON.parse(accounting.calls.find(c=>c.url==='/api/results').options.body);
  const beginning = JSON.parse(accounting.calls.find(c=>c.url==='/api/participants').options.body);
  assert.equal(beginning.parcours, 'experts-comptables');
  assert.equal(bill.parcours, beginning.parcours);
  assert.equal(bill.submission_id, beginning.submission_id);
  assert.equal(beginning.preselection_oulpan, undefined);
  assert.equal(e['accountants-mini'].hidden, false);
  assert.equal(e['accountants-exercise'].hidden, true);
  e['accountants-start'].onclick();
  assert.equal(e['accountants-passage'].textContent, 'טֶקְסְט');
  assert.equal(e['accountants-question'].textContent, 'מָה 1?');
  const choices = e['accountants-options'];
  e['accountants-next'].onclick();
  assert.match(e['accountants-position'].textContent,/1 sur 3/);
  choices.children[1].events.click();
  choices.children[0].events.click();
  assert.equal(choices.children[1].getAttribute('aria-pressed'),'false');
  e['accountants-next'].onclick();
  e['accountants-skip'].onclick();
  choices.children[1].events.click();
  const pendingMini = e['accountants-next'].onclick();
  e['accountants-next'].onclick();
  assert.equal(professionalResults().length,0);
  mainSaved.resolve(response({ok:true}));
  await pendingMini;
  assert.equal(e['accountants-retry'].hidden,false);
  await e['accountants-retry'].onclick();
  assert.equal(professionalResults().length,2);
  assert.equal(professionalResults()[0].options.body,professionalResults()[1].options.body);
  const sentMini = JSON.parse(professionalResults()[1].options.body);
  assert.deepEqual(sentMini,{submission_id:beginning.submission_id,email:'controle@example.invalid',version:'v123',
    answers:[{id:'metier-1',answer:'1'},{id:'metier-2',answer:null},{id:'metier-3',answer:'2'}]});
  assert.match(e['accountants-status'].textContent,/1 sur 3/);
  assert.equal(e['result-level'].textContent,'Niveau 4');
  assert.equal(accounting.run('engine.state.score'), 4);
  assert.equal(accounting.calls.filter(c=>c.url==='/api/results').length,1);
  assert.equal(accounting.requests().length,0);
  await accounting.click('restart');
  assert.equal(e['accountants-mini'].hidden,true);
  await accounting.show();
  assert.equal(e['accountants-status'].textContent,'');
  assert.equal(e['accountants-start'].hidden,false);
  assert.equal(e['accountants-exercise'].hidden,true);

  // Un redémarrage attend la sauvegarde du premier bilan, en succès comme en échec.
  for (const oldSuccess of [true, false]) {
    const race = harness();
    await race.ready();
    const firstCapture = deferred();
    const participants = [];
    const results = [];
    race.context.fetch = async (url, options) => {
      const payload = JSON.parse(options.body);
      if (url === '/api/participants') {
        participants.push(payload);
        return participants.length === 1 ? firstCapture.promise : response({});
      }
      assert.equal(url, '/api/results');
      results.push(payload);
      return response({}, payload.submission_id === participants[0].submission_id ? oldSuccess : !oldSuccess);
    };
    // Mobile sans randomUUID, avec des octets connus pour vérifier la version et la variante.
    const webcrypto = race.context.crypto;
    race.context.crypto = { getRandomValues: bytes => bytes.fill(255) };
    await race.show();
    assert.equal(participants[0].submission_id, 'ffffffff-ffff-4fff-bfff-ffffffffffff');
    assert.equal(results.length, 0);
    race.run("engine.state.score = 0; engine.state.mistakes.push({ id: 'tardif' }); userProfile.nom = 'Durand'");
    race.context.crypto = webcrypto;
    await race.click('restart');
    await race.show();
    assert.equal(participants.length, 1);
    assert.equal(results.length, 0);
    const status = race.elements['result-email-status'];
    assert.match(status.textContent, /Envoi de ton bilan/);
    firstCapture.resolve(response({}));
    await tick();
    assert.equal(participants.length, 2);
    assert.equal(results.length, 2);
    assert.equal(results[0].submission_id, participants[0].submission_id);
    assert.equal(results[0].nom, '');
    assert.equal(results[0].score, 4);
    assert.deepEqual(results[0].erreurs, []);
    assert.equal(results[1].submission_id, participants[1].submission_id);
    assert.equal(results[1].nom, 'Durand');
    assert.match(status.textContent, oldSuccess ? /pas pu être envoyé/ : /bien été transmis/);
  }

  // Le résultat et son envoi restent disponibles sans autoriser les recommandations.
  const h = harness();
  const el = h.elements;
  const history = () => el['recommendation-history'].children.map(message => text(message));
  await h.show();
  assert.deepEqual(history(), []);
  assert.equal(el.results.hidden, false);
  assert.equal(el['result-level'].textContent, 'Niveau 4');
  assert.doesNotMatch(el['result-level'].textContent, /points|4\s*\/\s*6/);
  assert.match(el['result-summary'].textContent, /indicatif/);
  assert.doesNotMatch(el['result-summary'].textContent, /Niveau Lavi|question.s. évaluée/);
  assert.equal(el['recommendation-optin'].hidden, false);
  assert.equal(el['recommendation-format'].hidden, true);
  assert.equal(el['recommendation-location-form'].hidden, true);
  assert.equal(h.requests().length, 0, 'Aucun appel de recommandations au résultat');
  assert.equal(h.calls.filter(call => call.url === '/api/results').length, 1);
  const resultPayload = JSON.parse(h.calls.find(call => call.url === '/api/results').options.body);
  assert.equal(resultPayload.score, 4);
  assert.equal(resultPayload.points_possibles, 6);
  await h.click('recommendation-no');
  assert.equal(h.requests().length, 0, 'Refuser ne charge aucune classe');
  assert.equal(el.results.hidden, false);
  assert.equal(el['recommendation-declined'].hidden, false);
  assert.equal(el['recommendation-reconsider'].hidden, false);
  const declinedHistory = history();
  assert.equal(declinedHistory.length, 2);
  assert.match(declinedHistory[0], /Souhaites-tu découvrir les classes/);
  assert.match(declinedHistory[1], /Non merci/);

  await h.click('recommendation-reconsider');
  // Le bouton de retour peut réafficher le consentement ou l'accepter explicitement.
  if (!el['recommendation-optin'].hidden) await h.click('recommendation-yes');
  assert.deepEqual(history().slice(0, declinedHistory.length), declinedHistory);
  assert.match(history().at(-1), /Oui, voir les classes/);
  assert.equal(el['recommendation-format'].hidden, false);
  assert.equal(el['recommendation-location-form'].hidden, true);
  assert.equal(h.requests().length, 0, 'Le choix du format précède le chargement');
  // Même si des champs avaient été remplis, ils ne doivent pas partir avec Zoom.
  el['recommendation-country'].value = 'France';
  el['recommendation-city'].value = 'Paris';
  h.answer(async () => response(result([zoomClass], [inPersonClass])));
  await h.click('recommendation-presentiel-no');
  assert.equal(h.requests().length, 1);
  assert.deepEqual(JSON.parse(h.requests()[0].options.body), { niveau_lavi: '4', presentiel: false });
  assert.equal(el['recommendation-location-form'].hidden, true);
  assert.equal(cards(el['class-recommendations-list']).length, 1);
  assert.match(history().at(-1), /Zoom uniquement/);
  assert.doesNotMatch(text(el['class-recommendations-list']), /Classe Paris 106/);
  assert.doesNotMatch(text(el['class-recommendations-list']), /Deux séances à rattraper/);
  const signup = links(el['class-recommendations-list'])[0];
  assert.equal(signup.href, zoomClass.lien);
  assert.match(signup.textContent, /S.inscrire à cette classe/);
  assert.equal(signup.target, '_blank');
  assert.match(signup.rel, /noopener/);

  // La localisation n'est demandée et transmise qu'après le choix du présentiel.
  const beforeChange = history();
  await h.click('recommendation-change');
  assert.deepEqual(history(), beforeChange, 'Modifier conserve les échanges validés');
  await h.click('recommendation-presentiel-yes');
  assert.match(history().at(-1), /présentiel et Zoom/);
  assert.equal(el['recommendation-location-form'].hidden, false);
  const beforeValidation = h.requests().length;
  const beforeInvalidLocation = history();
  el['recommendation-country'].value = '';
  el['recommendation-city'].value = '';
  await h.submit();
  assert.equal(h.requests().length, beforeValidation);
  assert.equal(el['recommendation-location-error'].hidden, false);
  assert.deepEqual(history(), beforeInvalidLocation, 'Un lieu invalide ne crée pas de réponse validée');
  el['recommendation-country'].value = ' France ';
  el['recommendation-city'].value = ' 75019 ';
  h.answer(async () => response(result([zoomClass], [inPersonClass])));
  await h.submit();
  assert.deepEqual(JSON.parse(h.requests().at(-1).options.body), {
    niveau_lavi: '4', presentiel: true, localisation: { pays: 'France', ville: '75019' },
  });
  assert.match(history().at(-1), /Pays : France\nVille : 75019/);
  assert.deepEqual(history().slice(0, beforeInvalidLocation.length), beforeInvalidLocation);
  assert.equal(cards(el['class-recommendations-list']).length, 2);
  assert.match(text(el['class-recommendations-list']), /Sur Zoom/);
  assert.match(text(el['class-recommendations-list']), /présentiel/i);
  assert.match(text(el['class-recommendations-list']), /Paris 19e · Acting International/);
  assert.doesNotMatch(text(el['class-recommendations-list']), /55 rue des Alouettes|75019|Paris et petite couronne|Deux séances à rattraper/);
  assert.deepEqual(new Set(links(el['class-recommendations-list']).map(node => node.href)), new Set([zoomClass.lien, inPersonClass.lien]));

  // Pas de présentiel compatible : les classes Zoom restent visibles.
  await h.click('recommendation-change');
  await h.click('recommendation-presentiel-yes');
  h.answer(async () => response(result([zoomClass], [])));
  await h.submit();
  assert.equal(cards(el['class-recommendations-list']).length, 1);
  assert.match(text(el['class-recommendations-list']) + el['class-recommendations-status'].textContent, /aucune.*présentiel|présentiel.*aucune/i);

  // Annuler le lieu revient à Zoom et supprime le lieu du corps envoyé.
  await h.click('recommendation-change');
  await h.click('recommendation-presentiel-yes');
  el['recommendation-city'].value = 'Brouillon non validé';
  await h.click('recommendation-location-cancel');
  assert.deepEqual(JSON.parse(h.requests().at(-1).options.body), { niveau_lavi: '4', presentiel: false });
  assert.match(history().at(-1), /Voir uniquement Zoom/);
  assert.doesNotMatch(history().join(' '), /Brouillon non validé/);
  el['recommendation-city'].value = '75019';

  // Un échec réseau conserve le bilan et laisse relancer le même choix.
  await h.click('recommendation-change');
  h.answer(async () => { throw new Error('Panne réseau'); });
  await h.click('recommendation-presentiel-no');
  assert.equal(el.results.hidden, false);
  assert.equal(el['recommendation-retry'].hidden, false);
  const beforeRetry = history();
  h.answer(async () => response(result()));
  await h.click('recommendation-retry');
  assert.equal(el['recommendation-retry'].hidden, true);
  assert.equal(cards(el['class-recommendations-list']).length, 1);
  assert.deepEqual(history(), beforeRetry, 'Réessayer ne duplique pas les réponses');

  // Le texte Airtable reste du texte, sans créer d'élément HTML.
  await h.click('recommendation-change');
  h.answer(async () => response(result([{ ...zoomClass, nom: '<img src=x onerror=alert(1)>' }])));
  await h.click('recommendation-presentiel-no');
  assert.equal(descendants(el['class-recommendations-list']).some(node => node.tag === 'img'), false);
  assert.match(text(el['class-recommendations-list']), /<img src=x onerror=alert\(1\)>/);
  // Une classe sans lien d'inscription HTTPS n'est pas proposée.
  await h.click('recommendation-change');
  h.answer(async () => response(result([{ ...zoomClass, lien: 'javascript:alert(1)' }])));
  await h.click('recommendation-presentiel-no');
  assert.equal(links(el['class-recommendations-list']).length, 0);
  assert.equal(cards(el['class-recommendations-list']).length, 0);

  // Une réponse ancienne ne remplace pas la recherche plus récente.
  const old = deferred();
  await h.click('recommendation-change');
  h.answer(() => old.promise);
  await h.click('recommendation-presentiel-no');
  const oldRequest = h.requests().at(-1);
  await h.click('recommendation-change');
  assert.equal(oldRequest.options.signal?.aborted, true);
  await h.click('recommendation-presentiel-yes');
  h.answer(async () => response(result([], [inPersonClass])));
  await h.submit();
  old.resolve(response(result([{ ...zoomClass, nom: 'Réponse obsolète' }])));
  await tick();
  assert.doesNotMatch(text(el['class-recommendations-list']), /Réponse obsolète/);
  assert.match(text(el['class-recommendations-list']), /Classe Paris 106/);

  // Recommencer invalide la requête et efface les choix et le lieu.
  const pending = deferred();
  await h.click('recommendation-change');
  h.answer(() => pending.promise);
  await h.click('recommendation-presentiel-no');
  const pendingRequest = h.requests().at(-1);
  await h.click('restart');
  assert.equal(pendingRequest.options.signal?.aborted, true);
  assert.equal(el.results.hidden, true);
  assert.equal(el['recommendation-country'].value, '');
  assert.equal(el['recommendation-city'].value, '');
  assert.equal(cards(el['class-recommendations-list']).length, 0);
  assert.deepEqual(history(), [], 'Recommencer efface les échanges de recommandations');
  pending.resolve(response(result()));
  await tick();
  assert.equal(cards(el['class-recommendations-list']).length, 0);
  await h.show();
  assert.equal(el['recommendation-optin'].hidden, false);
  assert.equal(el['recommendation-format'].hidden, true);
  assert.equal(el['recommendation-location-form'].hidden, true);
  console.log('OK : recommandations facultatives, lieu conditionnel, inscription, erreurs et réponses périmées.');
})().catch(error => { console.error(error); process.exitCode = 1; });
