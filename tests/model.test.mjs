// Tests de la logique pure : node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../model.js';
import { parseFile, newEntries } from '../parse.js';

const st0 = () => { const s = M.defaultState(new Date('2026-12-01T10:00:00Z')); s.profile.salary = 180000; return s; };

test('migration du prototype : rien ne se perd', () => {
  const ops = [{ id: 'a', date: '2026-12-18', cents: 4280, origin: 'raccourci' }, { id: 'b', date: '2026-12-18', cents: 180000, sens: 'in', origin: 'manuel' }];
  const { st, fixed } = M.migrateState(null, ops);
  assert.equal(st.v, M.STATE_VERSION);
  assert.equal(ops[0].sens, 'out');
  assert.equal(ops[1].kind, 'revenu');
  assert.equal(fixed.length, 2);
  assert.ok(st.cats.find((c) => c.id === 'autre'));
});

test('paiements récurrents : ajoutés une fois par mois, à leur jour', () => {
  const s = st0();
  s.recurrents.push({ id: 'r', label: 'Loyer', cents: 65000, day: 5, cat: 'loyer', active: true, since: '2026-12' });
  assert.equal(M.dueRecurrents(s, '2026-12-04').length, 0);
  const due = M.dueRecurrents(s, '2026-12-18');
  assert.equal(due.length, 1);
  s.recDone[due[0].key] = true;
  assert.equal(M.dueRecurrents(s, '2026-12-30').length, 0);
});

test('budget : reste, feux et proposition de rééquilibrage', () => {
  const s = st0();
  M.applySplit(s, M.proposeSplit(s, [], '2026-12', 0), '2026-12');
  const shopping = s.cats.find((c) => c.id === 'shopping').quota;
  const ops = [{ id: '1', date: '2026-12-10', cents: shopping + 1600, sens: 'out', cat: 'shopping' }];
  const sum = M.monthSummary(s, ops, '2026-12', '2026-12-18');
  assert.equal(sum.cats.find((c) => c.id === 'shopping').light, 'bad');
  const fix = M.overspendFix(sum);
  assert.equal(fix.over.id, 'shopping');
  assert.equal(fix.need, 1600);
  assert.ok(fix.from);
});

test('doublons : fichier relu, ajout manuel à 3 jours près', () => {
  const { entries } = parseFile('2026-12-15;2,50\n2026-12-15;2,50\n');
  const known = [{ origin: 'raccourci', date: '2026-12-15', cents: 250 }];
  assert.equal(newEntries(entries, known).length, 1);
  const ops = [{ id: 'x', date: '2026-12-16', cents: 4280, sens: 'out' }];
  assert.ok(M.findNear(ops, '2026-12-18', 4280));
  assert.equal(M.findNear(ops, '2026-12-25', 4280), undefined);
});

test('virement entre ses comptes : sortie et entrée du même montant', () => {
  const out = { id: 'o', date: '2026-12-10', cents: 30000, sens: 'out' };
  const inc = { id: 'i', date: '2026-12-11', cents: 30000, sens: 'in', kind: 'revenu' };
  assert.equal(M.findTransferPair([out, inc], inc).id, 'o');
});

test('projets d’épargne : objectif et date → montant lissé par mois', () => {
  const s = st0();
  s.envelopes.push({ id: 'p', kind: 'projet', name: 'Vacances', target: 120000, end: '2027-11', saved: 0 });
  const plan = M.savingsPlan(s, [], '2026-12');
  assert.equal(plan.parts.find((p) => p.id === 'p').cents, 10000); // 1 200 € sur 12 mois
  assert.equal(plan.parts.find((p) => p.id === 'imprevus').cents, 3000); // montant fixe sans date
  assert.equal(plan.parts.find((p) => p.id === 'coussin'), undefined); // pas de date : rien d'imposé
});

test('simulateur', () => {
  assert.deepEqual(M.simulate(10000, 10, 0), { paid: 1200000, value: 1200000 });
  assert.equal(Math.round(M.simulate(10000, 10, 0.05).value / 100), 15528);
});

test('dépenses annuelles : urgence et montant par mois', () => {
  const a = { id: 'a', name: 'Assurance auto', cents: 30000, due: '2027-03', saved: 0, repeat: 'annuel' };
  let s = M.annualStatus(a, '2026-12');
  assert.equal(s.monthsLeft, 3);
  assert.equal(s.monthly, 10000);
  assert.equal(s.level, 'urgent'); // 100 €/mois au lieu de 25 € : on a pris du retard
  s = M.annualStatus({ ...a, due: '2027-11' }, '2026-12');
  assert.equal(s.level, 'tranquille'); // 300 € en 11 mois ≈ 28 €, proche du rythme idéal de 25 €
  assert.equal(M.annualStatus({ ...a, saved: 30000 }, '2026-12').level, 'pret');
  assert.equal(M.annualStatus({ ...a, due: '2026-12' }, '2026-12').level, 'maintenant');
  assert.equal(M.nextDue(3, '2026-12'), '2027-03');
  assert.equal(M.nextDue(12, '2026-12'), '2026-12');
});

test('dépenses annuelles : la plus urgente est servie d’abord', () => {
  const s = st0();
  s.annuals = [
    { id: 'loin', name: 'Taxe', cents: 60000, due: '2027-10', saved: 0 },
    { id: 'proche', name: 'Assurance', cents: 30000, due: '2027-02', saved: 0 },
  ];
  const p = M.annualPlan(s, '2026-12', 16000);
  assert.equal(p.parts[0].id, 'proche');
  assert.equal(p.parts[0].cents, 15000);
  assert.equal(p.parts[1].cents, 1000);
  assert.equal(p.short.map((a) => a.id).join(), 'loin');
});

test('répartition : les dépenses annuelles passent avant l’épargne, et la cagnotte paie la facture', () => {
  const s = st0();
  s.annuals = [{ id: 'a', name: 'Assurance', cents: 30000, due: '2027-03', saved: 0, repeat: 'annuel', active: true }];
  const plan = M.savingsPlan(s, [], '2026-12');
  assert.equal(plan.parts.find((p) => p.id === 'annuel:a').cents, 10000);
  // payée en mars avec 250 € de côté : 50 € pèsent sur le mois, l'échéance passe à l'an prochain
  s.annuals[0].saved = 25000;
  const op = { id: 'o', date: '2027-03-10', cents: 30000, sens: 'out' };
  assert.equal(M.matchAnnual(s, op).id, 'a');
  assert.deepEqual(M.payAnnual(s.annuals[0], op), { fromPot: 25000, overflow: 5000 });
  assert.equal(s.annuals[0].due, '2028-03');
  const sum = M.monthSummary(s, [op], '2027-03', '2027-03-15');
  assert.equal(sum.annualOverflow, 5000);
  assert.equal(M.isExpense(op), false);
  M.unpayAnnual(s.annuals[0], op);
  assert.equal(s.annuals[0].saved, 25000);
  assert.equal(s.annuals[0].due, '2027-03');
});

test('arbre de l’argent : les parts font le salaire', () => {
  const s = st0();
  s.recurrents.push({ id: 'r', label: 'Loyer', cents: 65000, day: 5, cat: 'loyer', active: true, since: '2026-12' });
  s.annuals = [{ id: 'a', name: 'Assurance', cents: 30000, due: '2027-03', saved: 0, active: true }];
  M.applySplit(s, M.proposeSplit(s, [], '2026-12', 0), '2026-12');
  const t = M.moneyTree(s, [], '2026-12', 0);
  assert.equal(t.parts.reduce((x, p) => x + p.cents, 0), 180000);
  // la dépense annuelle n'a plus de branche à part : son montant du mois est dans la sous-catégorie choisie
  assert.equal(t.parts.find((p) => p.id === 'annuel'), undefined);
  const fac = t.parts.find((p) => p.id === 'oblig').children.find((c) => c.cat === 'factures');
  assert.equal(fac.annual, 10000);
  s.annuals[0].cat = 'cadeaux';
  const t2 = M.moneyTree(s, [], '2026-12', 0);
  assert.equal(t2.parts.find((p) => p.id === 'loisirs').children.find((c) => c.cat === 'cadeaux').annual, 10000);
});

test('« il te reste » depuis le salaire, livrets reliés à l’onglet Épargne', () => {
  const s = st0();
  s.profile.onboarded = true;
  s.recurrents.push({ id: 'r', label: 'Loyer', cents: 65000, day: 28, cat: 'loyer', active: true, since: '2026-12' });
  const ops = [{ id: '1', date: '2026-12-03', cents: 5000, sens: 'out', cat: 'courses' }];
  const f = M.monthFlow(s, ops, '2026-12', '2026-12-19');
  assert.equal(f.base, 180000);
  assert.equal(f.reste, 175000);
  assert.equal(f.toGo[0].label, 'Loyer');
  // livret A : 100 € notés pour le coussin → le coussin affiche 100 € dans Épargne
  const acc = { id: 'la', name: 'Livret A', kind: 'livret' };
  s.accounts = [acc];
  M.noteBalance(s, acc, 100000, '2026-12-19');
  M.allocate(s, acc, 'env:coussin', 10000);
  assert.equal(M.env(s, 'coussin').saved, 10000);
  // voyage a déjà 600 € pas placés : en mettre 400 € sur le livret ne crée pas d'argent
  M.env(s, 'voyage').saved = 60000;
  M.allocate(s, acc, 'env:voyage', 40000);
  assert.equal(M.env(s, 'voyage').saved, 60000);
  assert.equal(M.unplacedSavings(s).find((x) => x.key === 'env:voyage').cents, 20000);
  let v = M.accountView(s, acc);
  assert.equal(v.gap, 50000); assert.equal(v.status, 'libre');
  // livret par défaut : l'épargne du mois virée y arrive toute seule
  M.placeHolder(s, 'env:coussin', 'la');
  M.env(s, 'coussin').saved += 20000; M.holderMoved(s, 'env:coussin', 20000);
  v = M.accountView(s, acc);
  assert.equal(v.balance, 120000); assert.equal(v.assigned, 70000);
  M.adjustInAccount(s, acc, 'env:coussin', 50000);
  assert.equal(M.accountView(s, acc).status, 'ok');
  M.noteBalance(s, acc, 100000, '2027-01-05');
  assert.equal(M.accountView(s, acc).status, 'manque');
  M.adjustInAccount(s, acc, 'env:coussin', -20000);
  assert.equal(M.accountView(s, acc).status, 'ok');
  const cc = { id: 'cc', name: 'Compte courant', kind: 'courant', noted: 70000 };
  assert.equal(M.accountView(s, cc, 65000).gap, 5000);
});

test('arbre : obligatoire, puis épargne lissée par projet, puis les autres catégories, le reste « pas encore attribué »', () => {
  const s = st0(); // salaire 1 800 €
  for (const c of s.cats) c.quota = 0;
  s.cats.find((c) => c.id === 'loyer').quota = 65000;
  s.cats.find((c) => c.id === 'courses').quota = 30000;
  s.cats.find((c) => c.id === 'shopping').quota = 20000;
  s.cats.find((c) => c.id === 'restos').quota = 15000; // « Manger dehors »
  s.envelopes.find((e) => e.id === 'imprevus').monthly = 0;
  s.envelopes.push({ id: 'v', kind: 'pot', name: 'Voyage Japon', target: 120000, end: '2027-11', saved: 0 });
  let p = M.monthPlan(s, '2026-12');
  assert.equal(p.oblig, 95000);
  assert.equal(p.savings, 10000);
  assert.equal(p.loisirs, 35000);
  assert.equal(p.alloc.restos, 15000);
  assert.equal(p.alloc.shopping, 20000);
  assert.equal(p.free, 40000); // ce qui reste, attribué nulle part
  assert.equal(p.alloc.plaisirs, 0); // « Plaisirs » : une sous-catégorie comme les autres
  const t = M.moneyTree(s, [], '2026-12');
  assert.equal(t.parts.reduce((x, y) => x + y.cents, 0), 180000);
  assert.equal(t.parts.find((x) => x.id === 'marge').cents, 40000);
  assert.equal(t.parts.find((x) => x.id === 'epargne').children[0].cents, 10000);
  // pas assez pour tout : rien n'est rogné en douce, le manque est montré pour qu'on choisisse où le prendre
  s.profile.salary = 118000;
  p = M.monthPlan(s, '2026-12');
  assert.equal(p.alloc.restos, 15000); assert.equal(p.alloc.shopping, 20000); assert.equal(p.free, 0);
  assert.equal(p.deficit, 22000);
  M.applyMoves(s, '2026-12', 'month', 'take', [{ key: 'cat:shopping', cents: 20000 }, { key: 'env:v', cents: 2000 }]);
  assert.equal(M.monthPlan(s, '2026-12').deficit, 0);
  assert.equal(M.monthPlan(s, '2027-01').alloc.shopping, 20000); // ce mois-ci seulement
  // salaire trop court : comblé par l'épargne déjà faite
  s.months = {};
  s.profile.salary = 100000;
  assert.equal(M.budgetBalance(s, '2026-12').deficit, 40000);
  M.env(s, 'coussin').saved = 50000;
  M.coverDeficit(s, '2026-12', 'coussin', 40000);
  assert.equal(M.budgetBalance(s, '2026-12').deficit, 0);
});

test('budget dépassé : la différence est prise où on veut, ce mois-ci seulement', () => {
  const s = st0();
  for (const c of s.cats) c.quota = 0;
  s.cats.find((c) => c.id === 'courses').quota = 30000;
  s.cats.find((c) => c.id === 'shopping').quota = 20000;
  const ops = [{ id: '1', date: '2026-12-10', cents: 35000, sens: 'out', cat: 'courses' }];
  const src = M.overspendSources(s, ops, '2026-12', '2026-12-20', 'courses');
  assert.ok(src.some((x) => x.key === 'env:imprevus'));
  assert.ok(!src.some((x) => x.key === 'cat:courses'));
  M.coverOverspend(s, '2026-12', 'courses', [{ key: 'cat:shopping', cents: 3000 }, { key: 'env:imprevus', cents: 2000 }]);
  const sum = M.monthSummary(s, ops, '2026-12', '2026-12-20');
  assert.equal(sum.cats.find((c) => c.id === 'courses').left, 0);
  assert.equal(sum.cats.find((c) => c.id === 'shopping').quota, 17000);
  assert.equal(M.savingsPlan(s, ops, '2026-12').parts.find((p) => p.id === 'imprevus').cents, 1000);
  // le mois suivant : retour aux montants par défaut
  assert.equal(M.monthSummary(s, [], '2027-01', '2027-01-02').cats.find((c) => c.id === 'courses').quota, 30000);
  // le paiement est corrigé à 32 € de moins : 30 € ne servent plus, on propose de les rendre
  ops[0].cents = 32000;
  const back = M.raisedBack(s, ops, '2026-12', '2026-12-20');
  assert.deepEqual(back.map((x) => [x.id, x.cents, x.back]), [['courses', 3000, 32000]]);
  M.giveBack(s, '2026-12', 'courses', 3000, [{ key: 'cat:shopping', cents: 3000 }]);
  assert.equal(M.quotaOf(s, M.catById(s, 'courses'), '2026-12'), 32000);
  assert.equal(M.quotaOf(s, M.catById(s, 'shopping'), '2026-12'), 20000);
  assert.deepEqual(M.raisedBack(s, ops, '2026-12', '2026-12-20'), []);
});

test('tous les X mois, et objectif d’épargne qui se recalcule', () => {
  const a = { id: 'x', name: 'Ramonage', cents: 12000, due: '2027-02', repeat: 'mois', every: 3, saved: 0, active: true, smooth: true };
  assert.equal(M.annualStatus(a, '2026-12').monthly, 4000);
  assert.deepEqual(M.schedule(a, '2026-12', 12).map((x) => x.ym), ['2027-02', '2027-05', '2027-08', '2027-11']);
  M.payAnnual(a, { id: 'o', date: '2027-02-03', cents: 12000, sens: 'out' });
  assert.equal(a.due, '2027-05');
  const s = st0();
  const v = { id: 'voy', kind: 'pot', name: 'Voyage', target: 120000, end: '2027-12', saved: 0 };
  s.envelopes.push(v);
  assert.equal(M.potMonthly(s, v, '2027-01'), 10000);
  v.saved = 90000; v.target = 150000; // au bout de 9 mois, objectif relevé
  assert.equal(M.potMonthly(s, v, '2027-10'), 20000);
});

test('migration vers le format 3 : dépenses annuelles ajoutées sans rien perdre', () => {
  const old = M.defaultState(new Date('2026-12-01'));
  old.v = 2; delete old.annuals; delete old.flags; delete old.plan.annual; old.profile.salary = 123400;
  const { st } = M.migrateState(old, []);
  assert.equal(st.v, M.STATE_VERSION);
  assert.deepEqual(st.annuals, []);
  assert.equal(st.plan.annual, 0);
  assert.equal(st.profile.salary, 123400);
});

test('factures variables : périodes irrégulières, part fixe, date de prélèvement', () => {
  // gaz (part qui varie) + électricité 35 €/mois sur la même facture
  const a = { id: 'g', name: 'Gaz et électricité', repeat: 'variable', fixed: 3500, saved: 0, active: true, bills: [
    { from: '2026-01-07', to: '2026-04-07', cents: 48000, paid: true },
    { from: '2026-04-08', to: '2026-06-08', cents: 9000, billed: '2026-06-09', paid: true },
    { from: '2026-06-09', to: '2026-08-08', cents: 7100, billed: '2026-09-11', paid: true },
    { from: '2026-08-09', to: '2026-10-08', cents: 7700, billed: '2026-10-15', paid: true },
    { from: '2026-10-09', to: '2026-12-08', cents: 29000, billed: '2027-01-02', paid: false },
  ] };
  const r = M.billRhythm(a);
  assert.equal(r.length, 61);
  assert.equal(r.delay, 16);
  const next = M.predictBills(a, 6);
  // la facture déjà reçue, prélevée le 2 janvier : 290 € + 2 mois d'électricité
  assert.equal(next[0].known, true);
  assert.equal(next[0].date, '2027-01-02');
  assert.equal(next[0].cents, 29000 + 7000);
  // l'hiver suivant coûte plus que l'été
  const winter = next[1].cents, summer = next.find((b) => b.from.slice(5, 7) === '06' || b.from.slice(5, 7) === '07').cents;
  assert.ok(winter > 30000 && summer < 20000, `${winter} / ${summer}`);
  M.refreshVariable(a);
  assert.equal(a.due, '2027-01');
  const s = M.annualStatus(a, '2026-12');
  assert.equal(s.next, 36000);
  assert.equal(s.monthsLeft, 1);
  assert.equal(s.level, 'facture');
  assert.equal(s.monthly, 0); // pas de mise de côté : comptée le mois de la facture
  // une facture variable n'est plus proposée comme « dépense annuelle » au classement
  assert.equal(M.matchAnnual({ annuals: [a] }, { date: '2027-01-02', cents: 36000, sens: 'out' }), null);
  // la facture prélevée devient une vraie facture ; la suivante est prévue
  M.recordBill(a, next[0], 36000);
  assert.equal(a.bills.find((b) => b.from === '2026-10-09').paid, true);
  assert.equal(a.cents, winter);
});

test('gaz lissé : la moyenne sur 12 mois chaque mois, la vraie facture payée par la réserve', () => {
  const st = M.defaultState(new Date('2026-12-01'));
  st.profile.salary = 200000;
  st.recurrents.push({ id: 'r1', label: 'Forfait', cents: 2000, day: 5, cat: 'mobile', active: true, since: '2026-12' });
  const a = { id: 'g', name: 'Gaz et électricité', repeat: 'variable', fixed: 3500, active: true, cat: 'gaz', autoFrom: '2026-12', bills: [
    { from: '2026-01-07', to: '2026-04-07', cents: 48000, billed: '2026-04-20', paid: true },
    { from: '2026-04-08', to: '2026-06-08', cents: 9000, billed: '2026-06-09', paid: true },
    { from: '2026-06-09', to: '2026-08-08', cents: 7100, billed: '2026-09-11', paid: true },
    { from: '2026-08-09', to: '2026-10-08', cents: 7700, billed: '2026-10-15', paid: true },
    { from: '2026-10-09', to: '2026-12-08', cents: 29000, billed: '2027-01-02', paid: false },
  ] };
  st.annuals.push(a);
  M.startSmooth(a, '2026-12');
  const avg = M.smoothAvg(a, '2026-12');
  // la moyenne sur les 12 derniers mois : (480 + 90 + 71 + 77 + 290 €, ramenés à 365 jours) + 35 € × 12, ÷ 12 ≈ 120 €
  assert.ok(avg > 10500 && avg < 13500, String(avg));
  const gaz = st.cats.find((c) => c.id === 'gaz');
  for (const m of ['2026-12', '2027-01', '2027-03']) assert.ok(Math.abs(M.quotaOf(st, gaz, m) - avg) < 1500, m);
  // dans l'arbre : le gaz chaque mois, à sa moyenne
  for (const m of ['2026-12', '2027-03']) {
    const ob = M.moneyTree(st, [], m).parts.find((p) => p.id === 'oblig');
    assert.ok(ob.children.find((c) => c.cat === 'gaz').cents > 10000, m);
  }
  // la réserve démarre avec ce qui est resté depuis la dernière facture (novembre), plus décembre
  assert.equal(a.reserveStart, avg);
  assert.equal(M.smoothReserve(a, '2026-12'), 2 * avg);
  // le budget du mois compte la moyenne, pas la facture
  const due = M.dueRecurrents(st, '2027-01-03');
  const g = due.find((d) => d.op.billOf === 'g');
  assert.equal(g.op.cents, 36000);
  assert.equal(g.op.kind, 'facture');
  assert.ok(due.some((d) => d.op.recId === 'r1'));
  const ops = [{ id: 'x', ...g.op }];
  M.recordBill(a, g.bill, 36000);
  const jan = M.monthSummary(st, ops, '2027-01', '2027-01-03');
  const gj = jan.cats.find((c) => c.id === 'gaz');
  assert.equal(gj.spent, M.smoothAvg(a, '2027-01'));
  // la réserve paie la facture
  assert.equal(M.smoothReserve(a, '2027-01'), 2 * avg + M.smoothAvg(a, '2027-01') - 36000);
  // la répartition réserve la moyenne chaque mois
  assert.ok(M.proposeSplit(st, [], '2027-03').billsTotal > 10000);
  // les anciennes factures (avant la mise en place) ne sont pas ajoutées
  assert.equal(M.dueRecurrents(st, '2026-12-19').filter((d) => d.op.billOf).length, 0);
});

test('format 6 : le gaz passe en lissé, les factures déjà ajoutées sortent du budget du mois', () => {
  const old = M.defaultState(new Date('2026-12-01'));
  old.v = 5;
  old.annuals = [{ id: 'g', name: 'Gaz', repeat: 'variable', fixed: 0, active: true, cat: 'gaz', bills: [{ from: '2026-08-01', to: '2026-09-30', cents: 10000, billed: '2026-10-10', paid: true }] }];
  const ops = [{ id: 'b', date: '2026-12-02', cents: 9000, sens: 'out', origin: 'recurrent', cat: 'gaz', billOf: 'g' }];
  const { st, fixed } = M.migrateState(old, ops, new Date('2026-12-20'));
  assert.equal(st.v, M.STATE_VERSION);
  assert.equal(st.annuals[0].smoothFrom, '2026-12');
  assert.equal(ops[0].kind, 'facture');
  assert.ok(fixed.includes(ops[0]));
});

test('format 5 : récurrents reliés aux nouvelles sous-catégories, cagnotte du gaz vers le coussin', () => {
  const old = M.defaultState(new Date('2026-12-01'));
  old.v = 4;
  old.recurrents = [
    { id: 'a', label: 'Forfait téléphone', cents: 2000, day: 5, cat: 'factures', active: true },
    { id: 'b', label: 'Box internet', cents: 3000, day: 8, cat: 'factures', active: true },
    { id: 'c', label: 'Netflix', cents: 1300, day: 2, cat: 'autre', active: true },
    { id: 'd', label: 'Loyer', cents: 65000, day: 1, cat: 'loyer', active: true },
    { id: 'e', label: 'Assurance habitation', cents: 1500, day: 1, cat: 'factures', active: true },
  ];
  old.annuals = [{ id: 'g', name: 'Gaz et électricité', repeat: 'variable', saved: 12000, active: true, bills: [] }];
  const { st } = M.migrateState(old, [], new Date('2026-12-19'));
  const cat = (id) => st.recurrents.find((r) => r.id === id).cat;
  assert.equal(st.v, M.STATE_VERSION);
  assert.deepEqual(['a', 'b', 'c', 'd', 'e'].map(cat), ['mobile', 'wifi', 'abonnements', 'loyer', 'factures']);
  assert.equal(st.annuals[0].cat, 'gaz');
  assert.equal(st.annuals[0].autoFrom, '2026-12');
  assert.equal(st.annuals[0].saved, 0);
  assert.equal(st.envelopes.find((e) => e.id === 'coussin').saved, 12000);
});

test('format 4 : trois familles, rien ne se perd', () => {
  const old = M.defaultState(new Date('2026-12-01'));
  // un état 1.1 tel qu'il était (anciennes familles)
  old.v = 3;
  old.cats = [
    { id: 'courses', name: 'Courses', fam: 'facult', quota: 29000 }, { id: 'sorties', name: 'Sorties', fam: 'facult', quota: 11000 },
    { id: 'abonnements', name: 'Abonnements', fam: 'facult', quota: 7000 }, { id: 'sante', name: 'Santé', fam: 'imprevu', quota: 0 },
    { id: 'imprevus', name: 'Imprévus', fam: 'imprevu', quota: 0 }, { id: 'autre', name: 'Autre', fam: 'facult', quota: 3500 },
    { id: 'loyer', name: 'Loyer', fam: 'oblig', quota: 65000 }, { id: 'cadeaux', name: 'Cadeaux et fêtes', fam: 'saison', quota: 6000 },
    { id: 'vacances', name: 'Vacances', fam: 'saison', quota: 10000 }, { id: 'c-x', name: 'Coiffeur', fam: 'facult', quota: 2000 },
  ];
  old.envelopes = [{ id: 'coussin', kind: 'coussin', name: 'Coussin pour imprévus', saved: 50000, target: 0 }, { id: 'impots', kind: 'impots', name: 'Impôts de septembre', saved: 0 }, { id: 'invest', kind: 'invest', name: 'Investir sur le long terme', saved: 0 }];
  const ops = [{ id: '1', date: '2026-11-03', cents: 4500, sens: 'out', cat: 'imprevus' }, { id: '2', date: '2026-11-04', cents: 3000, sens: 'out', cat: 'c-x' }];
  const { st } = M.migrateState(old, ops);
  const fam = (id) => st.cats.find((c) => c.id === id)?.fam;
  assert.equal(st.v, M.STATE_VERSION);
  assert.equal(fam('courses'), 'oblig');
  assert.equal(fam('sorties'), 'loisirs');
  assert.equal(fam('cadeaux'), 'loisirs');
  assert.equal(fam('c-x'), 'loisirs');
  assert.equal(fam('imprevus'), 'oblig'); // utilisée par un paiement : gardée
  assert.equal(fam('vacances'), undefined); // jamais utilisée : devient l'enveloppe Voyage
  assert.equal(st.envelopes.find((e) => e.id === 'voyage').monthly, 10000);
  assert.equal(st.envelopes.find((e) => e.id === 'coussin').saved, 50000);
  assert.equal(st.envelopes.find((e) => e.id === 'coussin').name, 'Coussin de sécurité');
  assert.ok(st.envelopes.find((e) => e.id === 'imprevus'));
  assert.ok(st.cats.find((c) => c.id === 'gaz' && c.fam === 'oblig'));
  assert.ok(st.cats.every((c) => c.fam === 'oblig' || c.fam === 'loisirs'));
  assert.equal(st.cats.find((c) => c.id === 'courses').quota, 29000);
});

test('il te reste : obligatoire + loisirs, le loyer pas encore passé est réservé', () => {
  const s = st0();
  s.recurrents.push({ id: 'r', label: 'Loyer', cents: 65000, day: 5, cat: 'loyer', active: true, since: '2026-12' });
  const split = M.proposeSplit(s, [], '2026-12', 0);
  M.applySplit(s, split, '2026-12');
  assert.equal(s.cats.find((c) => c.id === 'loyer').quota, 65000);
  assert.ok(s.cats.find((c) => c.id === 'courses').quota > 0);
  const sum = M.monthSummary(s, [], '2026-12', '2026-12-02');
  assert.equal(sum.reste, sum.freeQuota - 65000); // le loyer du 5 n'est pas disponible
  // une dépense payée avec l'épargne Imprévus ne touche pas au budget
  const e = M.env(s, 'imprevus'); e.saved = 10000;
  const op = { id: 'x', date: '2026-12-03', cents: 4000, sens: 'out' };
  M.payFromEnvelope(e, op);
  assert.equal(e.saved, 6000);
  assert.equal(M.monthSummary(s, [op], '2026-12', '2026-12-04').reste, sum.reste);
  const plan = M.savingsPlan(s, [], '2026-12', 0);
  assert.equal(plan.parts.find((p) => p.id === 'imprevus').cents, 3000);
});

test('paiements récurrents : le budget les voit, ils suivent leur sous-catégorie, un disparu revient', () => {
  const st = M.defaultState(new Date('2026-12-01'));
  st.recurrents = [
    { id: 'loy', label: 'Loyer', cents: 65000, day: 5, cat: 'loyer', active: true, since: '2026-12' },
    { id: 'box', label: 'Box', cents: 3000, day: 28, cat: 'factures', active: true, since: '2026-12' },
  ];
  // le 19 : le loyer (le 5) est ajouté, la box (le 28) pas encore
  const due = M.dueRecurrents(st, '2026-12-19', []);
  assert.deepEqual(due.map((d) => d.op.recId), ['loy']);
  const ops = due.map((d, i) => ({ id: 'o' + i, ...d.op }));
  for (const d of due) st.recDone[d.key] = true;
  const s = M.monthSummary(st, ops, '2026-12', '2026-12-19');
  assert.equal(s.cats.find((c) => c.id === 'loyer').spent, 65000);
  const rs = M.recStatus(st, ops, '2026-12', '2026-12-19');
  assert.equal(rs.find((x) => x.r.id === 'loy').state, 'passe');
  assert.equal(rs.find((x) => x.r.id === 'box').state, 'prevu');
  assert.equal(rs.find((x) => x.r.id === 'box').date, '2026-12-28');
  // le paiement du loyer a disparu (sans suppression à la main) : il est remis
  assert.deepEqual(M.dueRecurrents(st, '2026-12-19', []).map((d) => d.op.recId), ['loy']);
  // supprimé exprès : il ne revient pas
  st.recDone['loy|2026-12'] = 'deleted';
  assert.equal(M.dueRecurrents(st, '2026-12-19', []).length, 0);
  // relié à une autre sous-catégorie : le paiement du mois suit
  st.recurrents[0].cat = 'c-logement';
  const moved = M.syncRecurrentOps(st, ops, '2026-12');
  assert.equal(moved.length, 1);
  assert.equal(ops[0].cat, 'c-logement');
});

test('tableau de bord : factures à venir, mois serrés, catégories qui s’emballent', () => {
  const st = M.defaultState(new Date('2026-12-01'));
  st.profile.salary = 150000;
  st.plan.savings = 20000;
  for (const c of st.cats) c.quota = 0;
  st.cats.find((c) => c.id === 'courses').quota = 30000;
  st.cats.find((c) => c.id === 'shopping').quota = 10000;
  st.cats.find((c) => c.id === 'restos').quota = 10000;
  st.cats.find((c) => c.id === 'loyer').quota = 65000;
  st.recurrents.push({ id: 'loy', label: 'Loyer', cents: 65000, day: 28, cat: 'loyer', active: true, since: '2026-12' });
  st.annuals.push({ id: 'g', name: 'Gaz et électricité', repeat: 'variable', fixed: 3500, active: true, cat: 'gaz', autoFrom: '2026-12', bills: [
    { from: '2026-01-07', to: '2026-04-07', cents: 48000, billed: '2026-04-20', paid: true },
    { from: '2026-04-08', to: '2026-06-08', cents: 9000, billed: '2026-06-09', paid: true },
    { from: '2026-06-09', to: '2026-08-08', cents: 7100, billed: '2026-09-11', paid: true },
    { from: '2026-08-09', to: '2026-10-08', cents: 7700, billed: '2026-10-15', paid: true },
    { from: '2026-10-09', to: '2026-12-08', cents: 29000, billed: '2027-01-02', paid: false },
  ] });
  st.annuals.push({ id: 'aa', name: 'Assurance auto', repeat: 'annuel', cents: 30000, due: '2027-01', saved: 0, active: true });
  // les 30 prochains jours : loyer le 28, gaz le 2 janvier, assurance en janvier
  const up = M.upcoming(st, [], '2026-12-19', 30);
  assert.deepEqual(up.map((u) => u.label), ['Loyer', 'Assurance auto', 'Gaz et électricité']);
  assert.equal(up.find((u) => u.kind === 'bill').cents, 36000);
  // janvier est serré : gaz 360 € + assurance pas prête, en plus du train de vie habituel
  const tight = M.tightMonths(st, [], '2026-12-19');
  const jan = tight.find((t) => t.ym === '2027-01');
  assert.ok(jan && jan.gap > 0, JSON.stringify(tight));
  assert.ok(jan.causes.some((c) => c.label.startsWith('Gaz et électricité')), JSON.stringify(jan.causes)); // lissage pas encore démarré : réserve vide
  st.profile.salary = 170000; // assez pour les loisirs (la règle de l'arbre les sert après l'obligatoire et l'épargne)
  // le 5 du mois, 60 % du shopping déjà parti : ça va trop vite ; restos dépassé
  const ops = [
    { id: '1', date: '2026-12-03', cents: 6000, sens: 'out', cat: 'shopping' },
    { id: '2', date: '2026-12-04', cents: 12000, sens: 'out', cat: 'restos' },
  ];
  const pace = M.catPace(st, ops, '2026-12-05');
  assert.equal(pace[0].cat.id, 'restos');
  assert.equal(pace[0].why, 'over');
  assert.equal(pace.find((p) => p.cat.id === 'shopping').why, 'fast');
  // le loyer (paiement fixe) n'est jamais signalé comme « ça part vite »
  assert.equal(M.catPace(st, [{ id: '3', date: '2026-12-02', cents: 65000, sens: 'out', cat: 'loyer', recId: 'loy' }], '2026-12-05').length, 0);
});

test('dépense annuelle lissée sur l’année : 1/12 chaque mois, la cagnotte paie tout', () => {
  const s = st0();
  s.annuals = [{ id: 'ass', name: 'Assurance', cents: 60000, due: '2027-01', repeat: 'annuel', saved: 0, active: true, cat: 'factures', smooth: true }];
  const st = M.annualStatus(s.annuals[0], '2026-12');
  assert.equal(st.monthly, 5000);
  assert.equal(st.missing, 0);
  assert.equal(st.advance, 50000);
  // le mois de l'échéance, on continue à 1/12, pas le montant entier
  assert.equal(M.annualPlan(s, '2027-01').parts[0].cents, 5000);
  assert.equal(M.annualPlan(s, '2027-01').dueNowMissing, 0);
  // sans lissage, il faudrait tout mettre de côté en décembre
  s.annuals[0].smooth = false;
  assert.equal(M.annualStatus(s.annuals[0], '2026-12').monthly, 60000);
  s.annuals[0].smooth = true;
  s.annuals[0].saved = 10000;
  const op = { id: 'o', date: '2027-01-10', cents: 60000, sens: 'out' };
  const r = M.payAnnual(s.annuals[0], op);
  assert.equal(r.overflow, 0);
  assert.equal(s.annuals[0].saved, -50000);
  assert.equal(s.annuals[0].due, '2028-01');
});

test('répartition par défaut : un budget changé ce mois-ci revient au défaut le mois suivant, l’arbre reste juste', () => {
  const s = st0();
  const sum = (ym) => M.moneyTree(s, [], ym).parts.reduce((t, p) => t + p.cents, 0);
  const courses = M.catById(s, 'courses');
  const def = courses.quota;
  s.months['2026-12'] = { adjust: { courses: 5000 } }; // 50 € de plus ce mois-ci seulement
  assert.equal(M.quotaOf(s, courses, '2026-12'), def + 5000);
  assert.equal(M.quotaOf(s, courses, '2027-01'), def);
  assert.ok(sum('2026-12') <= s.profile.salary, 'l’arbre ne dépasse pas le salaire');
  assert.equal(M.monthPlan(s, '2026-12').free, M.monthPlan(s, '2027-01').free - 5000);
});

test('catégories ajoutées : une nouvelle catégorie a sa branche dans l’arbre, la redistribution est libre', () => {
  const s = st0();
  s.families.push({ id: 'f-anim', name: 'Animaux', help: '', color: 'mint' });
  s.cats.push({ id: 'c-croq', name: 'Croquettes', fam: 'f-anim', quota: 4000, color: 'mint' });
  M.catById(s, 'shopping').quota = 10000;
  M.catById(s, 'plaisirs').quota = 5000;
  const t = M.moneyTree(s, [], '2026-12');
  const anim = t.parts.find((p) => p.id === 'f-anim');
  assert.equal(anim.cents, 4000);
  assert.equal(anim.children[0].label, 'Croquettes');
  // 100 € de plus pour un projet ce mois-ci : 30 sur Plaisirs, 20 sur Croquettes, 50 sur Shopping
  const before = M.monthPlan(s, '2026-12');
  M.shiftLine(s, '2026-12', 'month', 'env:coussin', 10000);
  M.applyMoves(s, '2026-12', 'month', 'take', [{ key: 'cat:plaisirs', cents: 3000 }, { key: 'cat:c-croq', cents: 2000 }, { key: 'cat:shopping', cents: 5000 }]);
  const after = M.monthPlan(s, '2026-12');
  assert.equal(after.savings, before.savings + 10000);
  assert.equal(after.alloc['c-croq'], 2000);
  assert.equal(after.alloc.plaisirs, before.alloc.plaisirs - 3000);
  assert.equal(M.moneyTree(s, [], '2026-12').parts.reduce((x, p) => x + p.cents, 0), s.profile.salary);
});

test('changer un budget repart du montant affiché : pas de décalage qui traîne', () => {
  const s = st0();
  const X = M.catById(s, 'shopping'), Y = M.catById(s, 'sorties'), Z = M.catById(s, 'restos');
  X.quota = 10000; Y.quota = 5000; Z.quota = 8000;
  const ym = '2026-12';
  const q = (c) => M.quotaOf(s, c, ym);
  // X : 100 → 120 ce mois-ci, en prenant 20 sur Y (50 → 30)
  M.applyMoves(s, ym, 'month', 'take', [{ key: 'cat:sorties', cents: 2000 }]);
  M.setLine(s, ym, 'month', 'cat:shopping', 12000);
  assert.equal(q(X), 12000); assert.equal(q(Y), 3000);
  // Y affiché 30 → 70 (pour tous les mois) : 40 € à trouver, pris sur Z
  M.applyMoves(s, ym, 'default', 'take', [{ key: 'cat:restos', cents: 4000 }]);
  M.setLine(s, ym, 'default', 'cat:sorties', 7000);
  assert.equal(q(Y), 7000); // et pas 50
  assert.equal(q(Z), 4000);
  assert.equal(q(X), 12000);
  assert.equal(M.quotaOf(s, Y, '2027-01'), 7000);
  // la même chose ce mois-ci seulement
  const s2 = st0();
  const Y2 = M.catById(s2, 'sorties'); Y2.quota = 5000; M.catById(s2, 'restos').quota = 8000;
  M.applyMoves(s2, ym, 'month', 'take', [{ key: 'cat:sorties', cents: 2000 }]);
  M.applyMoves(s2, ym, 'month', 'take', [{ key: 'cat:restos', cents: 4000 }]);
  M.setLine(s2, ym, 'month', 'cat:sorties', 7000);
  assert.equal(M.quotaOf(s2, Y2, ym), 7000);
  assert.equal(M.quotaOf(s2, Y2, '2027-01'), 5000);
  // « Plaisirs » est une sous-catégorie comme les autres
  assert.ok(M.moveSources(s, [], ym, { dir: 'give' }).some((r) => r.key === 'cat:plaisirs'));
});

test('projet à montant fixe, « ce mois-ci je mets plus » financé par une rentrée d’argent en plus', () => {
  const s = st0();
  s.profile.salary = 200000;
  const ym = '2026-12';
  const e = { id: 'e-moto', kind: 'pot', name: 'Moto', monthly: 5000, saved: 0 };
  s.envelopes.push(e);
  assert.equal(M.potMonthly(s, e, ym), 5000);
  const before = M.monthPlan(s, ym);
  // une prime de 300 € reçue ce mois-ci : proposée comme source, avec ce qui n'est pas encore placé
  const ops = [{ id: 'p', date: '2026-12-10', cents: 30000, sens: 'in', kind: 'revenu', income: 'virement' }, { id: 's', date: '2026-12-01', cents: 200000, sens: 'in', kind: 'revenu', income: 'salaire' }];
  const inc = M.moveSources(s, ops, ym, { scope: 'month', dir: 'take', exclude: ['env:e-moto'] }).find((r) => r.type === 'income');
  assert.ok(inc); assert.equal(inc.cur, 30000);
  // Moto : 50 → 250 ce mois-ci, les 200 € pris sur la prime
  M.applyMoves(s, ym, 'month', 'take', [{ key: 'income:extra', cents: 20000 }]);
  M.setLine(s, ym, 'month', 'env:e-moto', 25000);
  const after = M.monthPlan(s, ym);
  assert.equal(after.projects.find((p) => p.id === 'e-moto').cents, 25000);
  assert.equal(after.extra, 20000);
  assert.equal(after.free, before.free); // rien pris ailleurs
  assert.equal(M.freeIncome(s, ops, ym), 10000);
  assert.equal(M.moneyTree(s, ops, ym).salary, 220000);
  // le mois prochain : retour aux 50 €
  assert.equal(M.monthPlan(s, '2027-01').projects.find((p) => p.id === 'e-moto').cents, 5000);
  // pas de source « rentrée » quand on fixe un montant par défaut
  assert.ok(!M.moveSources(s, ops, ym, { scope: 'default', dir: 'take' }).some((r) => r.type === 'income'));
});

test('préparer un mois à venir : le changement ne touche que ce mois-là', () => {
  const s = st0();
  s.profile.salary = 200000;
  const C = M.catById(s, 'courses'), Sh = M.catById(s, 'shopping');
  C.quota = 25000; Sh.quota = 7500;
  const now = '2026-12', jan = '2027-01';
  // janvier : Courses 250 → 300, 50 € pris sur Shopping, pour janvier seulement
  const src = M.moveSources(s, [], jan, { scope: 'month', dir: 'take', exclude: ['cat:courses'] });
  assert.equal(src.find((r) => r.key === 'cat:shopping').max, 7500);
  M.applyMoves(s, jan, 'month', 'take', [{ key: 'cat:shopping', cents: 5000 }]);
  M.setLine(s, jan, 'month', 'cat:courses', 30000);
  assert.equal(M.quotaOf(s, C, jan), 30000);
  assert.equal(M.quotaOf(s, Sh, jan), 2500);
  assert.equal(M.quotaOf(s, C, now), 25000);
  assert.equal(M.quotaOf(s, Sh, now), 7500);
  assert.equal(M.quotaOf(s, C, '2027-02'), 25000);
  assert.equal(M.monthPlan(s, jan).free, M.monthPlan(s, now).free);
});

test('arbre : dans chaque catégorie, les sous-catégories vont de la plus grosse à la plus petite', () => {
  const s = st0();
  s.profile.salary = 250000;
  for (const p of M.moneyTree(s, [], '2026-12').parts) for (let i = 1; i < p.children.length; i++) assert.ok(p.children[i - 1].cents >= p.children[i].cents, p.id);
});

test('format 11 : « Plaisirs » garde ce qu’elle recevait, puis se change et se supprime comme les autres', () => {
  const s = st0();
  s.profile.salary = 250000;
  s.v = 10;
  const before = M.monthPlan(s, '2026-12').free; // avant : le reste allait dans Plaisirs
  const { st } = M.migrateState(s, [], new Date('2026-12-21T10:00:00'));
  assert.equal(st.v, 11);
  assert.equal(M.catById(st, 'plaisirs').quota, before);
  assert.equal(M.monthPlan(st, '2026-12').free, 0);
  // supprimée : pas recréée au prochain chargement
  st.cats = st.cats.filter((c) => c.id !== 'plaisirs');
  const again = M.migrateState(st, [], new Date('2026-12-22T10:00:00')).st;
  assert.ok(!again.cats.some((c) => c.id === 'plaisirs'));
  assert.equal(M.monthPlan(again, '2026-12').free, before);
});

test('mois à venir : projection comme si chaque mois se passait comme prévu', () => {
  const s = st0();
  s.profile.salary = 200000;
  s.envelopes.push({ id: 'v', kind: 'pot', name: 'Japon', target: 120000, end: '2027-11', saved: 0 });
  s.annuals = [{ id: 'ass', name: 'Assurance', cents: 60000, due: '2027-03', repeat: 'annuel', saved: 0, active: true, cat: 'factures' }];
  M.catById(s, 'plaisirs').quota += M.monthPlan(s, '2026-12').free;
  try {
    M.setBaseMonth('2026-12');
    const dec = M.monthPlan(s, '2026-12');
    for (const ym of ['2027-01', '2027-02']) {
      const p = M.monthPlan(s, ym);
      assert.equal(p.deficit, 0, ym); // sans projection : 110 € puis 420 € « manquants »
      assert.equal(p.savings, dec.savings, ym);
      assert.equal(p.annualTotal, dec.annualTotal, ym);
    }
    // l'assurance est payée en mars : ce qu'on mettait de côté pour elle se libère
    assert.equal(M.monthPlan(s, '2027-04').annualTotal, 5000 + 500);
    assert.ok(M.monthPlan(s, '2027-04').free > 0);
    // le vrai état n'est pas touché
    assert.equal(s.envelopes.find((e) => e.id === 'v').saved, 0);
    assert.equal(s.annuals[0].saved, 0);
  } finally { M.setBaseMonth(null); }
});

// ===================== épargne : scénarios d'usage =====================
const goalSt = () => {
  const s = st0(); s.profile.salary = 200000;
  s.envelopes.push({ id: 'jp', kind: 'pot', name: 'Japon', target: 120000, end: '2027-11', saved: 0 });
  return s;
};
const virer = (s, ym) => { // « C'est fait, j'ai fait les virements »
  const plan = M.savingsPlan(s, [], ym);
  for (const p of plan.parts) { if (p.annual) { const a = s.annuals.find((x) => x.id === p.annual); a.saved = (a.saved || 0) + p.cents; } else M.env(s, p.id).saved += p.cents; }
  s.months[ym] = { ...(s.months[ym] || {}), saved: true, savedTotal: plan.total, savedParts: plan.parts };
  return plan;
};

test('épargne : objectif + date, 12 mois de virements → objectif atteint pile à la date', () => {
  const s = goalSt();
  let ym = '2026-12';
  const seen = [];
  for (let i = 0; i < 12; i++) { seen.push(M.potMonthly(s, M.env(s, 'jp'), ym)); virer(s, ym); ym = M.addMonths(ym, 1); }
  assert.deepEqual([...new Set(seen)], [10000]); // 1 200 € sur 12 mois : 100 € chaque mois, jamais plus
  assert.equal(M.env(s, 'jp').saved, 120000);
  assert.equal(M.potMonthly(s, M.env(s, 'jp'), '2027-12'), 0); // atteint : plus rien demandé
  assert.equal(M.goalLate(M.env(s, 'jp'), '2027-12'), 0);
});

test('épargne : un mois sauté se rattrape sur les mois restants, sans à-coup', () => {
  const s = goalSt();
  virer(s, '2026-12'); // 100
  // janvier oublié
  const feb = M.potMonthly(s, M.env(s, 'jp'), '2027-02');
  assert.equal(feb, 11000); // 1 100 restants sur 10 mois
  virer(s, '2027-02');
  assert.equal(M.potMonthly(s, M.env(s, 'jp'), '2027-03'), 11000); // stable ensuite
});

test('épargne : après les virements du mois, un ajout ne change que les mois suivants', () => {
  const s = goalSt();
  const ym = '2026-12';
  virer(s, ym);
  const before = M.monthPlan(s, ym);
  M.env(s, 'jp').saved += 22000; // 220 € ajoutés en plus
  const after = M.monthPlan(s, ym);
  assert.equal(after.projects.find((p) => p.id === 'jp').cents, 10000); // décembre garde ses 100 €
  assert.equal(after.free, before.free);
  assert.equal(M.potMonthly(s, M.env(s, 'jp'), '2027-01'), 8000); // (1200−320) ÷ 11
});

test('épargne : payer avec l’épargne d’un projet daté ne fait pas remonter le montant par mois', () => {
  const s = goalSt();
  for (const ym of ['2026-12', '2027-01', '2027-02']) virer(s, ym); // 300 €
  const e = M.env(s, 'jp');
  const per = M.potMonthly(s, e, '2027-03');
  const op = { id: 'billet', date: '2027-03-02', cents: 25000, sens: 'out' };
  M.payFromEnvelope(e, op, s);
  assert.equal(e.saved, 5000);
  assert.equal(e.target, 120000); // l'objectif choisi ne change pas
  assert.equal(e.spent, 25000); // ce qui est dépensé pour le projet compte comme atteint
  assert.equal(M.potMonthly(s, e, '2027-03'), per); // toujours 100 €
  // annulé : tout revient
  M.unpayFromEnvelope(e, op, s);
  assert.equal(e.saved, 30000); assert.equal(e.target, 120000); assert.equal(e.spent, 0);
  // le coussin, lui, garde son objectif : il se reconstitue
  const c = M.env(s, 'coussin'); c.saved = 50000; c.target = 300000;
  M.payFromEnvelope(c, { id: 'x', date: '2027-03-03', cents: 20000, sens: 'out' }, s);
  assert.equal(c.target, 300000); assert.equal(c.saved, 30000);
});

test('épargne : payer plus que ce qui est de côté ne rend que ce qui avait été pris', () => {
  const s = goalSt();
  const e = M.env(s, 'imprevus'); e.saved = 4000;
  const op = { id: 'o', date: '2026-12-10', cents: 10000, sens: 'out' };
  M.payFromEnvelope(e, op, s);
  assert.equal(e.saved, 0);
  M.unpayFromEnvelope(e, op, s);
  assert.equal(e.saved, 4000); // et pas 100 €
});

test('épargne : date passée sans atteindre l’objectif → signalé, plus rien demandé', () => {
  const s = goalSt();
  const e = M.env(s, 'jp'); e.end = '2027-01'; e.saved = 50000;
  assert.equal(M.goalLate(e, '2027-01'), 0); // encore le mois de fin
  assert.equal(M.goalLate(e, '2027-02'), 70000);
  assert.equal(M.potMonthly(s, e, '2027-02'), 0);
  assert.equal(M.goalLate({ ...e, saved: 120000 }, '2027-02'), 0);
});

test('épargne : montant fixe avec plafond → s’arrête pile au plafond', () => {
  const s = goalSt();
  s.envelopes.push({ id: 'moto', kind: 'pot', name: 'Moto', monthly: 15000, target: 40000, saved: 0 });
  let ym = '2026-12';
  const got = [];
  for (let i = 0; i < 4; i++) { got.push(M.potMonthly(s, M.env(s, 'moto'), ym)); virer(s, ym); ym = M.addMonths(ym, 1); }
  assert.deepEqual(got, [15000, 15000, 10000, 0]);
  assert.equal(M.env(s, 'moto').saved, 40000);
});

test('épargne : passer d’un mode à l’autre garde ce qui est de côté', () => {
  const s = goalSt();
  const e = M.env(s, 'jp'); e.saved = 30000;
  // objectif + date → montant fixe 80 €
  Object.assign(e, { end: undefined, monthly: 8000 });
  assert.equal(M.potMonthly(s, e, '2026-12'), 8000);
  assert.equal(e.saved, 30000);
  // et retour à objectif + date : recalculé depuis ce qui est déjà là
  Object.assign(e, { end: '2027-05', monthly: 0 });
  assert.equal(M.potMonthly(s, e, '2026-12'), 15000); // 900 ÷ 6
});

test('épargne : « ce mois-ci je mets plus » puis le mois suivant revient (montant fixe) ou baisse (objectif)', () => {
  const s = goalSt();
  s.envelopes.push({ id: 'moto', kind: 'pot', name: 'Moto', monthly: 5000, saved: 0 });
  M.applyMoves(s, '2026-12', 'month', 'take', [{ key: 'cat:shopping', cents: 5000 }, { key: 'income:extra', cents: 10000 }]);
  M.setLine(s, '2026-12', 'month', 'env:jp', 25000);
  assert.equal(M.monthPlan(s, '2026-12').projects.find((p) => p.id === 'jp').cents, 25000);
  virer(s, '2026-12');
  assert.equal(M.env(s, 'jp').saved, 25000);
  assert.equal(M.potMonthly(s, M.env(s, 'jp'), '2027-01'), 8700); // (1200−250) ÷ 11, arrondi à l'euro au-dessus
  assert.equal(M.potMonthly(s, M.env(s, 'moto'), '2027-01'), 5000);
});

test('épargne : le plan du mois et l’arbre disent la même chose', () => {
  const s = goalSt();
  s.annuals = [{ id: 'ass', name: 'Assurance', cents: 36000, due: '2027-06', repeat: 'annuel', saved: 0, active: true, cat: 'factures' }];
  for (const ym of ['2026-12', '2027-01', '2027-02']) {
    const mp = M.monthPlan(s, ym), sp = M.savingsPlan(s, [], ym), t = M.moneyTree(s, [], ym);
    const treeSave = t.parts.find((p) => p.id === 'epargne');
    assert.equal(treeSave.cents, mp.savings, ym);
    assert.equal(sp.total, mp.savings + mp.annual.total, ym);
    assert.equal(t.parts.reduce((x, p) => x + p.cents, 0), Math.max(mp.salary, t.total), ym);
    virer(s, ym);
  }
});

test('livrets : virements, retraits, ajustement et soldes restent cohérents', () => {
  const s = goalSt();
  const acc = { id: 'la', name: 'Livret A', kind: 'livret', alloc: {}, noted: 0 };
  s.accounts = [acc];
  M.placeHolder(s, 'env:jp', 'la');
  M.placeHolder(s, 'env:coussin', 'la');
  // le mois : 100 € Japon + le coussin
  const plan = M.savingsPlan(s, [], '2026-12');
  for (const p of plan.parts) if (!p.annual) { M.env(s, p.id).saved += p.cents; M.holderMoved(s, 'env:' + p.id, p.cents); }
  let v = M.accountView(s, acc);
  assert.equal(v.balance, v.assigned);
  assert.equal(acc.alloc['env:jp'], 10000);
  // un retrait de 30 € du Japon
  const e = M.env(s, 'jp'); e.saved -= 3000; M.holderMoved(s, 'env:jp', -3000);
  v = M.accountView(s, acc);
  assert.equal(acc.alloc['env:jp'], 7000); assert.equal(v.status, 'ok');
  // retirer plus que ce qui est sur le livret : jamais négatif
  M.holderMoved(s, 'env:jp', -50000);
  assert.equal(acc.alloc['env:jp'], undefined);
  assert.ok(acc.noted >= 0);
  // l'utilisatrice dit qu'il y a 200 € pour le Japon sur ce livret : l'enveloppe suit
  e.saved = 0;
  M.allocate(s, acc, 'env:jp', 20000);
  assert.equal(e.saved, 20000);
  assert.deepEqual(M.unplacedSavings(s).filter((x) => x.key === 'env:jp'), []);
});

test('épargne : supprimer un projet ne perd pas d’argent', () => {
  const s = goalSt();
  const e = M.env(s, 'jp'); e.saved = 30000;
  const coussin = M.env(s, 'coussin'); const c0 = coussin.saved || 0;
  // ce que fait l'écran : l'épargne va au coussin
  coussin.saved += e.saved;
  s.envelopes = s.envelopes.filter((x) => x.id !== 'jp');
  assert.equal(coussin.saved, c0 + 30000);
  assert.ok(!M.monthPlan(s, '2026-12').projects.some((p) => p.id === 'jp'));
});

test('mois à venir : après les virements de ce mois, rien n’est compté deux fois', () => {
  const s = goalSt();
  try {
    M.setBaseMonth('2026-12');
    const jan0 = M.monthPlan(s, '2027-01').projects.find((p) => p.id === 'jp').cents;
    virer(s, '2026-12');
    const jan1 = M.monthPlan(s, '2027-01').projects.find((p) => p.id === 'jp').cents;
    assert.equal(jan0, 10000); assert.equal(jan1, 10000);
    // un mois très loin, au-delà de la date du projet : plus rien pour lui
    assert.ok(!M.monthPlan(s, '2027-12').projects.some((p) => p.id === 'jp'));
  } finally { M.setBaseMonth(null); }
});

test('épargne : objectif plus bas que ce qui est déjà de côté → rien demandé, pas de montant négatif', () => {
  const s = goalSt();
  const e = M.env(s, 'jp'); e.saved = 50000; e.target = 40000;
  assert.equal(M.potMonthly(s, e, '2026-12'), 0);
  e.end = undefined; e.monthly = 5000;
  assert.equal(M.potMonthly(s, e, '2026-12'), 0);
});

test('épargne : projet qui finit ce mois-ci demande tout ce qui manque, une seule fois', () => {
  const s = goalSt();
  const e = M.env(s, 'jp'); e.end = '2026-12'; e.target = 30000; e.saved = 10000;
  assert.equal(M.potMonthly(s, e, '2026-12'), 20000);
  virer(s, '2026-12');
  assert.equal(M.potMonthly(s, e, '2026-12'), 20000); // le mois garde sa valeur après le virement
  assert.equal(M.potMonthly(s, e, '2027-01'), 0);
  assert.equal(M.goalLate(e, '2027-01'), 0); // atteint
});

test('livret : une enveloppe créée sur le livret, avec de l’argent déjà dessus, ne demande rien chaque mois', () => {
  const s = st0();
  const acc = { id: 'ld', name: 'LDDS', kind: 'livret', alloc: {}, noted: 0 };
  s.accounts = [acc];
  const before = M.monthPlan(s, '2026-12');
  const e = { id: 'e-cad', kind: 'pot', name: 'Cadeau de Noël', saved: 0, monthly: 0 };
  s.envelopes.push(e);
  M.placeHolder(s, 'env:e-cad', 'ld');
  M.allocate(s, acc, 'env:e-cad', 15000);
  M.noteBalance(s, acc, 50000, '2026-12-24');
  M.adjustInAccount(s, acc, 'env:e-cad', 0);
  assert.equal(e.saved, 15000);
  assert.equal(M.potMonthly(s, e, '2026-12'), 0);
  const after = M.monthPlan(s, '2026-12');
  assert.equal(after.savings, before.savings);
  assert.equal(after.free, before.free);
  // les 350 € sans but rangés dans une deuxième enveloppe
  const v0 = M.accountView(s, acc);
  assert.equal(v0.gap, 35000);
  s.envelopes.push({ id: 'e-vac', kind: 'pot', name: 'Vacances', saved: 0, monthly: 0 });
  M.adjustInAccount(s, acc, 'env:e-vac', v0.gap);
  assert.equal(M.env(s, 'e-vac').saved, 35000);
  assert.equal(M.accountView(s, acc).status, 'ok');
});

test('suppression : tout projet se supprime, coussin et Investissement compris, et l’appli tient sans eux', () => {
  const s = st0();
  const acc = { id: 'ld', name: 'LDDS', kind: 'livret', alloc: {}, noted: 0 };
  s.accounts = [acc];
  const inv = M.env(s, 'invest'); inv.name = 'Investissement PEA'; inv.monthly = 5000;
  M.placeHolder(s, 'env:invest', 'ld'); M.allocate(s, acc, 'env:invest', 30000);
  const vac = M.env(s, 'voyage');
  M.removeEnvelope(s, 'invest', 'voyage');
  assert.equal(M.env(s, 'invest'), undefined);
  assert.equal(vac.saved, 30000);
  assert.equal(acc.alloc['env:voyage'], 30000);
  assert.ok(s.removedEnvelopes.includes('invest'));
  // le coussin aussi, son argent sort de l'épargne
  M.env(s, 'coussin').saved = 10000;
  M.removeEnvelope(s, 'coussin', null);
  assert.equal(M.env(s, 'coussin'), undefined);
  for (const ym of ['2026-12', '2027-01', '2027-06']) {
    M.monthPlan(s, ym); M.moneyTree(s, [], ym);
    const sp = M.savingsPlan(s, [], ym);
    assert.equal(sp.cushionPct, 100);
    assert.ok(Array.isArray(M.coach(s, [], ym)));
  }
  assert.equal(M.fallbackEnvelope(s).id, s.envelopes[0].id);
  // supprimés, ils ne reviennent pas à la réouverture
  const back = M.migrateState ? (() => { const c = JSON.parse(JSON.stringify(s)); M.migrateState(c, []); return c; })() : null;
  if (back) { assert.equal(M.env(back, 'coussin'), undefined); assert.equal(M.env(back, 'invest'), undefined); }
});
