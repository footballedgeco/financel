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

test('factures variables : chaque facture à son vrai montant, plus haute en hiver', () => {
  // gaz + électricité tous les 2 mois, dernière facture en décembre 2026
  const a = { id: 'g', name: 'Gaz et électricité', repeat: 'variable', period: 2, due: '2027-02', saved: 0, active: true,
    history: [{ ym: '2026-02', cents: 24000 }, { ym: '2026-04', cents: 16000 }, { ym: '2026-06', cents: 8000 }, { ym: '2026-08', cents: 7000 }, { ym: '2026-10', cents: 12000 }, { ym: '2026-12', cents: 22000 }] };
  assert.equal(M.forecastBill(a, '2027-02'), 24000);
  assert.equal(M.forecastBill(a, '2027-08'), 7000);
  const s = M.annualStatus(a, '2026-12');
  assert.equal(s.next, 24000);
  assert.deepEqual(s.sched.map((b) => b.cents), [24000, 16000, 8000, 7000, 12000]);
  assert.equal(s.monthly, 12000); // la facture d'hiver : 240 € en 2 mois
  // en été, la facture prévue est petite, la mise de côté aussi
  const ete = M.annualStatus({ ...a, due: '2027-08' }, '2027-06');
  assert.equal(ete.next, 7000);
  assert.equal(ete.monthly, 3500);
  assert.equal(ete.level, 'urgent'); // facture dans 2 mois : rien de côté encore
  // la vraie facture remplace celle de l'an dernier
  const op = { id: 'o', date: '2027-02-08', cents: 26000, sens: 'out' };
  assert.equal(M.matchAnnual({ annuals: [a] }, op).id, 'g');
  M.payAnnual(a, op);
  assert.equal(a.due, '2027-04');
  assert.equal(a.cents, 16000);
  assert.equal(M.forecastBill(a, '2028-02'), 26000);
  M.unpayAnnual(a, op);
  assert.equal(a.due, '2027-02');
  assert.equal(M.forecastBill(a, '2027-02'), 24000);
});
