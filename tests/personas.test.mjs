// Des histoires réalistes, mois par mois, du point de vue d'une utilisatrice qui ne connaît rien à la finance :
// à chaque étape, on vérifie ce que l'app lui montrerait (montants par mois, projets, budget, livret).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../model.js';

const E = (euros) => Math.round(euros * 100);
function base(salary, start = '2026-12') {
  const s = M.defaultState(new Date(start + '-01T10:00:00Z'));
  s.profile.salary = E(salary); s.profile.onboarded = true;
  for (const c of s.cats) c.quota = 0;
  return s;
}
const q = (s, id, euros) => { M.catById(s, id).quota = E(euros); };
const part = (s, ym, id) => (M.monthPlan(s, ym).projects.find((p) => p.id === id) || { cents: 0 }).cents;
function virer(s, ym) {
  const plan = M.savingsPlan(s, [], ym);
  for (const p of plan.parts) {
    if (p.annual) { const a = s.annuals.find((x) => x.id === p.annual); a.saved = (a.saved || 0) + p.cents; M.holderMoved(s, 'ann:' + a.id, p.cents); }
    else { M.env(s, p.id).saved += p.cents; M.holderMoved(s, 'env:' + p.id, p.cents); }
  }
  s.months[ym] = { ...(s.months[ym] || {}), saved: true, savedTotal: plan.total, savedParts: plan.parts };
  return plan.total;
}
const pay = (s, envId, euros, ym) => { const op = { id: 'op' + Math.random(), date: ym + '-10', cents: E(euros), sens: 'out' }; M.payFromEnvelope(M.env(s, envId), op, s); return op; };

test('Léa, premier emploi : coussin, permis, voyage, une prime et une panne de voiture', () => {
  const s = base(1650);
  q(s, 'loyer', 560); q(s, 'courses', 220); q(s, 'transport', 75); q(s, 'mobile', 15); q(s, 'wifi', 30); q(s, 'abonnements', 15);
  q(s, 'shopping', 80); q(s, 'restos', 60); q(s, 'sorties', 60); q(s, 'cadeaux', 25);
  M.env(s, 'coussin').monthly = E(150);
  M.env(s, 'imprevus').monthly = E(30);
  s.envelopes.push({ id: 'permis', kind: 'pot', name: 'Permis', target: E(1200), end: '2027-09', saved: 0 });
  s.envelopes.push({ id: 'trip', kind: 'pot', name: 'Voyage à Lisbonne', target: E(800), end: '2027-07', saved: 0 });
  s.accounts = [{ id: 'la', name: 'Livret A', kind: 'livret', alloc: {}, noted: 0 }];
  for (const e of s.envelopes) M.placeHolder(s, 'env:' + e.id, 'la');
  // décembre : le plan
  let mp = M.monthPlan(s, '2026-12');
  assert.equal(part(s, '2026-12', 'permis'), E(120)); // 1 200 € en 10 mois
  assert.equal(part(s, '2026-12', 'trip'), E(100)); // 800 € en 8 mois
  assert.equal(mp.deficit, 0);
  const free0 = mp.free;
  assert.ok(free0 > 0); // ce qui reste n'est pas « perdu » : l'app le montre à répartir
  M.catById(s, 'plaisirs').quota += free0;
  assert.equal(M.monthPlan(s, '2026-12').free, 0);
  virer(s, '2026-12');
  // janvier : panne de voiture 250 €, seulement 30 € dans Imprévus → 30 € pris, 220 € restent une dépense du mois
  virer(s, '2027-01');
  const imp = M.env(s, 'imprevus');
  assert.equal(imp.saved, E(60));
  const op = pay(s, 'imprevus', 60, '2027-01'); // l'écran scinde : seule la partie couverte sort de l'épargne
  assert.equal(op.fromSaved, E(60)); assert.equal(imp.saved, 0);
  assert.equal(M.env(s, 'imprevus').target || 0, 0); // une réserve : rien ne change pour les mois suivants
  assert.equal(M.potMonthly(s, imp, '2027-02'), E(30));
  // février normal, mars : prime de 500 € mise sur le permis ce mois-ci
  virer(s, '2027-02');
  const permisAvant = M.potMonthly(s, M.env(s, 'permis'), '2027-03');
  assert.equal(permisAvant, E(120));
  M.applyMoves(s, '2027-03', 'month', 'take', [{ key: 'income:extra', cents: E(500) }]);
  M.setLine(s, '2027-03', 'month', 'env:permis', permisAvant + E(500));
  assert.equal(M.monthPlan(s, '2027-03').free, 0); // la prime finance exactement l'ajout
  virer(s, '2027-03');
  assert.equal(M.env(s, 'permis').saved, E(120 * 4 + 500));
  const permisApres = M.potMonthly(s, M.env(s, 'permis'), '2027-04');
  assert.equal(permisApres, E(37)); // (1200 − 980) ÷ 6 = 36,67 → 37 € : la prime allège tous les mois suivants
  // avril → septembre : les leçons de conduite sont payées avec l'épargne Permis ; le montant par mois ne remonte pas
  let ym = '2027-04';
  for (let i = 0; i < 6; i++) {
    const per = M.potMonthly(s, M.env(s, 'permis'), ym);
    assert.ok(per <= permisApres, `${ym}: ${per}`);
    virer(s, ym);
    if (M.env(s, 'permis').saved >= E(100)) pay(s, 'permis', 100, ym);
    // juillet : le voyage est payé en entier avec son épargne
    if (ym === '2027-07') { const v = M.env(s, 'trip'); assert.equal(v.saved, E(800)); pay(s, 'trip', 800, ym); }
    ym = M.addMonths(ym, 1);
  }
  const permis = M.env(s, 'permis'), voyage = M.env(s, 'trip');
  assert.ok(M.progressOf(permis) >= E(1200), 'permis atteint');
  assert.equal(M.goalLate(permis, '2027-10'), 0);
  assert.equal(M.goalLate(voyage, '2027-10'), 0); // tout dépensé pour le voyage : atteint, pas « en retard »
  assert.equal(M.potMonthly(s, voyage, '2027-10'), 0);
  assert.equal(voyage.target, E(800)); // l'objectif qu'elle a choisi est toujours affiché
  // le livret suit tout seul
  const v = M.accountView(s, s.accounts[0]);
  assert.equal(v.balance, v.assigned);
  assert.equal(v.assigned, s.envelopes.reduce((t, e) => t + e.saved, 0));
});

test('Sami, un mois difficile : arrêt maladie, salaire plus bas un mois, épargne mise en pause puis rattrapée', () => {
  const s = base(2000);
  q(s, 'loyer', 700); q(s, 'courses', 300); q(s, 'transport', 60); q(s, 'shopping', 120); q(s, 'restos', 100);
  M.env(s, 'coussin').monthly = E(100); M.env(s, 'imprevus').monthly = E(40);
  s.envelopes.push({ id: 'ordi', kind: 'pot', name: 'Ordinateur', target: E(1200), end: '2027-11', saved: 0 });
  M.catById(s, 'plaisirs').quota += M.monthPlan(s, '2026-12').free;
  virer(s, '2026-12'); virer(s, '2027-01');
  // février : 600 € de moins ce mois-ci. Il met l'épargne en pause ce mois-ci et prend le reste sur ses loisirs.
  const feb = '2027-02';
  const m = M.monthPlan(s, feb);
  const proj = m.projects.reduce((t, p) => t + p.cents, 0);
  M.applyMoves(s, feb, 'month', 'take', [...m.projects.map((p) => ({ key: 'env:' + p.id, cents: p.cents })), { key: 'cat:plaisirs', cents: E(600) - proj }]);
  // (l'écran « Il manque X ce mois-ci » enregistre ces choix ; le salaire du mois reste celui du profil)
  const after = M.monthPlan(s, feb);
  assert.equal(after.savings, 0);
  assert.equal(after.free, E(600)); // exactement les 600 € qui ne rentreront pas
  virer(s, feb); // rien à virer
  assert.equal(M.env(s, 'ordi').saved, E(200));
  // mars : tout revient, le projet daté rattrape doucement (sur les 9 mois restants)
  const mar = M.monthPlan(s, '2027-03');
  assert.equal(mar.projects.find((p) => p.id === 'coussin').cents, E(100));
  assert.equal(M.potMonthly(s, M.env(s, 'ordi'), '2027-03'), E(112)); // (1200 − 200) ÷ 9 = 111,11 → 112 €
  assert.equal(M.potMonthly(s, M.env(s, 'ordi'), '2027-01'), E(100) + 0 || E(100));
});

test('Inès, dépense annuelle : assurance 600 € en juin, lissée ou pas, payée tôt ou tard', () => {
  for (const smooth of [false, true]) {
    const s = base(1800);
    q(s, 'loyer', 600); q(s, 'courses', 250);
    s.annuals = [{ id: 'ass', name: 'Assurance', cents: E(600), due: '2027-06', repeat: 'annuel', saved: 0, active: true, cat: 'factures', smooth }];
    let ym = '2026-12';
    const parts = [];
    for (let i = 0; i < 7; i++) {
      parts.push((M.annualPlan(s, ym).parts[0] || { cents: 0 }).cents);
      virer(s, ym);
      if (ym === '2027-06') { const op = { id: 'pa', date: '2027-06-12', cents: E(600), sens: 'out' }; const r = M.payAnnual(s.annuals[0], op); assert.equal(r.overflow, smooth ? 0 : 0, 'payée par la cagnotte'); }
      ym = M.addMonths(ym, 1);
    }
    const a = s.annuals[0];
    assert.equal(a.due, '2028-06');
    if (!smooth) {
      assert.deepEqual(parts.slice(0, 6), Array(6).fill(E(100))); // 600 € en 6 mois : 100 €
      assert.equal(a.saved, 0);
      assert.equal(M.annualPlan(s, '2027-07').parts[0].cents, E(55)); // puis 600 € sur les 11 mois avant juin 2028
    } else {
      assert.deepEqual([...new Set(parts)], [E(50)]); // lissée : 1/12 chaque mois, quoi qu'il arrive
      assert.ok(a.saved < 0); // le compte a avancé la différence, rattrapée les mois suivants
      assert.equal(M.annualPlan(s, '2027-07').parts[0].cents, E(50));
    }
  }
});

test('Yanis, il change d’avis : objectif plus gros, date repoussée, puis montant fixe, puis suppression', () => {
  const s = base(2200);
  q(s, 'loyer', 800); q(s, 'courses', 300); q(s, 'shopping', 200);
  s.envelopes.push({ id: 'moto', kind: 'pot', name: 'Moto', target: E(3000), end: '2027-11', saved: 0 });
  M.catById(s, 'plaisirs').quota += M.monthPlan(s, '2026-12').free;
  const ym = '2026-12';
  assert.equal(M.potMonthly(s, M.env(s, 'moto'), ym), E(250));
  for (const x of ['2026-12', '2027-01', '2027-02']) virer(s, x);
  const e = M.env(s, 'moto');
  assert.equal(e.saved, E(750));
  // plus gros : 4 500 € → (4500 − 750) ÷ 9 = 416,67 → 417 €
  e.target = E(4500);
  assert.equal(M.potMonthly(s, e, '2027-03'), E(417));
  // repoussé d'un an : ÷ 21
  e.end = '2028-11';
  assert.equal(M.potMonthly(s, e, '2027-03'), E(179)); // 3750 ÷ 21 = 178,57
  // passe en montant fixe 150 €, l'objectif devient un plafond
  e.end = undefined; e.monthly = E(150);
  assert.equal(M.potMonthly(s, e, '2027-03'), E(150));
  // il atteint presque le plafond : le dernier mois ne demande que ce qui manque
  e.saved = E(4400);
  assert.equal(M.potMonthly(s, e, '2027-03'), E(100));
  // dans « d'où prendre », la moto ne peut plus recevoir que 0 € de plus par mois (plafond)
  assert.ok(!M.moveSources(s, [], '2027-03', { scope: 'default', dir: 'give' }).some((r) => r.key === 'env:moto'));
  // et on ne peut lui prendre que ce qu'elle reçoit vraiment
  assert.equal(M.moveSources(s, [], '2027-03', { scope: 'default', dir: 'take' }).find((r) => r.key === 'env:moto').max, E(100));
});

test('Nora, tout est dépensé pour son projet avant la date : ni retard, ni montant qui remonte', () => {
  const s = base(1900);
  s.envelopes.push({ id: 'mariage', kind: 'pot', name: 'Mariage de ma sœur', target: E(600), end: '2027-05', saved: 0 });
  for (const ym of ['2026-12', '2027-01', '2027-02']) virer(s, ym); // 100 €/mois → 300
  const e = M.env(s, 'mariage');
  pay(s, 'mariage', 250, '2027-02'); // la robe, payée avec cette épargne
  assert.equal(M.potMonthly(s, e, '2027-03'), E(100)); // toujours 100 € : rien n'est perdu
  virer(s, '2027-03'); virer(s, '2027-04'); virer(s, '2027-05');
  assert.equal(M.progressOf(e), E(600));
  assert.equal(M.goalLate(e, '2027-06'), 0);
  // elle annule la robe (remboursée) : l'épargne revient, le projet reste atteint
  // (le montant par mois du mois en cours est figé après les virements)
});
