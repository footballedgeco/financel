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
  assert.equal(st.v, 2);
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
