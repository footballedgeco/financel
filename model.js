// Logique pure de FinanceL : aucun accès au DOM ni au stockage, tout se teste avec Node.
// Montants en centimes (entiers). Dates « AAAA-MM-JJ », mois « AAAA-MM ».

import { DEFAULT_CATS, LOAN_CAT, TAX, QUICK_CATS } from './content.js';

export const STATE_VERSION = 2;

// ---------- dates ----------
const pad = (n) => String(n).padStart(2, '0');
export const ymOf = (date) => date.slice(0, 7);
export function todayISO(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${pad((t % 12) + 1)}`;
}
export function monthsBetween(a, b) { // b - a, en mois
  const [ya, ma] = a.split('-').map(Number);
  const [yb, mb] = b.split('-').map(Number);
  return (yb - ya) * 12 + (mb - ma);
}
export const daysInMonth = (ym) => { const [y, m] = ym.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };
export const dayMs = (date) => Date.parse(date + 'T00:00:00Z');
export const daysBetween = (a, b) => Math.round((dayMs(b) - dayMs(a)) / 86400000);
export function addDays(date, n) {
  const d = new Date(dayMs(date) + n * 86400000);
  return d.toISOString().slice(0, 10);
}

// ---------- état ----------
export function defaultState(now = new Date()) {
  return {
    v: STATE_VERSION,
    createdAt: now.toISOString(),
    profile: { salary: 0, startMonth: null, onboarded: false, onboardStep: 0 },
    cats: DEFAULT_CATS.map((c) => ({ ...c, quota: 0 })),
    recurrents: [], // {id, label, cents, day, cat, active, since}
    recDone: {}, // « recId|AAAA-MM » → true
    months: {}, // « AAAA-MM » → { validated, adjust:{catId:cents}, saved, savedPlan, recChecked }
    plan: { savings: 0 }, // épargne mensuelle prévue par la répartition
    envelopes: [
      { id: 'coussin', kind: 'coussin', name: 'Coussin pour imprévus', saved: 0, target: 0 },
      { id: 'impots', kind: 'impots', name: 'Impôts de septembre', saved: 0 },
      { id: 'invest', kind: 'invest', name: 'Investir sur le long terme', saved: 0 },
    ],
    debts: [], // {id, dir:'owed'|'owe', who, cents, paid, createdAt, remindDays, monthly, done, opId}
    payslips: {}, // « AAAA-MM » → { net, pas }
    tax: { avis: {}, paid: {}, rate: null },
    invest: { answers: null, profile: null, lessonsDone: [], lessonStart: null, holdings: [], monthly: 0 },
    week: { lastCheck: null },
    snooze: {}, // clé → date jusqu'à laquelle on ne redemande pas
    backup: { last: null },
  };
}

/** Migration : état d'un format plus ancien → format actuel, étape par étape. Ne perd rien. */
export function migrateState(st, ops, now = new Date()) {
  if (!st) st = defaultState(now); // format 1 (prototype) : pas d'état, seulement des opérations
  if (!st.v || st.v < 2) st = { ...defaultState(now), ...st, v: 2 };
  // champs ajoutés plus tard : on complète sans écraser
  const base = defaultState(now);
  for (const k of Object.keys(base)) if (st[k] === undefined) st[k] = base[k];
  for (const k of Object.keys(base.profile)) if (st.profile[k] === undefined) st.profile[k] = base.profile[k];
  for (const k of Object.keys(base.invest)) if (st.invest[k] === undefined) st.invest[k] = base.invest[k];
  for (const k of Object.keys(base.tax)) if (st.tax[k] === undefined) st.tax[k] = base.tax[k];
  for (const e of base.envelopes) if (!st.envelopes.some((x) => x.id === e.id)) st.envelopes.push(e);
  if (!st.cats.some((c) => c.id === 'autre')) st.cats.push(base.cats.find((c) => c.id === 'autre'));
  // opérations du prototype : sens par défaut
  const fixed = [];
  for (const o of ops) {
    if (!o.sens) { o.sens = 'out'; fixed.push(o); }
    if (o.sens === 'in' && !o.kind) { o.kind = 'revenu'; fixed.push(o); }
  }
  return { st, fixed };
}

export const catById = (st, id) => st.cats.find((c) => c.id === id);
export function ensureLoanCat(st) {
  if (!catById(st, LOAN_CAT.id)) st.cats.push({ ...LOAN_CAT, quota: 0 });
}

// ---------- opérations ----------
export const live = (ops) => ops.filter((o) => !o.ignored);
export const isExpense = (o) => o.sens === 'out' && !o.ignored && (!o.kind || o.kind === 'depense');
export const isUnclassified = (o) => isExpense(o) && !o.cat;
export const isIncome = (o) => o.sens === 'in' && !o.ignored && (!o.kind || o.kind === 'revenu');
export const unclassified = (ops) => ops.filter(isUnclassified).sort((a, b) => a.date.localeCompare(b.date) || (a.createdAt || '').localeCompare(b.createdAt || ''));

/** Même montant (même sens) à N jours près, hors doublons écartés. */
export function findNear(ops, date, cents, sens = 'out', days = 3, exceptId = null) {
  return live(ops).find((o) => o.id !== exceptId && (o.sens || 'out') === sens && o.cents === cents && Math.abs(daysBetween(o.date, date)) <= days);
}
/** Virement entre ses comptes : une sortie et une entrée du même montant à 2 jours près. */
export function findTransferPair(ops, op) {
  const other = op.sens === 'in' ? 'out' : 'in';
  return live(ops).find((o) => o.id !== op.id && o.sens === other && o.cents === op.cents
    && Math.abs(daysBetween(o.date, op.date)) <= 2 && (o.kind === 'virement' || (other === 'out' ? isExpense(o) : isIncome(o))));
}

/** Catégories proposées en gros boutons : les 5 plus utilisées (sinon celles de départ). */
export function quickCats(st, ops) {
  const n = new Map();
  for (const o of ops) if (isExpense(o) && o.cat && o.origin !== 'recurrent') n.set(o.cat, (n.get(o.cat) || 0) + 1);
  const usable = st.cats.filter((c) => c.id !== 'autre' && c.fam !== 'oblig');
  const ranked = usable.filter((c) => n.get(c.id)).sort((a, b) => n.get(b.id) - n.get(a.id)).map((c) => c.id);
  for (const id of QUICK_CATS) if (!ranked.includes(id) && catById(st, id)) ranked.push(id);
  for (const c of usable) if (!ranked.includes(c.id)) ranked.push(c.id);
  return ranked.slice(0, 5);
}

/** Dépense inhabituelle : plus de 2 fois la moyenne de la catégorie (au moins 5 dépenses connues). */
export function isUnusual(ops, op) {
  const same = ops.filter((o) => isExpense(o) && o.cat === op.cat && o.id !== op.id && o.cents > 0);
  if (same.length < 5) return false;
  const avg = same.reduce((s, o) => s + o.cents, 0) / same.length;
  return op.cents > 2 * avg;
}

// ---------- paiements récurrents ----------
/** Opérations à créer pour les paiements récurrents arrivés à échéance (jusqu'à 2 mois en arrière). */
export function dueRecurrents(st, today) {
  const ym = ymOf(today);
  const out = [];
  for (const r of st.recurrents) {
    if (!r.active) continue;
    let m = r.since && monthsBetween(r.since, addMonths(ym, -2)) < 0 ? r.since : addMonths(ym, -2);
    for (; monthsBetween(m, ym) >= 0; m = addMonths(m, 1)) {
      const key = `${r.id}|${m}`;
      if (st.recDone[key]) continue;
      const day = Math.min(r.day || 1, daysInMonth(m));
      const date = `${m}-${pad(day)}`;
      if (date > today) continue;
      out.push({ key, op: { date, cents: r.cents, sens: 'out', origin: 'recurrent', cat: r.cat, recId: r.id, label: r.label } });
    }
  }
  return out;
}
export const recMonthly = (st, catId) => st.recurrents.filter((r) => r.active && (!catId || r.cat === catId)).reduce((s, r) => s + r.cents, 0);

// ---------- budget du mois ----------
export function quotaOf(st, cat, ym) {
  const adj = (st.months[ym] && st.months[ym].adjust && st.months[ym].adjust[cat.id]) || 0;
  return Math.max(0, (cat.quota || 0) + adj);
}
export function light(spent, quota) {
  if (quota <= 0) return spent > 0 ? 'bad' : 'ok';
  const p = spent / quota;
  return p >= 1 ? (spent > quota ? 'bad' : 'warn') : p >= 0.8 ? 'warn' : 'ok';
}

export function monthSummary(st, ops, ym, today) {
  const inMonth = live(ops).filter((o) => o.date.startsWith(ym));
  const spent = {};
  for (const o of inMonth) if (isExpense(o) && o.cat) spent[o.cat] = (spent[o.cat] || 0) + o.cents;
  const pending = inMonth.filter(isUnclassified).reduce((s, o) => s + o.cents, 0);
  const income = inMonth.filter(isIncome).reduce((s, o) => s + o.cents, 0);
  const cats = st.cats.map((c) => {
    const q = quotaOf(st, c, ym);
    const s = spent[c.id] || 0;
    return { ...c, quota: q, spent: s, left: q - s, light: light(s, q), pct: q ? Math.round((s / q) * 100) : 0 };
  });
  const free = cats.filter((c) => c.fam === 'facult');
  const freeQuota = free.reduce((s, c) => s + c.quota, 0);
  const freeSpent = free.reduce((s, c) => s + c.spent, 0) + pending; // « à classer » compte comme dépensé, par prudence
  const reste = freeQuota - freeSpent;
  const dim = daysInMonth(ym);
  const day = today && today.startsWith(ym) ? Number(today.slice(8, 10)) : dim;
  const daysLeft = dim - day + 1;
  const oblig = cats.filter((c) => c.fam === 'oblig');
  const imprevu = cats.filter((c) => c.fam === 'imprevu');
  return {
    ym, cats, free, oblig, imprevu,
    saison: cats.filter((c) => c.fam === 'saison'),
    freeQuota, freeSpent, pending, reste, income, daysLeft,
    perDay: daysLeft > 0 ? Math.floor(Math.max(0, reste) / daysLeft) : 0,
    light: light(freeSpent, freeQuota),
    obligQuota: oblig.reduce((s, c) => s + c.quota, 0),
    obligSpent: oblig.reduce((s, c) => s + c.spent, 0),
    imprevuSpent: imprevu.reduce((s, c) => s + c.spent, 0),
    expenses: inMonth.filter(isExpense).reduce((s, o) => s + o.cents, 0),
  };
}

/** Pot d'une dépense de saison : provisions mensuelles depuis janvier − dépenses de l'année. */
export function seasonPot(st, ops, cat, today) {
  const y = today.slice(0, 4);
  const m = Number(today.slice(5, 7));
  const spent = live(ops).filter((o) => isExpense(o) && o.cat === cat.id && o.date.startsWith(y)).reduce((s, o) => s + o.cents, 0);
  return { provided: (cat.quota || 0) * m, spent, left: (cat.quota || 0) * m - spent };
}

/** Proposition « on les prend sur… » pour une catégorie dépassée. */
export function overspendFix(sum) {
  const over = sum.free.filter((c) => c.spent > c.quota && c.quota > 0).sort((a, b) => (b.spent - b.quota) - (a.spent - a.quota))[0];
  if (!over) return null;
  const need = over.spent - over.quota;
  const from = sum.free.filter((c) => c.id !== over.id && c.left >= need).sort((a, b) => b.left - a.left)[0];
  return { over, need, from: from || null };
}

// ---------- répartition du salaire ----------
/** Propose les montants par catégorie. Règle de départ 50/30/20, ajustée aux dépenses réelles après 2 mois. */
export function proposeSplit(st, ops, ym, taxMonthly = 0) {
  const salary = st.profile.salary || 0;
  const quotas = {};
  // 1. obligatoires = paiements récurrents (ou montant déjà réglé à la main)
  let oblig = 0;
  for (const c of st.cats.filter((c) => c.fam === 'oblig')) {
    const q = recMonthly(st, c.id) || c.quota || 0;
    quotas[c.id] = q; oblig += q;
  }
  // récurrents rangés dans une catégorie libre (ex. abonnements) : au moins leur montant
  const freeFloor = {};
  for (const c of st.cats.filter((c) => c.fam === 'facult')) freeFloor[c.id] = recMonthly(st, c.id);
  const available = Math.max(0, salary - oblig - taxMonthly);
  // 2. saison : quelques % du salaire, lissés sur l'année
  let saison = 0;
  for (const c of st.cats.filter((c) => c.fam === 'saison')) {
    const q = c.quota || roundTo(salary * (c.share || 3) / 100, 500);
    quotas[c.id] = q; saison += q;
  }
  // 3. épargne : 20 % du salaire, moins si le reste est trop serré
  let savings = roundTo(salary * 0.2, 1000);
  if (available - saison - savings < salary * 0.25) savings = Math.max(0, roundTo((available - saison) * 0.2, 1000));
  // 4. libres = le reste, réparti selon les habitudes (2 mois connus) ou les poids de départ
  const freeTotal = Math.max(0, available - saison - savings);
  const free = st.cats.filter((c) => c.fam === 'facult');
  const hist = [addMonths(ym, -1), addMonths(ym, -2)];
  const known = hist.every((m) => live(ops).some((o) => o.date.startsWith(m)));
  const weights = {};
  for (const c of free) {
    if (known) {
      const s = live(ops).filter((o) => isExpense(o) && o.cat === c.id && hist.some((m) => o.date.startsWith(m))).reduce((a, o) => a + o.cents, 0) / 2;
      weights[c.id] = Math.max(s, 1);
    } else weights[c.id] = c.w || 5;
  }
  const wSum = Object.values(weights).reduce((a, b) => a + b, 0) || 1;
  let given = 0;
  for (const c of free) {
    const q = Math.max(freeFloor[c.id], roundTo(freeTotal * weights[c.id] / wSum, 500));
    quotas[c.id] = q; given += q;
  }
  for (const c of st.cats.filter((c) => c.fam === 'imprevu')) quotas[c.id] = 0;
  return { salary, oblig, taxMonthly, saison, savings, free: given, quotas, basedOnHabits: known };
}
const roundTo = (cents, step) => Math.max(0, Math.round(cents / step) * step);

export function applySplit(st, split, ym) {
  for (const c of st.cats) if (split.quotas[c.id] !== undefined) c.quota = split.quotas[c.id];
  st.plan.savings = split.savings;
  st.months[ym] = { ...(st.months[ym] || {}), validated: true };
}

// ---------- épargne ----------
export const env = (st, id) => st.envelopes.find((e) => e.id === id);
export function cushionTarget(st) {
  const oblig = st.cats.filter((c) => c.fam === 'oblig').reduce((s, c) => s + (c.quota || 0), 0);
  return Math.max(3 * oblig, 100000); // au moins 1 000 €
}
export function projectMonthly(e, ym) {
  if (!e.target || !e.date) return 0;
  const n = Math.max(1, monthsBetween(ym, ymOf(e.date)));
  return Math.max(0, Math.ceil((e.target - e.saved) / n / 100) * 100);
}

/** Combien mettre de côté ce mois, et dans quelle enveloppe. Ordre : impôts, coussin, projets, investissement. */
export function savingsPlan(st, ops, ym, taxMonthly) {
  const parts = [];
  if (taxMonthly > 0) parts.push({ id: 'impots', cents: taxMonthly });
  let rest = st.plan.savings || 0;
  const c = env(st, 'coussin');
  const cTarget = c.target || cushionTarget(st);
  const cNeed = Math.max(0, cTarget - c.saved);
  const cPart = Math.min(rest, cNeed);
  if (cPart > 0) parts.push({ id: 'coussin', cents: cPart });
  rest -= cPart;
  for (const p of st.envelopes.filter((e) => e.kind === 'projet')) {
    const want = Math.min(rest, projectMonthly(p, ym));
    if (want > 0) { parts.push({ id: p.id, cents: want }); rest -= want; }
  }
  if (rest > 0 && cNeed - cPart <= 0) parts.push({ id: 'invest', cents: rest });
  return { parts, total: parts.reduce((s, x) => s + x.cents, 0), cushionTarget: cTarget, cushionPct: cTarget ? Math.min(100, Math.round((c.saved / cTarget) * 100)) : 0 };
}

/** L'enveloppe doit-elle rester disponible, ou peut-elle être investie ? */
export function envelopeAdvice(e, ym) {
  if (e.kind === 'coussin') return { where: 'Livret', text: 'Garde-le disponible, sur un livret A ou LDDS : il doit pouvoir payer un imprévu demain, sans risque de baisse.' };
  if (e.kind === 'impots') return { where: 'Livret', text: 'Cet argent sera prélevé à partir de septembre. Il reste sur un livret, disponible.' };
  if (e.kind === 'invest') return { where: 'Placement long terme', text: 'Argent dont tu n’auras pas besoin avant 8 ans ou plus : il peut être investi, une fois le coussin plein.' };
  const n = e.date ? monthsBetween(ym, ymOf(e.date)) : null;
  if (n !== null && n < 60) return { where: 'Livret', text: `Ton projet arrive dans ${n <= 1 ? 'moins de 2 mois' : n + ' mois'} : garde cet argent sur un livret. Investi, il pourrait avoir baissé au moment d’en avoir besoin.` };
  return { where: 'À voir', text: 'Projet à plus de 5 ans : une partie pourrait être investie selon ton profil. La leçon « Risque et durée » explique pourquoi.' };
}

// ---------- impôts ----------
export function bareme(rni, P = TAX) {
  let tax = 0, low = 0;
  for (const [up, rate] of P.brackets) {
    if (rni > low) tax += (Math.min(rni, up) - low) * rate;
    low = up;
  }
  return tax;
}
/** Impôt annuel (en euros) d'un salarié seul, 1 part, à partir du net imposable annuel. */
export function incomeTax(netAnnual, P = TAX) {
  const ab = Math.min(Math.max(netAnnual * P.abattement.rate, P.abattement.min), P.abattement.max, netAnnual);
  const rni = Math.floor(netAnnual - ab);
  const brut = Math.round(bareme(rni, P));
  let net = brut;
  if (brut < P.decote.seuil) net = Math.max(0, brut - Math.max(0, Math.round(P.decote.forfait - P.decote.taux * brut)));
  if (net < P.recouvrementMin) net = 0;
  return { rni, brut, net };
}

/** Estimation pour une année de revenus, d'après les fiches de paie saisies. */
export function taxYear(st, year, P = TAX) {
  const slips = Object.entries(st.payslips).filter(([m]) => m.startsWith(String(year)));
  if (!slips.length) return null;
  const start = st.profile.startMonth && st.profile.startMonth.startsWith(String(year)) ? Number(st.profile.startMonth.slice(5, 7)) : 1;
  const worked = 12 - start + 1;
  const n = slips.length;
  const sumNet = slips.reduce((s, [, p]) => s + (p.net || 0), 0);
  const sumPas = slips.reduce((s, [, p]) => s + (p.pas || 0), 0);
  const missing = Math.max(0, worked - n);
  const netYear = sumNet + Math.round((sumNet / n) * missing);
  const pasYear = sumPas + Math.round((sumPas / n) * missing);
  const t = incomeTax(netYear / 100, P);
  const est = t.net * 100;
  const avis = st.tax.avis && st.tax.avis[year];
  const solde = avis !== undefined && avis !== null ? avis : est - pasYear;
  return { year, months: n, worked, netYear, pasYear, est, solde, fromAvis: avis !== undefined && avis !== null, spread: solde > P.etalementSeuil * 100 };
}

/** Provision : combien mettre de côté par mois pour payer les soldes à venir (septembre de l'année suivante). */
export function taxPlan(st, ym, P = TAX) {
  const years = [...new Set(Object.keys(st.payslips).map((m) => Number(m.slice(0, 4))))].sort();
  let saved = env(st, 'impots').saved;
  const rows = [];
  let monthly = 0;
  const savedThisMonth = st.months[ym] && st.months[ym].saved;
  for (const y of years) {
    const t = taxYear(st, y, P);
    if (!t) continue;
    const dueYm = `${y + 1}-09`;
    const paid = (st.tax.paid && st.tax.paid[y]) || false;
    if (paid || monthsBetween(ym, dueYm) < 0) { rows.push({ ...t, dueYm, paid: true, monthly: 0, covered: 0 }); continue; }
    const need = Math.max(0, t.solde);
    const covered = Math.min(saved, need);
    saved -= covered;
    // mois restants pour mettre de côté : de ce mois (ou le suivant si c'est déjà fait) à août de l'année suivante
    const from = savedThisMonth ? addMonths(ym, 1) : ym;
    const left = Math.max(1, monthsBetween(from, `${y + 1}-08`) + 1);
    const m = need > covered ? Math.ceil((need - covered) / left / 100) * 100 : 0;
    monthly += m;
    rows.push({ ...t, dueYm, paid: false, monthly: m, covered, monthsLeft: left });
  }
  return { rows, monthly, current: rows.filter((r) => !r.paid) };
}

// ---------- investissement ----------
/** Valeur après N ans en versant X par mois à un taux annuel r (intérêts mensuels). */
export function simulate(monthlyCents, years, rate) {
  const n = years * 12;
  const i = rate / 12;
  const fv = i === 0 ? monthlyCents * n : monthlyCents * ((Math.pow(1 + i, n) - 1) / i);
  return { paid: monthlyCents * n, value: Math.round(fv) };
}
export function lessonState(st, today) {
  const start = st.invest.lessonStart || today;
  const weeks = Math.floor(Math.max(0, daysBetween(start, today)) / 7);
  const unlocked = Math.min(10, Math.max(1 + weeks, st.invest.lessonsDone.length ? Math.max(...st.invest.lessonsDone) + 1 : 1));
  const next = [...Array(10).keys()].find((i) => !st.invest.lessonsDone.includes(i) && i < unlocked);
  return { unlocked, next: next === undefined ? null : next, done: st.invest.lessonsDone.length };
}

/** Coach hors ligne : règles écrites à l'avance. Retourne le conseil le plus utile du moment. */
export function coach(st, ops, ym, taxMonthly) {
  const plan = savingsPlan(st, ops, ym, taxMonthly);
  const c = env(st, 'coussin');
  const pct = plan.cushionPct;
  const tips = [];
  if (!st.profile.salary) tips.push('Indique ton salaire dans Réglages : le coach a besoin de savoir ce qui rentre chaque mois.');
  if (pct < 100) {
    const per = (plan.parts.find((p) => p.id === 'coussin') || {}).cents || 0;
    const left = Math.max(0, plan.cushionTarget - c.saved);
    const months = per > 0 ? Math.ceil(left / per) : null;
    const when = months ? monthName(addMonths(ym, months)) : null;
    tips.push(`Ton coussin pour imprévus est à ${pct}\u00a0%. Continue de le remplir d’abord : investir viendra ensuite${when ? ', vers ' + when : ''}.`);
  }
  for (const p of st.envelopes.filter((e) => e.kind === 'projet' && e.date)) {
    const n = monthsBetween(ym, ymOf(p.date));
    if (n >= 0 && n < 24) tips.push(`Ton projet « ${p.name} » est dans ${n} mois : garde cet argent sur un livret.`);
  }
  const h = st.invest.holdings;
  if (h.length >= 2 && h[h.length - 1].cents < h[h.length - 2].cents * 0.9) {
    tips.push('Tes placements ont baissé de plus de 10\u00a0%. C’est normal de temps en temps : ne vends rien dans la précipitation (leçon 10).');
  }
  if (pct >= 100 && !st.invest.profile) tips.push('Ton coussin est complet. Réponds aux 6 questions du profil pour savoir comment investir.');
  if (pct >= 100 && st.invest.profile) {
    const inv = (plan.parts.find((p) => p.id === 'invest') || {}).cents || 0;
    tips.push(`Ton coussin est complet : tu peux commencer à investir ${inv ? fmtEuro(inv) : '50 €'} par mois, en versement programmé.`);
  }
  return tips;
}
const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
export const monthName = (ym, withYear = false) => MONTHS_FR[Number(ym.slice(5, 7)) - 1] + (withYear ? ' ' + ym.slice(0, 4) : '');
export const fmtEuro = (c, dec = false) => (c / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: dec ? 2 : (c % 100 ? 2 : 0), minimumFractionDigits: dec ? 2 : (c % 100 ? 2 : 0) });

// ---------- avances et prêts ----------
export const debtLeft = (d) => Math.max(0, d.cents - (d.paid || 0));
export function debtTotals(st) {
  const open = st.debts.filter((d) => !d.done);
  return {
    owed: open.filter((d) => d.dir === 'owed').reduce((s, d) => s + debtLeft(d), 0),
    owe: open.filter((d) => d.dir === 'owe').reduce((s, d) => s + debtLeft(d), 0),
    open,
  };
}
/** Rappel doux : prêts dont le délai choisi est passé. */
export function debtReminders(st, today) {
  return st.debts.filter((d) => !d.done && d.dir === 'owed' && d.remindDays && daysBetween(d.createdAt.slice(0, 10), today) >= d.remindDays
    && !(st.snooze['debt:' + d.id] && st.snooze['debt:' + d.id] > today));
}

// ---------- point de la semaine ----------
export function weekCheckDue(st, today) {
  const last = st.week.lastCheck || (st.createdAt || '').slice(0, 10);
  return last ? daysBetween(last, today) >= 7 : false;
}
export function lastWeekOps(ops, today) {
  const from = addDays(today, -7);
  return live(ops).filter((o) => o.sens === 'out' && o.date > from && o.date <= today && o.kind !== 'virement').sort((a, b) => b.date.localeCompare(a.date));
}
