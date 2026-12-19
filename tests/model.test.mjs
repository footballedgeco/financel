// Tests de la logique pure : node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../model.js';
import { parseFile, newEntries } from '../parse.js';

const st0 = () => { const s = M.defaultState(new Date('2026-12-01T10:00:00Z')); s.profile.salary = 180000; return s; };

test('impôt : salarié seul, décote comprise', () => {
  assert.deepEqual(M.incomeTax(24000), { rni: 21600, brut: 1100, net: 701 });
  assert.equal(M.incomeTax(10000).net, 0);
});

test('migration du prototype : rien ne se perd', () => {
  const ops = [{ id: 'a', date: '2026-12-18', cents: 4280, origin: 'raccourci' }, { id: 'b', date: '2026-12-18', cents: 180000, sens: 'in', origin: 'manuel' }];
  const { st, fixed } = M.migrateState(null, ops);
  assert.equal(st.v, 3);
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

test('épargne : impôts, puis coussin, puis projets', () => {
  const s = st0();
  M.applySplit(s, M.proposeSplit(s, [], '2026-12', 0), '2026-12');
  s.envelopes.push({ id: 'p', kind: 'projet', name: 'Vacances', target: 95000, date: '2027-07-01', saved: 0 });
  const plan = M.savingsPlan(s, [], '2026-12', 8500);
  assert.deepEqual(plan.parts.map((p) => p.id), ['impots', 'coussin']);
  M.env(s, 'coussin').saved = 10000000;
  assert.ok(M.savingsPlan(s, [], '2026-12', 0).parts.some((p) => p.id === 'p'));
});

test('provision impôts : solde divisé jusqu’en août de l’année suivante', () => {
  const s = st0();
  s.profile.startMonth = '2026-01';
  for (let m = 1; m <= 12; m++) s.payslips[`2026-${String(m).padStart(2, '0')}`] = { net: 250000, pas: 0 };
  const plan = M.taxPlan(s, '2026-12');
  const y = plan.rows[0];
  assert.equal(y.netYear, 3000000);
  assert.ok(y.solde > 0);
  assert.equal(y.monthsLeft, 9); // décembre 2026 → août 2027
  assert.equal(plan.monthly, Math.ceil(y.solde / 9 / 100) * 100);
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
  const split = M.proposeSplit(s, [], '2026-12', 0);
  assert.equal(split.annual, 10000);
  assert.equal(split.salary, split.oblig + split.annual + split.saison + split.savings + split.free + (split.salary - split.oblig - split.annual - split.saison - split.savings - split.free));
  M.applySplit(s, split, '2026-12');
  const plan = M.savingsPlan(s, [], '2026-12', 0);
  assert.equal(plan.parts[0].id, 'annuel:a');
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
  assert.ok(t.parts.find((p) => p.id === 'annuel').children[0].label === 'Assurance');
});

test('migration vers le format 3 : dépenses annuelles ajoutées sans rien perdre', () => {
  const old = M.defaultState(new Date('2026-12-01'));
  old.v = 2; delete old.annuals; delete old.flags; delete old.plan.annual; old.profile.salary = 123400;
  const { st } = M.migrateState(old, []);
  assert.equal(st.v, 3);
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
  assert.equal(s.level, 'urgent');
  // la facture prélevée devient payée ; la suivante est prévue
  const op = { id: 'o', date: '2027-01-02', cents: 36000, sens: 'out' };
  assert.equal(M.matchAnnual({ annuals: [a] }, op).id, 'g');
  M.payAnnual(a, op);
  assert.equal(a.bills.find((b) => b.from === '2026-10-09').paid, true);
  assert.equal(a.cents, winter);
  M.unpayAnnual(a, op);
  assert.equal(a.bills.find((b) => b.from === '2026-10-09').paid, false);
  assert.equal(a.due, '2027-01');
});
