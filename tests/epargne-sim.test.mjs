// Simulations de l'épargne sur plusieurs mois : des centaines de vies tirées au hasard (graine fixe), et à chaque
// étape on vérifie qu'aucun euro ne se perd et que tous les écrans racontent la même chose.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as M from '../model.js';

// ---------- outils ----------
function rng(seed) { let s = seed >>> 0; return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const euros = (r, a, b) => Math.round((a + r() * (b - a)) / 100) * 100 * 100; // multiple de 1 €
const pick = (r, list) => list[Math.floor(r() * list.length)];

function newLife(r, start) {
  const s = M.defaultState(new Date(start + '-01T10:00:00Z'));
  s.profile.salary = euros(r, 1400, 3200);
  s.profile.onboarded = true;
  // une répartition simple : obligatoire ~55 %, loisirs ~25 % du salaire
  const sp = s.cats.filter(M.isSpendCat);
  const ob = sp.filter((c) => c.fam === 'oblig'), lo = sp.filter((c) => c.fam !== 'oblig');
  for (const c of ob) c.quota = Math.floor((s.profile.salary * 0.55) / ob.length / 100) * 100;
  for (const c of lo) c.quota = Math.floor((s.profile.salary * 0.25) / lo.length / 100) * 100;
  const acc = { id: 'la', name: 'Livret A', kind: 'livret', alloc: {}, noted: 0 };
  s.accounts = [acc];
  const n = 1 + Math.floor(r() * 4);
  for (let i = 0; i < n; i++) addProject(r, s, start, i);
  s.annuals = [];
  const na = Math.floor(r() * 3);
  for (let i = 0; i < na; i++) s.annuals.push({ id: 'an' + i, name: 'Annuelle ' + i, cents: euros(r, 80, 900), due: M.addMonths(start, 1 + Math.floor(r() * 11)), repeat: 'annuel', saved: 0, active: true, cat: 'factures', smooth: r() < 0.4 });
  for (const e of s.envelopes) if (r() < 0.8) M.placeHolder(s, 'env:' + e.id, 'la');
  for (const a of s.annuals) if (r() < 0.5) M.placeHolder(s, 'ann:' + a.id, 'la');
  balance(s, start);
  return s;
}
function addProject(r, s, ym, i) {
  const id = 'p' + i + '-' + Math.floor(r() * 1e6);
  if (r() < 0.55) s.envelopes.push({ id, kind: 'pot', name: 'Objectif ' + i, target: euros(r, 200, 6000), end: M.addMonths(ym, Math.floor(r() * 20)), saved: 0 });
  else s.envelopes.push({ id, kind: 'pot', name: 'Fixe ' + i, monthly: euros(r, 10, 250), target: r() < 0.4 ? euros(r, 300, 3000) : 0, saved: 0 });
  return id;
}
/** Comme l'écran : ce qui reste du salaire est mis dans Plaisirs, ce qui manque est pris sur les loisirs. */
function balance(s, ym) {
  const p = M.monthPlan(s, ym);
  if (p.free) M.catById(s, 'plaisirs').quota += p.free;
  if (p.deficit) takeMoves(s, ym, 'default', p.deficit, []);
}
/** Prendre `amount` comme le ferait l'utilisatrice : sur les lignes qui ont de la marge, puis une rentrée en plus. */
function takeMoves(s, ym, scope, amount, exclude) {
  let left = amount;
  const picks = [];
  for (const row of M.moveSources(s, [], ym, { scope, dir: 'take', exclude })) {
    if (left <= 0) break;
    if (row.type === 'income') continue;
    const c = Math.min(left, row.type === 'cat' ? row.left : row.max);
    if (c > 0) { picks.push({ key: row.key, cents: c }); left -= c; }
  }
  if (left > 0 && scope === 'month') { picks.push({ key: 'income:extra', cents: left }); left = 0; }
  M.applyMoves(s, ym, scope, 'take', picks);
  return left; // ce qui n'a pas pu être trouvé
}
function giveMoves(s, ym, scope, amount) {
  if (amount > 0) M.applyMoves(s, ym, scope, 'give', [{ key: 'cat:plaisirs', cents: amount }]);
}
/** changeGoal de l'app : le montant par mois d'un projet change, la différence est redistribuée (par défaut). */
function changeGoal(s, e, ym, mutate) {
  const before = M.potMonthly(s, e, ym);
  const def0 = M.monthPlan(s, ym).deficit;
  mutate();
  const d = M.potMonthly(s, e, ym) - before;
  let missing = 0;
  if (d > 0) missing = takeMoves(s, ym, 'default', d, ['env:' + e.id]); else giveMoves(s, ym, 'default', -d);
  // tout ce qui a été demandé a été trouvé : le mois ne doit pas se retrouver en manque à cause de ce changement
  if (!(s.months[ym] || {}).saved) assert.ok(M.monthPlan(s, ym).deficit <= def0 + missing, `${e.name} : manque ${M.monthPlan(s, ym).deficit} après redistribution complète`);
}

// ---------- registre : chaque euro mis de côté doit se retrouver quelque part ----------
function ledger() { return { in: 0, out: 0, spent: 0 }; }
const envTotal = (s) => s.envelopes.reduce((t, e) => t + (e.saved || 0), 0);

function virer(s, ym, L) {
  const plan = M.savingsPlan(s, [], ym);
  const b = M.monthPlan(s, ym);
  for (const p of plan.parts) {
    if (p.annual) { const a = s.annuals.find((x) => x.id === p.annual); a.saved = (a.saved || 0) + p.cents; M.holderMoved(s, 'ann:' + a.id, p.cents); }
    else { M.env(s, p.id).saved += p.cents; M.holderMoved(s, 'env:' + p.id, p.cents); L.in += p.cents; }
  }
  s.months[ym] = { ...(s.months[ym] || {}), saved: true, savedTotal: plan.total, savedParts: plan.parts };
  // faire les virements ne change rien au plan du mois : ni le reste, ni le manque, ni l'épargne
  const a = M.monthPlan(s, ym);
  for (const k of ['free', 'deficit', 'savings', 'annualTotal']) assert.equal(a[k], b[k], `virements ${ym}: ${k} ${b[k]} → ${a[k]}`);
  return plan;
}

function checkAll(s, ym, L, ctx) {
  const where = `${ctx} @${ym}`;
  // 1. pas de NaN, pas de montant négatif là où il ne doit pas y en avoir
  const walk = (o, path) => { for (const [k, v] of Object.entries(o || {})) { if (typeof v === 'number') assert.ok(Number.isFinite(v), `${where}: ${path}.${k} = ${v}`); else if (v && typeof v === 'object') walk(v, path + '.' + k); } };
  walk(s, 'st');
  for (const e of s.envelopes) assert.ok((e.saved || 0) >= 0, `${where}: ${e.name} négatif ${e.saved}`);
  for (const c of s.cats) assert.ok((c.quota || 0) >= 0, `${where}: quota ${c.id} négatif`);
  // 2. aucun euro perdu : ce qui est entré dans l'épargne = ce qui y est + ce qui en est sorti
  assert.equal(envTotal(s) + L.out + L.spent, L.in, `${where}: épargne ${envTotal(s)} + sorti ${L.out} + dépensé ${L.spent} ≠ entré ${L.in}`);
  // 3. plan, arbre et virements disent la même chose
  const mp = M.monthPlan(s, ym), tree = M.moneyTree(s, [], ym), sp = M.savingsPlan(s, [], ym);
  const tSave = (tree.parts.find((p) => p.id === 'epargne') || { cents: 0 }).cents;
  assert.equal(tSave, mp.savings, `${where}: arbre épargne ${tSave} ≠ plan ${mp.savings}`);
  assert.equal(sp.total, mp.savings + mp.annual.total, `${where}: virements ${sp.total} ≠ projets + annuelles`);
  const sum = tree.parts.reduce((t, p) => t + p.cents, 0);
  assert.equal(sum, tree.total, `${where}: parts de l'arbre ${sum} ≠ total ${tree.total}`);
  assert.equal(mp.free > 0 && mp.deficit > 0, false, `${where}: à la fois libre et manque`);
  // 4. chaque projet daté demande assez pour être prêt à temps, jamais plus que ce qui manque
  for (const e of s.envelopes) {
    const m = M.potMonthly(s, e, ym);
    assert.ok(m >= 0, `${where}: ${e.name} demande ${m}`);
    if (e.target && e.end && M.monthsBetween(ym, e.end) >= 0 && !(s.months[ym] || {}).saved) {
      const rest = Math.max(0, e.target - M.progressOf(e));
      const n = M.monthsBetween(ym, e.end) + 1;
      assert.ok(m * n >= rest, `${where}: ${e.name} ${m}×${n} < ${rest}`);
      assert.ok(m <= rest, `${where}: ${e.name} demande ${m} > reste ${rest}`);
    }
    if (!e.end && e.target) assert.ok(m <= Math.max(0, e.target - (e.saved || 0)) || (s.months[ym] || {}).saved, `${where}: ${e.name} dépasse son plafond`);
  }
  for (const p of tree.parts) { assert.ok(p.cents >= 0, `${where}: part ${p.id} négative`); for (const c of p.children) assert.ok(c.cents >= 0, `${where}: ${c.label} négatif`); }
  for (const p of mp.projects) assert.ok(p.cents >= 0, `${where}: projet négatif`);
  // 5. le livret : ce que l'app y a mis correspond à ce que disent les projets qui y sont rangés
  for (const acc of s.accounts) {
    const v = M.accountView(s, acc);
    assert.ok(v.balance >= 0, `${where}: livret négatif`);
    assert.equal(v.balance, v.assigned, `${where}: livret ${v.balance} ≠ réparti ${v.assigned}`); // tout est passé par l'app
    for (const [key, cents] of Object.entries(acc.alloc || {})) {
      const x = M.holderByKey(s, key);
      if (!x || !x.env) continue;
      assert.ok(cents <= (x.h.saved || 0), `${where}: livret dit ${cents} pour ${x.label}, l'enveloppe a ${x.h.saved}`);
    }
  }
}

// ---------- une vie de 24 mois ----------
function live(seed, months = 24) {
  const r = rng(seed);
  const start = '2026-12';
  const s = newLife(r, start);
  const L = ledger();
  const log = [];
  let ym = start;
  checkAll(s, ym, L, `vie ${seed} début`);
  for (let i = 0; i < months; i++) {
    const ev = (name, fn) => { fn(); log.push(`${ym} ${name}`); checkAll(s, ym, L, `vie ${seed} ${name}`); };
    M.setBaseMonth(ym);
    // début de mois : on remet le budget d'aplomb (comme les cartes « Répartir » / « Où le prendre ? »)
    ev('équilibre', () => balance(s, ym));
    // avant les virements : parfois « ce mois-ci je mets plus » sur un projet, financé par une prime
    if (r() < 0.15 && s.envelopes.length) ev('je mets plus ce mois-ci', () => {
      const e = pick(r, s.envelopes);
      const cur = (M.monthPlan(s, ym).projects.find((p) => p.id === e.id) || { cents: 0 }).cents;
      const add = euros(r, 10, 300);
      M.applyMoves(s, ym, 'month', 'take', [{ key: 'income:extra', cents: add }]);
      M.setLine(s, ym, 'month', 'env:' + e.id, cur + add);
    });
    // les virements du mois (oubliés 1 fois sur 8)
    if (r() < 0.875) ev('virements', () => virer(s, ym, L));
    // dans le mois : des événements
    const k = Math.floor(r() * 4);
    for (let j = 0; j < k; j++) {
      const t = r();
      const e = s.envelopes.length ? pick(r, s.envelopes) : null;
      if (t < 0.25 && e && e.saved > 0) ev(`payé avec ${e.name}`, () => { // payer une dépense avec l'épargne
        const op = { id: 'o' + seed + i + j, date: ym + '-15', cents: euros(r, 5, 600), sens: 'out' };
        const avail = e.saved;
        if (op.cents > avail) op.cents = avail; // l'app scinde : le reste devient une dépense du mois
        M.payFromEnvelope(e, op, s);
        L.spent += op.fromSaved;
        if (r() < 0.2) { M.unpayFromEnvelope(e, op, s); L.spent -= op.fromSaved ?? op.cents; } // reclassé ensuite
      });
      else if (t < 0.4 && e && e.saved > 0) ev(`retrait ${e.name}`, () => {
        const c = Math.min(e.saved, euros(r, 5, 400));
        changeGoal(s, e, ym, () => { const b = e.saved; e.saved -= c; M.holderMoved(s, 'env:' + e.id, e.saved - b); });
        L.out += c;
      });
      else if (t < 0.55 && e) ev(`ajout ${e.name}`, () => {
        const c = euros(r, 10, 500);
        changeGoal(s, e, ym, () => { e.saved += c; M.holderMoved(s, 'env:' + e.id, c); });
        L.in += c;
      });
      else if (t < 0.65 && e && e.kind === 'pot') ev(`objectif changé ${e.name}`, () => {
        changeGoal(s, e, ym, () => {
          if (e.end) { if (r() < 0.5) e.target = euros(r, 100, 8000); else e.end = M.addMonths(ym, Math.floor(r() * 18)); }
          else e.monthly = euros(r, 0, 300);
        });
      });
      else if (t < 0.72 && e && e.kind === 'pot') ev(`mode changé ${e.name}`, () => {
        if (e.end) changeGoal(s, e, ym, () => { e.end = undefined; e.monthly = euros(r, 10, 250); });
        else changeGoal(s, e, ym, () => { e.target = e.target || euros(r, 300, 4000); e.end = M.addMonths(ym, Math.floor(r() * 15)); e.monthly = 0; });
      });
      else if (t < 0.78 && e && e.kind === 'pot') ev(`supprimé ${e.name}`, () => { // comme l'écran : l'épargne va au coussin
        const freed = M.potMonthly(s, e, ym);
        const c = M.env(s, 'coussin');
        c.saved += e.saved || 0;
        for (const acc of s.accounts) if (acc.alloc && acc.alloc['env:' + e.id]) { acc.alloc['env:coussin'] = (acc.alloc['env:coussin'] || 0) + acc.alloc['env:' + e.id]; delete acc.alloc['env:' + e.id]; }
        s.envelopes = s.envelopes.filter((x) => x !== e);
        giveMoves(s, ym, 'default', freed);
      });
      else if (t < 0.85) ev('nouveau projet', () => { const id = addProject(r, s, ym, 9 + i * 10 + j); const m = M.potMonthly(s, M.env(s, id), ym); if (m) takeMoves(s, ym, 'default', m, ['env:' + id]); });
      else if (t < 0.9) ev('salaire changé', () => { const d = euros(r, -200, 300); s.profile.salary = Math.max(100000, s.profile.salary + d); balance(s, ym); });
    }
    // les dépenses annuelles du mois sont payées par leur cagnotte
    for (const a of M.activeAnnuals(s)) if (a.due === ym) ev(`annuelle ${a.name}`, () => {
      const op = { id: 'a' + a.id + ym, date: ym + '-20', cents: a.cents, sens: 'out' };
      const res = M.payAnnual(a, op);
      if (res.fromPot) M.holderMoved(s, 'ann:' + a.id, -res.fromPot);
    });
    ym = M.addMonths(ym, 1);
  }
  M.setBaseMonth(null);
  return { s, L, log };
}

test('simulation : 1 000 vies de 24 mois, aucun euro perdu, plan = arbre = virements chaque mois', () => {
  for (let seed = 1; seed <= 1000; seed++) {
    try { live(seed); } catch (err) { M.setBaseMonth(null); err.message = `graine ${seed} : ${err.message}`; throw err; }
  }
});

test('simulation : projet daté sans imprévu → objectif atteint pile à la date, montant stable', () => {
  const r = rng(7);
  for (let n = 0; n < 200; n++) {
    const s = M.defaultState(new Date('2026-12-01T10:00:00Z'));
    s.profile.salary = 250000;
    const months = 1 + Math.floor(r() * 30);
    const target = euros(r, 50, 9000);
    const saved0 = r() < 0.3 ? Math.floor(target * r() / 100) * 100 : 0;
    s.envelopes = [{ id: 'g', kind: 'pot', name: 'But', target, end: M.addMonths('2026-12', months - 1), saved: saved0 }];
    let ym = '2026-12';
    const per = [];
    for (let i = 0; i < months; i++) { per.push(M.potMonthly(s, s.envelopes[0], ym)); const p = M.savingsPlan(s, [], ym); s.envelopes[0].saved += (p.parts[0] || { cents: 0 }).cents; s.months[ym] = { saved: true, savedParts: p.parts, savedTotal: p.total }; ym = M.addMonths(ym, 1); }
    const e = s.envelopes[0];
    assert.ok(e.saved >= target, `${months} mois, ${target}: seulement ${e.saved}`);
    assert.ok(e.saved - target < 100 * months, `${months} mois : ${e.saved - target} de trop`);
    // jamais un mois qui demande nettement plus que le premier (pas de « surprise » en fin de parcours)
    assert.ok(Math.max(...per) <= per[0] + 100, `montants ${per.join(',')}`);
    assert.equal(M.potMonthly(s, e, ym), 0);
    assert.equal(M.goalLate(e, ym), 0);
  }
});

test('simulation : mois à venir, ce que montre le Budget de janvier est ce qui arrive vraiment en janvier', () => {
  for (let seed = 1; seed <= 150; seed++) {
    const r = rng(1000 + seed);
    const s = newLife(r, '2026-12');
    const L = ledger();
    let ym = '2026-12';
    for (let i = 0; i < 12; i++) {
      M.setBaseMonth(ym);
      balance(s, ym);
      const next = M.addMonths(ym, 1);
      virer(s, ym, L);
      // les dépenses annuelles de ce mois sont payées
      for (const a of M.activeAnnuals(s)) if (a.due === ym) { const op = { id: 'x', date: ym + '-20', cents: a.cents, sens: 'out' }; const res = M.payAnnual(a, op); if (res.fromPot) M.holderMoved(s, 'ann:' + a.id, -res.fromPot); }
      const seen = M.monthPlan(s, next); // ce que l'écran « Budget prévu » montre pour le mois suivant
      M.setBaseMonth(next);
      const real = M.monthPlan(s, next); // le mois arrivé, sans rien changer d'autre
      for (const k of ['savings', 'free', 'deficit']) assert.equal(seen[k], real[k], `graine ${seed}, ${next}: ${k} prévu ${seen[k]} ≠ réel ${real[k]}`);
      assert.equal(seen.annual.total, real.annual.total, `graine ${seed}, ${next}: annuelles`);
      ym = next;
    }
    M.setBaseMonth(null);
  }
});
