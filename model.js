// Logique pure de FinanceL : aucun accès au DOM ni au stockage, tout se teste avec Node.
// Montants en centimes (entiers). Dates « AAAA-MM-JJ », mois « AAAA-MM ».

import { DEFAULT_CATS, DEFAULT_ENVELOPES, DEFAULT_FAMILIES, LOAN_CAT, QUICK_CATS } from './content.js';

export const STATE_VERSION = 11;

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
    families: DEFAULT_FAMILIES.map((f) => ({ ...f })), // catégories de dépenses (Obligatoire, Loisirs, + celles ajoutées)
    plan: { savings: 0, annual: 0 }, // repères de la première répartition (l'épargne vient des projets)
    accounts: [], // livrets : {id, name, noted, notedAt, snap:{clé: montant}} — le solde est noté à la main (voir accountView)
    homeOrder: null, // ordre des blocs de l'accueil
    annuals: [], // dépenses annuelles {id, name, cents, due:'AAAA-MM', repeat:'annuel'|'une-fois', saved, active}
    flags: {}, // découvertes déjà montrées (nouveautés)
    envelopes: DEFAULT_ENVELOPES.map((e) => ({ ...e })),
    debts: [], // {id, dir:'owed'|'owe', who, cents, paid, createdAt, remindDays, monthly, done, opId}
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
  if (st.v < 3) st.v = 3; // format 3 : dépenses annuelles (complétées ci-dessous)
  if (st.v < 4) { migrateFamilies(st, ops); st.v = 4; } // format 4 : Obligatoire / Loisirs / Épargne
  if (st.v < 5) { migrateBills(st, ymOf(todayISO(now))); st.v = 5; } // format 5 : factures variables comptées le mois de la facture
  const smoothFixed = [];
  if (st.v < 6) { smoothFixed.push(...migrateSmooth(st, ops, ymOf(todayISO(now)))); st.v = 6; } // format 6 : factures variables lissées sur 12 mois
  if (st.v < 7) { // format 7 : chaque dépense annuelle a sa sous-catégorie dans l'arbre ; livrets ; ordre de l'accueil
    for (const a of st.annuals || []) if (!a.cat) a.cat = guessCat(st, a.name || '') || 'factures';
    st.v = 7;
  }
  if (st.v < 8) { migrateAccounts(st); st.v = 8; } // format 8 : livrets avec montants attribués librement, compte courant
  if (st.v < 9) { migrateProjects(st); st.v = 9; } // format 9 : plus d'impôts ; projets d'épargne = objectif + date ; « Plaisirs »
  if (st.v < 10) { if (!Array.isArray(st.families)) st.families = DEFAULT_FAMILIES.map((f) => ({ ...f })); st.v = 10; } // format 10 : catégories ajoutables
  const fixPlaisirs = st.v < 11; // format 11 : « Plaisirs » devient une sous-catégorie comme les autres (après les compléments ci-dessous)
  // champs ajoutés plus tard : on complète sans écraser
  const base = defaultState(now);
  for (const k of Object.keys(base)) if (st[k] === undefined) st[k] = base[k];
  for (const k of Object.keys(base.profile)) if (st.profile[k] === undefined) st.profile[k] = base.profile[k];
  for (const k of Object.keys(base.invest)) if (st.invest[k] === undefined) st.invest[k] = base.invest[k];
  for (const k of Object.keys(base.plan)) if (st.plan[k] === undefined) st.plan[k] = base.plan[k];
  for (const e of base.envelopes) if (!st.envelopes.some((x) => x.id === e.id) && !(st.removedEnvelopes || []).includes(e.id)) st.envelopes.push(e);
  if (!st.cats.some((c) => c.id === 'autre')) st.cats.push(base.cats.find((c) => c.id === 'autre'));
  if (fixPlaisirs) {
    // son montant par défaut devient ce qu'elle recevait (le reste du salaire avec la répartition par défaut)
    const pl = st.cats.find((c) => c.id === 'plaisirs');
    if (pl && (st.profile.salary || 0) > 0) pl.quota = monthPlan({ ...st, months: {} }, ymOf(todayISO(now))).free;
    st.v = 11;
  }
  // opérations du prototype : sens par défaut
  const fixed = [];
  for (const o of ops) {
    if (!o.sens) { o.sens = 'out'; fixed.push(o); }
    if (o.sens === 'in' && !o.kind) { o.kind = 'revenu'; fixed.push(o); }
  }
  fixed.push(...smoothFixed.filter((o) => !fixed.includes(o)));
  return { st, fixed };
}

/**
 * Format 5 → 6 : une facture variable (gaz) est lissée : sa moyenne mensuelle sur 12 mois est comptée chaque mois,
 * et la vraie facture est payée par cette réserve. La réserve démarre avec ce qui est resté sur le compte
 * depuis la dernière facture payée. Les factures déjà ajoutées aux paiements sortent du budget du mois.
 */
function migrateSmooth(st, ops, ym) {
  const fixed = [];
  for (const a of st.annuals || []) if (a.repeat === 'variable') startSmooth(a, ym);
  for (const o of ops) if (o.billOf && !o.kind) { o.kind = 'facture'; o.annualId = o.billOf; fixed.push(o); }
  return fixed;
}
/** Démarre le lissage d'une facture variable au mois ym. */
export function startSmooth(a, ym) {
  if (a.smoothFrom) return a;
  a.smoothFrom = ym;
  const last = sortedBills(a).filter((b) => b.paid && b.billed && b.billed < `${ym}-01`).pop();
  const since = last ? Math.max(0, Math.min(11, monthsBetween(ymOf(last.billed), ym) - 1)) : 0;
  a.reserveStart = since * smoothAvg(a, ym);
  return a;
}

/**
 * Format 3 → 4 : les 4 anciennes familles (obligatoires, libres, saison, imprévus) deviennent
 * Obligatoire et Loisirs ; Vacances et Imprévus deviennent des enveloppes d'épargne.
 * Une catégorie déjà utilisée par un paiement n'est jamais supprimée : elle change seulement de famille.
 */
function migrateFamilies(st, ops) {
  const used = new Set(ops.filter((o) => o.cat).map((o) => o.cat));
  for (const r of st.recurrents || []) used.add(r.cat);
  const TO_OBLIG = ['courses', 'transport', 'abonnements', 'sante'];
  const RENAME = { abonnements: 'Abonnements mensuels', factures: 'Assurances et factures', cadeaux: 'Cadeaux' };
  const vac = st.cats.find((c) => c.id === 'vacances');
  st.cats = st.cats.filter((c) => {
    if (c.id === 'vacances' || c.id === 'imprevus') return used.has(c.id);
    return true;
  }).map((c) => {
    let fam = c.fam;
    if (TO_OBLIG.includes(c.id) || fam === 'imprevu') fam = 'oblig';
    else if (fam === 'facult' || fam === 'saison') fam = 'loisirs';
    const name = RENAME[c.id] && c.name === { abonnements: 'Abonnements', factures: 'Factures et assurances', cadeaux: 'Cadeaux et fêtes' }[c.id] ? RENAME[c.id] : c.name;
    const d = DEFAULT_CATS.find((x) => x.id === c.id);
    const out = { ...c, fam, name, w: d ? d.w : (c.w ?? 5) };
    delete out.share;
    return out;
  });
  for (const d of DEFAULT_CATS) if (!st.cats.some((c) => c.id === d.id)) st.cats.push({ ...d, quota: 0 });
  // enveloppes : le coussin garde son argent ; Imprévus et Voyage arrivent (Voyage reprend le montant mensuel des vacances)
  const cou = st.envelopes.find((e) => e.id === 'coussin');
  if (cou && cou.name === 'Coussin pour imprévus') cou.name = 'Coussin de sécurité';
  const inv = st.envelopes.find((e) => e.id === 'invest');
  if (inv && inv.name === 'Investir sur le long terme') inv.name = 'Investissement';
  for (const e of DEFAULT_ENVELOPES) if (!st.envelopes.some((x) => x.id === e.id)) {
    st.envelopes.push({ ...e, monthly: e.id === 'voyage' ? (vac ? vac.quota || 0 : 0) : e.monthly });
  }
}

export const catById = (st, id) => st.cats.find((c) => c.id === id);
/** Les catégories de dépenses, dans l'ordre (Obligatoire d'abord). */
export const families = (st) => (Array.isArray(st.families) && st.families.length ? st.families : DEFAULT_FAMILIES);
export const famById = (st, id) => families(st).find((f) => f.id === id) || null;
export const isSpendCat = (c) => !!c && !!c.fam && c.fam !== 'epargne';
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
  const fixedOnly = new Set(st.recurrents.filter((r) => r.active).map((r) => r.cat));
  const usable = st.cats.filter((c) => c.id !== 'autre' && isSpendCat(c) && !fixedOnly.has(c.id));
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
export function dueRecurrents(st, today, ops = null) {
  const ym = ymOf(today);
  const out = [];
  for (const r of st.recurrents) {
    if (!r.active) continue;
    let m = r.since && monthsBetween(r.since, addMonths(ym, -2)) < 0 ? r.since : addMonths(ym, -2);
    for (; monthsBetween(m, ym) >= 0; m = addMonths(m, 1)) {
      const key = `${r.id}|${m}`;
      // déjà ajouté… sauf si, ce mois-ci, le paiement a disparu sans avoir été supprimé à la main : on le remet
      const lost = ops && m === ym && st.recDone[key] === true && !ops.some((o) => o.recId === r.id && !o.ignored && o.date.startsWith(m));
      if (st.recDone[key] && !lost) continue;
      const day = Math.min(r.day || 1, daysInMonth(m));
      const date = `${m}-${pad(day)}`;
      if (date > today) continue;
      out.push({ key, op: { date, cents: r.cents, sens: 'out', origin: 'recurrent', cat: r.cat, recId: r.id, label: r.label } });
    }
  }
  // factures variables (gaz, électricité) : ajoutées le jour prévu de leur prélèvement, à leur montant prévu
  const from = addMonths(ym, -2);
  for (const a of activeAnnuals(st)) {
    if (a.repeat !== 'variable') continue;
    for (const b of predictBills(a, 6)) {
      if (b.date > today) break;
      const m = ymOf(b.date);
      if (monthsBetween(from, m) < 0 || (a.autoFrom && monthsBetween(a.autoFrom, m) < 0)) continue;
      const key = `${a.id}|${b.to}`;
      if (st.recDone[key]) continue;
      out.push({ key, bill: { annualId: a.id, from: b.from, to: b.to, date: b.date }, op: { date: b.date, cents: b.cents, sens: 'out', origin: 'recurrent', kind: 'facture', annualId: a.id, cat: billCat(st, a), billOf: a.id, billFrom: b.from, billTo: b.to, label: a.name } });
    }
  }
  return out;
}
/**
 * Où en est chaque paiement récurrent ce mois-ci : passé (le paiement est dans le mois), prévu (son jour n'est pas
 * encore arrivé), ou supprimé à la main. [{r, state:'passe'|'prevu'|'supprime', date, op}]
 */
export function recStatus(st, ops, ym, today) {
  return st.recurrents.filter((r) => r.active && (!r.since || monthsBetween(r.since, ym) >= 0)).map((r) => {
    const date = `${ym}-${pad(Math.min(r.day || 1, daysInMonth(ym)))}`;
    const op = ops.find((o) => o.recId === r.id && !o.ignored && o.date.startsWith(ym));
    const state = op ? 'passe' : st.recDone[`${r.id}|${ym}`] === 'deleted' ? 'supprime' : 'prevu';
    return { r, state, date: op ? op.date : date, op, late: !op && state === 'prevu' && today && date <= today };
  });
}
/** Un paiement récurrent modifié : le paiement de ce mois-ci suit (sous-catégorie, montant, jour). */
export function syncRecurrentOps(st, ops, ym) {
  const changed = [];
  for (const o of ops) {
    if (!o.recId || !o.date.startsWith(ym) || o.ignored) continue;
    const r = st.recurrents.find((x) => x.id === o.recId);
    if (r && o.cat !== r.cat && isExpense(o)) { o.cat = r.cat; changed.push(o); }
  }
  return changed;
}
export const recMonthly = (st, catId) => st.recurrents.filter((r) => r.active && (!catId || r.cat === catId)).reduce((s, r) => s + r.cents, 0);

// ---------- budget du mois ----------
/**
 * Budget du mois d'une sous-catégorie. Obligatoire : son montant par défaut. Loisirs : ce que la règle de
 * l'arbre lui donne (monthPlan). Plus, pour ce mois seulement, ce qui a été déplacé (mo.adjust).
 */
export function quotaOf(st, cat, ym) {
  const adj = (st.months[ym] && st.months[ym].adjust && st.months[ym].adjust[cat.id]) || 0;
  return Math.max(0, (cat.quota || 0) + adj) + smoothQuota(st, cat.id, ym);
}
export function light(spent, quota) {
  if (quota <= 0) return spent > 0 ? 'bad' : 'ok';
  const p = spent / quota;
  return p >= 1 ? (spent > quota ? 'bad' : 'warn') : p >= 0.8 ? 'warn' : 'ok';
}

export function monthSummary(st, ops, ym, today) {
  const inMonth = live(ops).filter((o) => o.date.startsWith(ym));
  const spent = {};
  for (const o of inMonth) if (isExpense(o) && o.cat && !o.billOf) spent[o.cat] = (spent[o.cat] || 0) + o.cents;
  // facture lissée (gaz) : la moyenne du mois est réservée d'office ; la vraie facture est payée par la réserve
  for (const c of st.cats) { const sq = smoothQuota(st, c.id, ym); if (sq) spent[c.id] = (spent[c.id] || 0) + sq; }
  const pending = inMonth.filter(isUnclassified).reduce((s, o) => s + o.cents, 0);
  // dépense annuelle payée : seule la part qui n'était pas dans sa cagnotte pèse sur le mois
  const annualOps = inMonth.filter((o) => o.kind === 'annuel');
  const annualOverflow = annualOps.reduce((s, o) => s + (o.overflow || 0), 0);
  const reserve = monthPlan(st, ym).annualDueNow; // déjà prévu dans l'obligatoire du mois
  const annualHit = Math.max(0, annualOverflow - reserve);
  const income = inMonth.filter(isIncome).reduce((s, o) => s + o.cents, 0);
  // un paiement fixe pas encore passé ce mois-ci est déjà réservé : il ne fait pas partie de « Il te reste »
  const isNow = today && today.startsWith(ym);
  const recReserve = {};
  for (const r of st.recurrents) if (r.active && isNow) recReserve[r.cat] = (recReserve[r.cat] || 0) + r.cents;
  const cats = st.cats.map((c) => {
    const q = quotaOf(st, c, ym);
    const s = spent[c.id] || 0;
    const used = Math.max(s, recReserve[c.id] || 0);
    return { ...c, quota: q, spent: s, used, left: q - s, light: light(s, q), pct: q ? Math.round((s / q) * 100) : 0 };
  });
  const free = cats.filter(isSpendCat); // toutes les dépenses du mois : obligatoire + loisirs
  const freeQuota = free.reduce((s, c) => s + c.quota, 0);
  const freeSpent = free.reduce((s, c) => s + c.used, 0) + pending + annualHit; // « à classer » compte comme dépensé, par prudence
  const reste = freeQuota - freeSpent;
  const dim = daysInMonth(ym);
  const day = today && today.startsWith(ym) ? Number(today.slice(8, 10)) : dim;
  const daysLeft = dim - day + 1;
  const oblig = cats.filter((c) => c.fam === 'oblig');
  const loisirs = cats.filter((c) => c.fam === 'loisirs');
  const fam = (list) => ({ quota: list.reduce((s, c) => s + c.quota, 0), spent: list.reduce((s, c) => s + c.spent, 0) });
  const fams = families(st).map((f) => { const list = cats.filter((c) => c.fam === f.id); return { ...f, list, tot: fam(list) }; });
  return {
    ym, cats, free, oblig, loisirs, fams, famOblig: fam(oblig), famLoisirs: fam(loisirs),
    freeQuota, freeSpent, pending, reste, income, daysLeft, annualOverflow,
    annualPaid: annualOps.reduce((s, o) => s + o.cents, 0),
    savingsUsed: inMonth.filter((o) => o.kind === 'epargne').reduce((s, o) => s + o.cents, 0),
    perDay: daysLeft > 0 ? Math.floor(Math.max(0, reste) / daysLeft) : 0,
    light: light(freeSpent, freeQuota),
    expenses: inMonth.filter(isExpense).reduce((s, o) => s + o.cents, 0),
  };
}

/** Proposition « on les prend sur… » pour une catégorie dépassée. */
export function overspendFix(sum) {
  const over = sum.free.filter((c) => c.spent > c.quota && c.quota > 0).sort((a, b) => (b.spent - b.quota) - (a.spent - a.quota))[0];
  if (!over) return null;
  const need = over.spent - over.quota;
  // on ne prend que sur les loisirs : l'obligatoire ne se rogne pas
  const from = sum.free.filter((c) => c.fam !== 'oblig').filter((c) => c.id !== over.id && c.left >= need).sort((a, b) => b.left - a.left)[0];
  return { over, need, from: from || null };
}

/**
 * Les lignes où prendre (dir 'take') ou remettre (dir 'give') de l'argent, pour ce mois-ci (scope 'month')
 * ou pour tous les mois (scope 'default'). Chaque ligne : {key, type, id, label, fam, cur, max}.
 * withSaved : on peut aussi piocher dans l'épargne déjà mise de côté (ce mois-ci seulement).
 */
export function moveSources(st, ops, ym, { scope = 'month', dir = 'take', exclude = [], withSaved = false, today = null } = {}) {
  const mp = monthPlan(st, ym);
  const sum = scope === 'month' ? monthSummary(st, ops, ym, today) : null;
  const out = [];
  const famIdx = (id) => families(st).findIndex((f) => f.id === id);
  const cats = st.cats.filter((c) => isSpendCat(c) && !exclude.includes('cat:' + c.id)).sort((x, y) => famIdx(x.fam) - famIdx(y.fam));
  for (const c of cats) {
    const cur = scope === 'month' ? quotaOf(st, c, ym) - smoothQuota(st, c.id, ym) : c.quota || 0;
    const spent = sum ? (sum.cats.find((x) => x.id === c.id) || {}).spent || 0 : 0;
    // toutes les sous-catégories sont proposées ; « left » : ce qui n'est pas encore dépensé ni réservé
    // par un paiement fixe (loyer, box…). Prendre plus que « left » est permis, mais la ligne sera dépassée.
    const left = Math.max(0, cur - Math.max(spent, recMonthly(st, c.id)));
    const max = dir === 'give' ? Infinity : cur;
    out.push({ key: 'cat:' + c.id, type: 'cat', id: c.id, label: c.name, fam: c.fam, cur, max, left });
  }
  for (const e of st.envelopes) {
    if (exclude.includes('env:' + e.id)) continue;
    const part = (mp.projects.find((p) => p.id === e.id) || { cents: 0 }).cents;
    if (scope === 'month') {
      if ((st.months[ym] || {}).saved && dir === 'take') continue; // déjà viré
      if (dir === 'take' && part <= 0) continue;
      out.push({ key: 'env:' + e.id, type: 'env', id: e.id, label: e.name, fam: 'epargne', cur: part, max: dir === 'take' ? part : Infinity });
    } else {
      if (e.end && e.target) continue; // calculé tout seul depuis son objectif et sa date
      // ce qu'il reçoit vraiment (un plafond presque atteint le limite) et ce qu'il peut encore recevoir
      const eff = potMonthly(st, e, ym);
      const room = e.target ? Math.max(0, e.target - (e.saved || 0)) - eff : Infinity;
      if (dir === 'take' && !(eff > 0)) continue;
      if (dir === 'give' && !(room > 0)) continue;
      out.push({ key: 'env:' + e.id, type: 'env', id: e.id, label: e.name, fam: 'epargne', cur: eff, max: dir === 'take' ? eff : room });
    }
  }
  if (scope === 'month' && dir === 'take') {
    // de l'argent en plus ce mois-ci (prime, remboursement, cadeau…) : il peut financer ce qui est demandé
    out.unshift({ key: 'income:extra', type: 'income', id: 'extra', label: 'Une rentrée d’argent en plus', fam: 'income', cur: freeIncome(st, ops, ym), max: Infinity });
  }
  if (withSaved && scope === 'month' && dir === 'take') {
    for (const e of st.envelopes) if ((e.saved || 0) > 0) out.push({ key: 'saved:' + e.id, type: 'saved', id: e.id, label: `Déjà de côté : ${e.name}`, fam: 'saved', cur: e.saved, max: e.saved });
  }
  return out;
}
/** Les entrées d'argent du mois autres que le salaire, pas encore placées dans le budget (mo.extraIn). */
export function freeIncome(st, ops, ym) {
  const got = live(ops || []).filter((o) => isIncome(o) && o.date.startsWith(ym) && o.income !== 'salaire').reduce((t, o) => t + o.cents, 0);
  return Math.max(0, got - ((st.months[ym] || {}).extraIn || 0));
}
/**
 * Applique une redistribution. picks : [{key, cents}] (cents > 0). dir 'take' : on retire de ces lignes ;
 * 'give' : on leur ajoute.
 */
export function applyMoves(st, ym, scope, dir, picks) {
  const mo = st.months[ym] = st.months[ym] || {};
  const sign = dir === 'take' ? -1 : 1;
  let total = 0;
  for (const p of picks) {
    if (!(p.cents > 0)) continue;
    total += p.cents;
    const [type, id] = p.key.split(':');
    if (type === 'cat') {
      const c = catById(st, id);
      if (!c) continue;
      if (scope === 'default') c.quota = Math.max(0, (c.quota || 0) + sign * p.cents);
      else { mo.adjust = mo.adjust || {}; mo.adjust[id] = (mo.adjust[id] || 0) + sign * p.cents; }
    } else if (type === 'env') {
      const e = env(st, id);
      if (!e) continue;
      if (scope === 'default') e.monthly = Math.max(0, (e.target && e.end ? e.monthly || 0 : potMonthly(st, e, ym)) + sign * p.cents);
      else { mo.saveAdj = mo.saveAdj || {}; mo.saveAdj[id] = (mo.saveAdj[id] || 0) + sign * p.cents; }
    } else if (type === 'income' && dir === 'take') {
      mo.extraIn = (mo.extraIn || 0) + p.cents;
    } else if (type === 'saved' && dir === 'take') {
      const e = env(st, id);
      if (!e) continue;
      const c = Math.min(p.cents, e.saved || 0);
      e.saved -= c; holderMoved(st, 'env:' + e.id, -c);
      mo.cover = (mo.cover || 0) + c;
    }
  }
  return total;
}
/**
 * Met une ligne (sous-catégorie ou projet à montant fixe) à `next`, en partant du montant affiché ce mois-ci.
 * scope 'month' : ce mois-ci seulement. scope 'default' : le montant par défaut devient `next` et ce mois-ci
 * aussi (le changement du mois sur cette ligne est effacé : pas de décalage qui traîne).
 */
export function setLine(st, ym, scope, key, next) {
  const [type, id] = key.split(':');
  const mo = st.months[ym] = st.months[ym] || {};
  if (type === 'cat') {
    const c = catById(st, id);
    if (!c) return;
    if (scope === 'default') { c.quota = Math.max(0, next); if (mo.adjust) delete mo.adjust[id]; }
    else { mo.adjust = mo.adjust || {}; mo.adjust[id] = next - (c.quota || 0); }
  } else if (type === 'env') {
    const e = env(st, id);
    if (!e) return;
    const base = potMonthly(st, e, ym);
    if (scope === 'default' && !(e.end && e.target)) { e.monthly = Math.max(0, next); if (mo.saveAdj) delete mo.saveAdj[id]; }
    else { mo.saveAdj = mo.saveAdj || {}; mo.saveAdj[id] = next - base; }
  }
}
/** Change le budget d'une ligne (sous-catégorie ou projet) de delta, pour ce mois ou par défaut. */
export function shiftLine(st, ym, scope, key, delta) {
  if (!delta) return;
  applyMoves(st, ym, scope, delta > 0 ? 'give' : 'take', [{ key, cents: Math.abs(delta) }]);
}
/** Compatibilité : anciennes sources d'un dépassement. */
export function overspendSources(st, ops, ym, today, catId) {
  return moveSources(st, ops, ym, { scope: 'month', dir: 'take', exclude: ['cat:' + catId], withSaved: true, today });
}
/** Un dépassement couvert : la sous-catégorie monte de ce qui a été pris ailleurs (retenu dans mo.raised). */
export function coverOverspend(st, ym, catId, picks) {
  const total = applyMoves(st, ym, 'month', 'take', picks);
  const mo = st.months[ym];
  mo.adjust = mo.adjust || {};
  mo.adjust[catId] = (mo.adjust[catId] || 0) + total;
  mo.raised = mo.raised || {};
  mo.raised[catId] = (mo.raised[catId] || 0) + total;
  return total;
}
/** Un dépassement qui n'en est plus un (paiement supprimé ou corrigé) : combien on peut rendre. */
export function raisedBack(st, ops, ym, today) {
  const raised = (st.months[ym] || {}).raised || {};
  const sum = monthSummary(st, ops, ym, today);
  const out = [];
  for (const [id, r] of Object.entries(raised)) {
    const c = sum.cats.find((x) => x.id === id);
    if (!c || !(r > 0)) continue;
    const free = Math.min(r, c.quota - c.spent);
    if (free > 0) out.push({ id, name: c.name, cents: free, quota: c.quota, back: c.quota - free, spent: c.spent });
  }
  return out;
}
/** Rendre ce qui n'est plus utile : la sous-catégorie redescend, l'argent part où on le dit (picks, dir 'give'). */
export function giveBack(st, ym, catId, cents, picks) {
  const mo = st.months[ym] = st.months[ym] || {};
  mo.adjust = mo.adjust || {};
  mo.adjust[catId] = (mo.adjust[catId] || 0) - cents;
  if (mo.raised) mo.raised[catId] = Math.max(0, (mo.raised[catId] || 0) - cents);
  applyMoves(st, ym, 'month', 'give', picks);
}
/** Combler un manque du mois avec une enveloppe d'épargne déjà faite. */
export function coverDeficit(st, ym, envId, cents) {
  const e = env(st, envId);
  if (!e || cents <= 0) return 0;
  const c = Math.min(cents, e.saved || 0);
  e.saved -= c; holderMoved(st, 'env:' + e.id, -c);
  const mo = st.months[ym] = st.months[ym] || {};
  mo.cover = (mo.cover || 0) + c;
  return c;
}

// ---------- répartition du salaire ----------
/** Propose les montants par catégorie. Règle de départ 50/30/20, ajustée aux dépenses réelles après 2 mois. */
export function proposeSplit(st, ops, ym) {
  const salary = st.profile.salary || 0;
  const quotas = {};
  const spendCats = st.cats.filter(isSpendCat);
  // 1. paiements fixes (loyer, forfaits, abonnements…) : leur montant, d'office
  const fixedOf = {};
  let fixed = 0;
  for (const c of spendCats) { fixedOf[c.id] = recMonthly(st, c.id); fixed += fixedOf[c.id]; }
  // factures variables (gaz…) : lissées, leur moyenne mensuelle sur 12 mois chaque mois
  const bills = activeAnnuals(st).filter((a) => a.repeat === 'variable').map((a) => ({ a, cat: billCat(st, a), cents: smoothAvg(a, ym) })).filter((b) => b.cents > 0);
  const billsTotal = bills.reduce((t, b) => t + b.cents, 0);
  fixed += billsTotal;
  const billCats = new Set(activeAnnuals(st).filter((a) => a.repeat === 'variable').map((a) => billCat(st, a)));
  let available = Math.max(0, salary - fixed);
  // 2. dépenses annuelles : une facture datée ne se négocie pas, elle passe avant l'épargne
  //    (ce qui tombe ce mois-ci sans être prêt est réservé aussi : c'est le mois qui le paiera)
  const ann = annualPlan(st, ym, Infinity);
  const annualDueNow = Math.min(ann.dueNowMissing, available);
  available -= annualDueNow;
  const annualSave = Math.min(ann.need, available);
  available -= annualSave;
  const annual = annualSave + annualDueNow;
  // 3. épargne : 20 % du salaire, moins si le reste est trop serré (les dépenses annuelles en retard la réduisent d'abord)
  let savings = roundTo(salary * 0.2, 1000);
  if (available - savings < salary * 0.3) savings = Math.max(0, roundTo(available * 0.2, 1000));
  // 4. le reste se partage entre les catégories sans paiement fixe (courses, transport, loisirs…),
  //    selon tes habitudes (2 mois connus) ou les poids de départ
  const pool = Math.max(0, available - savings);
  const varCats = spendCats.filter((c) => !fixedOf[c.id] && !billCats.has(c.id));
  const hist = [addMonths(ym, -1), addMonths(ym, -2)];
  const known = hist.every((m) => live(ops).some((o) => o.date.startsWith(m)));
  const weights = {};
  for (const c of varCats) {
    if (known) {
      const sp = live(ops).filter((o) => isExpense(o) && o.cat === c.id && o.origin !== 'recurrent' && hist.some((m) => o.date.startsWith(m))).reduce((x, o) => x + o.cents, 0) / 2;
      weights[c.id] = sp;
    } else weights[c.id] = c.w || 0;
  }
  const wSum = Object.values(weights).reduce((x, y) => x + y, 0);
  for (const c of spendCats) {
    const share = wSum && weights[c.id] ? roundTo(pool * weights[c.id] / wSum, 500) : 0;
    quotas[c.id] = fixedOf[c.id] + share;
  }
  // le montant des factures du mois s'ajoute tout seul (quotaOf) : on ne le stocke pas dans la catégorie
  const sumFam = (f) => spendCats.filter((c) => c.fam === f).reduce((x, c) => x + quotas[c.id] + bills.filter((b) => b.cat === c.id).reduce((t, b) => t + b.cents, 0), 0);
  // les arrondis ne doivent pas dépasser le salaire : on retire l'excédent de la plus grosse part variable
  const over0 = Object.values(quotas).reduce((t, x) => t + x, 0) + billsTotal + annual + savings - salary;
  if (over0 > 0 && over0 < 1000) { const big = varCats.slice().sort((x, y) => quotas[y.id] - quotas[x.id])[0]; if (big) quotas[big.id] = Math.max(0, quotas[big.id] - over0); }
  const oblig = sumFam('oblig'), loisirs = sumFam('loisirs');
  // pas de marge : ce qui reste (arrondis, aucune sous-catégorie à remplir) part en épargne
  const rest = salary - oblig - loisirs - annual - savings;
  if (rest > 0) savings += rest;
  return { salary, oblig, loisirs, free: oblig + loisirs, bills, billsTotal, annual, annualSave, annualDueNow, annualNeed: ann.need, savings, quotas, basedOnHabits: known };
}
const roundTo = (cents, step) => Math.max(0, Math.round(cents / step) * step);

export function applySplit(st, split, ym) {
  for (const c of st.cats) if (split.quotas[c.id] !== undefined) c.quota = split.quotas[c.id];
  st.plan.savings = split.savings;
  // l'épargne de départ va au coussin de sécurité tant qu'aucun projet n'a de montant par mois
  const c = env(st, 'coussin');
  if (c && split.savings > 0) {
    const others = st.envelopes.filter((e) => e !== c).reduce((t, e) => t + potMonthly(st, e, ym), 0);
    if (!c.monthly && !c.end) c.monthly = Math.max(0, split.savings - others);
  }
  st.plan.annual = split.annualSave || 0;
  st.months[ym] = { ...(st.months[ym] || {}), validated: true, annualReserve: split.annualDueNow || 0 };
}

// ---------- dépenses annuelles ----------
const ceil100 = (c) => Math.ceil(c / 100) * 100;
export const activeAnnuals = (st) => (st.annuals || []).filter((a) => a.active !== false);
/** Prochaine échéance « AAAA-MM » d'un mois de l'année (1-12), à partir du mois ym (inclus). */
export function nextDue(month, ym) {
  const y = Number(ym.slice(0, 4));
  const cand = `${y}-${pad(month)}`;
  return monthsBetween(ym, cand) >= 0 ? cand : `${y + 1}-${pad(month)}`;
}
/**
 * Où en est une dépense annuelle ce mois-ci.
 * monthsLeft : mois pour épargner avant le mois d'échéance (0 = elle tombe ce mois-ci, négatif = en retard).
 * monthly : ce qu'il faudrait mettre de côté ce mois-ci pour être prêt à temps.
 * level : pret | maintenant | urgent | rattraper | tranquille.
 */
/**
 * Format 4 → 5 :
 * - une facture variable (gaz, électricité) n'est plus préparée chaque mois : elle est comptée dans
 *   Obligatoire le mois où elle est prélevée, à son montant complet. Ce qui avait été mis de côté pour elle
 *   rejoint le coussin de sécurité.
 * - les paiements récurrents rangés dans une catégorie générale sont reliés aux nouvelles sous-catégories
 *   d'après leur nom (forfait → Forfait mobile, box → Box internet…).
 */
function migrateBills(st, ym) {
  const cou = (st.envelopes || []).find((e) => e.id === 'coussin');
  for (const a of st.annuals || []) {
    if (a.repeat !== 'variable') continue;
    a.autoFrom = a.autoFrom || ym;
    a.cat = a.cat || guessCat(st, a.name || '') || (st.cats.some((c) => c.id === 'gaz') ? 'gaz' : 'factures');
    if (a.saved && cou) { cou.saved = (cou.saved || 0) + a.saved; a.movedToCushion = a.saved; }
    a.saved = 0;
  }
  for (const r of st.recurrents || []) {
    const g = guessCat(st, r.label || '');
    if (g && ['factures', 'autre', 'abonnements'].includes(r.cat) && g !== r.cat) r.cat = g;
  }
}
const CAT_WORDS = [
  ['loyer', /loyer|bailleur/i],
  ['gaz', /\bgaz\b|engie/i],
  ['elec', /[ée]lec|edf|total ?energ/i],
  ['mobile', /mobile|forfait|portable|t[ée]l[ée]phone|sfr|bouygues|orange|free mobile|sosh|red by/i],
  ['wifi', /\bbox\b|internet|wi-?fi|fibre|livebox|freebox|adsl/i],
  ['abonnements', /netflix|spotify|deezer|disney|prime|canal|youtube|icloud|apple|abonnement|salle de sport|basic.?fit|fitness/i],
  ['factures', /assurance|mutuelle/i],
  ['transport', /navigo|transport|essence|carburant|p[ée]age/i],
];
/** La sous-catégorie qui correspond le mieux à un nom de paiement (null si rien de sûr). */
export function guessCat(st, label) {
  for (const [id, re] of CAT_WORDS) if (re.test(label) && st.cats.some((c) => c.id === id)) return id;
  return null;
}

/** Tous les combien de mois revient une dépense (12 pour une dépense annuelle). */
export const periodOf = (a) => (a.repeat === 'mois' ? Math.max(1, Math.min(24, a.every || 2)) : 12);
export function annualStatus(a, ym) {
  if (a.repeat === 'variable') return variableStatus(a, ym);
  const monthsLeft = monthsBetween(ym, a.due);
  if (a.smooth && a.repeat !== 'une-fois') {
    // lissée sur l'année : 1/12 chaque mois, quoi qu'il arrive ; la cagnotte paie la facture entière,
    // quitte à passer en négatif (le compte avance), et les mois suivants la remboursent
    const ideal = ceil100(a.cents / periodOf(a));
    const saved = a.saved || 0;
    const advance = Math.max(0, a.cents - saved - ideal * Math.max(0, monthsLeft + 1)); // y compris la part du mois de la facture
    return { monthsLeft, missing: 0, monthly: ideal, ideal, smooth: true, advance, level: 'lisse', pct: a.cents ? Math.max(0, Math.min(100, Math.round((saved / a.cents) * 100))) : 100, next: a.cents };
  }
  const missing = Math.max(0, a.cents - (a.saved || 0));
  const monthly = missing === 0 ? 0 : monthsLeft > 0 ? ceil100(missing / monthsLeft) : missing;
  const ideal = ceil100(a.cents / periodOf(a));
  return { monthsLeft, missing, monthly, ideal, level: levelOf(missing, monthsLeft, monthly, ideal), pct: a.cents ? Math.min(100, Math.round(((a.saved || 0) / a.cents) * 100)) : 100, next: a.cents };
}
function levelOf(missing, monthsLeft, monthly, ideal) {
  if (missing === 0) return 'pret';
  if (monthsLeft <= 0) return 'maintenant';
  if (monthsLeft <= 2 || monthly > ideal * 1.5) return 'urgent';
  if (monthly > ideal * 1.25) return 'rattraper';
  return 'tranquille';
}

// ---------- factures variables (gaz, électricité…) ----------
// Une facture variable = des périodes de consommation de longueur irrégulière, chacune facturée
// quelques jours ou semaines après sa fin. a.bills : [{from, to, cents, billed?, paid}] où cents est la
// part qui varie (gaz) ; a.fixed : part fixe par mois ajoutée à chaque facture (abonnement, électricité).
const median = (xs) => { if (!xs.length) return null; const v = xs.slice().sort((x, y) => x - y); const m = Math.floor(v.length / 2); return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2); };
const sortedBills = (a) => (a.bills || []).filter((b) => b.from && b.to && b.to >= b.from).slice().sort((x, y) => x.from.localeCompare(y.from));
const billDays = (b) => daysBetween(b.from, b.to) + 1;
const doy = (d) => daysBetween(`${d.slice(0, 4)}-01-01`, d);
const yearsBack = (d, k) => { const y = Number(d.slice(0, 4)) - k; const md = d.slice(5) === '02-29' ? '02-28' : d.slice(5); return `${y}-${md}`; };
/** Part fixe d'une facture sur n jours. */
const fixedFor = (a, days) => (a.fixed || 0) * Math.max(1, Math.round(days / 30.44)); // 61 jours = 2 mois, 91 jours = 3 mois
/** Coût du jour d : le même jour l'an dernier (ou avant), sinon la facture la plus proche dans la saison. */
function dayRate(bills, d) {
  for (let k = 1; k <= 3; k++) {
    const p = yearsBack(d, k);
    const b = bills.find((x) => x.from <= p && p <= x.to);
    if (b) return b.cents / billDays(b);
  }
  const t = doy(d);
  let best = null, bd = Infinity;
  for (const b of bills) {
    const mid = doy(addDays(b.from, Math.floor(billDays(b) / 2)));
    const dist = Math.min(Math.abs(mid - t), 365 - Math.abs(mid - t));
    if (dist < bd) { bd = dist; best = b; }
  }
  return best ? best.cents / billDays(best) : 0;
}
/** Rythme de facturation appris des factures : durée d'une période, délai entre la fin et le prélèvement. */
export function billRhythm(a) {
  const bills = sortedBills(a).slice(-6);
  const lengths = bills.map(billDays);
  const delays = bills.filter((b) => b.billed).map((b) => daysBetween(b.to, b.billed)).filter((x) => x >= 0 && x <= 90);
  return { length: median(lengths.slice(-4)) || 61, delay: median(delays) ?? 10, delayMin: delays.length ? Math.min(...delays) : 0, delayMax: delays.length ? Math.max(...delays) : 20 };
}
/**
 * Factures à venir : d'abord celles déjà reçues mais pas encore prélevées (montant connu),
 * puis les périodes suivantes prévues jour par jour d'après l'an dernier.
 * Chaque élément : {from, to, cents (total avec la part fixe), date (prélèvement probable), earliest, known}.
 */
export function predictBills(a, count = 8) {
  const bills = sortedBills(a);
  if (!bills.length) return [];
  const r = billRhythm(a);
  const out = [];
  for (const b of bills.filter((x) => !x.paid)) {
    const date = b.billed || addDays(b.to, r.delay);
    out.push({ from: b.from, to: b.to, cents: b.cents + fixedFor(a, billDays(b)), date, earliest: b.billed || addDays(b.to, r.delayMin), known: true });
  }
  let start = addDays(bills[bills.length - 1].to, 1);
  while (out.length < count) {
    const to = addDays(start, r.length - 1);
    let v = 0;
    for (let d = start; d <= to; d = addDays(d, 1)) v += dayRate(bills, d);
    const cents = Math.round((v + fixedFor(a, r.length)) / 100) * 100;
    out.push({ from: start, to, cents, date: addDays(to, r.delay), earliest: addDays(to, r.delayMin), known: false });
    start = addDays(to, 1);
  }
  return out;
}
/** Met à jour l'échéance et le montant affichés d'une facture variable (à appeler après chaque changement). */
export function refreshVariable(a) {
  if (a.repeat !== 'variable') return a;
  const n = predictBills(a, 1)[0];
  if (n) { a.due = ymOf(n.earliest); a.cents = n.cents; a.nextDate = n.date; }
  return a;
}
/** Prochaines échéances d'une dépense (annuelle ou variable) sur les `horizon` mois à partir de ym. */
export function schedule(a, ym, horizon = 12) {
  const out = [];
  if (a.repeat === 'variable') {
    for (const b of predictBills(a, 10)) {
      if (monthsBetween(ym, ymOf(b.date)) >= horizon) break;
      out.push({ ym: ymOf(b.date), cents: b.cents, bill: b });
    }
  } else {
    for (let m = a.due; monthsBetween(ym, m) < horizon; m = addMonths(m, periodOf(a))) {
      out.push({ ym: m, cents: a.cents });
      if (a.repeat === 'une-fois') break;
    }
  }
  return out;
}
/**
 * Facture variable : chaque facture est préparée à son montant prévu (plus haut en hiver, plus bas en été),
 * pendant les mois qui précèdent son prélèvement au plus tôt. Pas de lissage sur l'année.
 * Si elle tombe ce mois-ci, on commence déjà à préparer la suivante.
 */
function variableStatus(a, ym) {
  const list = predictBills(a, 8);
  const sched = schedule(a, ym, 12);
  const first = list[0];
  if (!first) return { monthsLeft: 12, missing: 0, monthly: 0, ideal: 0, level: 'facture', pct: 100, next: 0, yearTotal: 0, sched: [] };
  // pas de mise de côté : la facture est comptée le mois où elle est prélevée, à son montant complet
  const monthsLeft = monthsBetween(ym, ymOf(first.date));
  return { monthsLeft, missing: 0, monthly: 0, ideal: 0, level: monthsLeft <= 0 ? 'maintenant' : 'facture', pct: 100,
    next: first.cents, nextBill: first, yearTotal: sched.reduce((x, b) => x + b.cents, 0), sched };
}
/** Sous-catégorie où apparaît une dépense annuelle (pas variable) dans l'arbre. */
export function annualCat(st, a) {
  if (a.repeat === 'variable') return billCat(st, a);
  if (a.cat && st.cats.some((c) => c.id === a.cat)) return a.cat;
  return st.cats.some((c) => c.id === 'factures') ? 'factures' : (st.cats.find((c) => c.fam === 'oblig') || st.cats[0]).id;
}
/** Sous-catégorie où compter une facture variable. */
export function billCat(st, a) {
  if (a.cat && st.cats.some((c) => c.id === a.cat)) return a.cat;
  return st.cats.some((c) => c.id === 'gaz') ? 'gaz' : 'factures';
}
/**
 * Factures variables prélevées pendant le mois ym : les vraies (déjà payées) et les prévues,
 * chacune à son montant complet (part fixe comprise). [{a, cat, cents, date, from, to, known, past}]
 */
export function billsInMonth(st, ym) {
  const out = [];
  for (const a of activeAnnuals(st)) {
    if (a.repeat !== 'variable') continue;
    const cat = billCat(st, a);
    for (const b of sortedBills(a)) if (b.paid && b.billed && ymOf(b.billed) === ym) out.push({ a, cat, cents: b.cents + fixedFor(a, billDays(b)), date: b.billed, from: b.from, to: b.to, known: true, past: true });
    for (const b of predictBills(a, 10)) {
      if (monthsBetween(ym, ymOf(b.date)) > 0) break;
      if (ymOf(b.date) === ym) out.push({ a, cat, cents: b.cents, date: b.date, from: b.from, to: b.to, known: b.known, past: false });
    }
  }
  return out;
}
/**
 * Moyenne mensuelle d'une facture variable, sur les 12 derniers mois : la consommation des 365 jours avant le mois ym
 * (les vraies factures, et l'estimation de l'an passé pour les jours sans facture) + la part fixe × 12, ÷ 12.
 */
const avgMemo = new Map();
export function smoothAvg(a, ym) {
  const bills = sortedBills(a);
  if (!bills.length) return 0;
  const key = ym + '|' + (a.fixed || 0) + '|' + bills.map((b) => `${b.from}${b.to}${b.cents}`).join(',');
  if (avgMemo.has(key)) return avgMemo.get(key);
  const end = addDays(`${ym}-01`, -1);
  let v = 0;
  for (let d = addDays(end, -364); d <= end; d = addDays(d, 1)) {
    const b = bills.find((x) => x.from <= d && d <= x.to);
    v += b ? b.cents / billDays(b) : dayRate(bills, d);
  }
  const avg = Math.ceil((v + (a.fixed || 0) * 12) / 12 / 100) * 100;
  if (avgMemo.size > 500) avgMemo.clear();
  avgMemo.set(key, avg);
  return avg;
}
/** Montant lissé d'une sous-catégorie pour le mois ym (gaz : la moyenne mensuelle, chaque mois). */
export function smoothQuota(st, catId, ym) {
  let t = 0;
  for (const a of activeAnnuals(st)) if (a.repeat === 'variable' && billCat(st, a) === catId && (!a.smoothFrom || monthsBetween(a.smoothFrom, ym) >= 0)) t += smoothAvg(a, ym);
  return t;
}
/**
 * Réserve lissée à la fin du mois ym : ce qui est resté sur le compte depuis le début du lissage
 * (moyenne × mois écoulés) moins les factures payées depuis. Peut être négative si une grosse facture arrive tôt.
 */
export function smoothReserve(a, ym, opts = {}) {
  const from = a.smoothFrom || ym;
  const months = Math.max(0, monthsBetween(from, ym) + 1);
  const avg = smoothAvg(a, ym);
  let paid = 0;
  for (const b of sortedBills(a)) if (b.paid && b.billed && b.billed >= `${from}-01` && ymOf(b.billed) <= ym) paid += b.cents + fixedFor(a, billDays(b));
  if (opts.withPredicted) for (const b of predictBills(a, 10)) { if (ymOf(b.date) > ym) break; if (ymOf(b.date) >= from && !(b.known && b.paid)) paid += b.cents; }
  return (a.reserveStart || 0) + avg * months - paid;
}
/** Total des factures variables d'une sous-catégorie pour le mois ym. */
export const billQuota = (st, catId, ym) => billsInMonth(st, ym).filter((x) => x.cat === catId).reduce((t, x) => t + x.cents, 0);
/** Une facture prévue vient d'être prélevée : elle devient une vraie facture, la prévision des suivantes s'affine. */
export function recordBill(a, bill, cents) {
  a.bills = a.bills || [];
  const ex = a.bills.find((x) => x.from === bill.from && x.to === bill.to);
  if (ex) { ex.paid = true; ex.billed = ex.billed || bill.date; }
  else a.bills.push({ from: bill.from, to: bill.to, cents: Math.max(0, cents - fixedFor(a, billDays(bill))), billed: bill.date, paid: true, auto: true });
  refreshVariable(a);
}

const LEVEL_RANK = { maintenant: 0, urgent: 1, rattraper: 2, tranquille: 3, facture: 3, lisse: 3, pret: 4 };
/** Toutes les dépenses annuelles, de la plus urgente à la moins urgente. */
export function annualsByUrgency(st, ym) {
  return activeAnnuals(st).map((a) => ({ ...a, st: annualStatus(a, ym) }))
    .sort((x, y) => LEVEL_RANK[x.st.level] - LEVEL_RANK[y.st.level] || monthsBetween(y.due, x.due) || y.st.monthly - x.st.monthly);
}
/**
 * Ce qu'on met de côté ce mois-ci pour les dépenses annuelles, dans la limite de budget.
 * Les plus urgentes sont servies d'abord ; si le budget ne suffit pas, les autres attendent
 * et leur montant mensuel remontera le mois suivant (elles passent « à rattraper »).
 * Une dépense qui tombe ce mois-ci n'est pas mise de côté : il manque `dueNow`, payé par le mois.
 */
export function annualPlan(st, ym, budget = Infinity) {
  const list = annualsByUrgency(st, ym);
  // les factures variables ne sont pas préparées ici : elles sont comptées le mois de la facture (Obligatoire)
  const saving = list.filter((a) => a.repeat !== 'variable' && a.st.monthly > 0 && (a.st.monthsLeft > 0 || a.st.smooth));
  const need = saving.reduce((s, a) => s + a.st.monthly, 0);
  let left = Math.max(0, budget);
  const parts = [];
  for (const a of saving) {
    const c = Math.min(a.st.monthly, left);
    if (c > 0) { parts.push({ id: a.id, cents: c }); left -= c; }
  }
  const dueNow = list.filter((a) => a.repeat !== 'variable' && a.st.monthsLeft <= 0 && a.st.missing > 0);
  const short = saving.filter((a) => (parts.find((p) => p.id === a.id) || { cents: 0 }).cents < a.st.monthly);
  return {
    list, parts, need, total: parts.reduce((s, p) => s + p.cents, 0), short,
    dueNow, dueNowMissing: dueNow.reduce((s, a) => s + a.st.missing, 0),
    yearTotal: list.reduce((s, a) => s + (a.repeat === 'une-fois' ? 0 : a.repeat === 'variable' ? a.st.yearTotal : Math.round((a.cents * 12) / periodOf(a))), 0),
  };
}
/** Une dépense qui ressemble à une dépense annuelle attendue (±20 %, à un mois près). */
export function matchAnnual(st, op) {
  if (op.sens !== 'out' || op.cents <= 0) return null;
  const ym = ymOf(op.date);
  const exp = (a) => a.cents || 1;
  const tol = (a) => (a.repeat === 'variable' ? 0.4 : 0.2);
  return activeAnnuals(st).filter((a) => a.repeat !== 'variable' && Math.abs(monthsBetween(ym, a.due)) <= 1 && Math.abs(op.cents - exp(a)) <= exp(a) * tol(a))
    .sort((x, y) => Math.abs(op.cents - exp(x)) / exp(x) - Math.abs(op.cents - exp(y)) / exp(y))[0] || null;
}
/** Payer une dépense annuelle : la cagnotte paie ce qu'elle peut, le reste pèse sur le mois. Modifie a et op. */
export function payAnnual(a, op) {
  // lissée : la cagnotte paie tout, même si elle passe en négatif (rattrapé par les mois suivants)
  const fromPot = a.smooth && a.repeat !== 'variable' ? op.cents : Math.max(0, Math.min(a.saved || 0, op.cents));
  a.saved = (a.saved || 0) - fromPot;
  op.kind = 'annuel'; op.annualId = a.id; op.fromPot = fromPot; op.overflow = op.cents - fromPot;
  delete op.cat;
  op.prevDue = a.due;
  if (a.repeat === 'variable') {
    // la vraie facture devient une facture connue : la prévision des suivantes s'affine
    op.prevBills = structuredClone(a.bills || []);
    const unpaid = sortedBills(a).find((b) => !b.paid);
    if (unpaid) { const b = a.bills.find((x) => x.from === unpaid.from); b.paid = true; b.billed = b.billed || op.date; }
    else {
      const n = predictBills(a, 1)[0];
      if (n) a.bills.push({ from: n.from, to: n.to, cents: Math.max(0, op.cents - fixedFor(a, billDays(n))), billed: op.date, paid: true });
    }
    refreshVariable(a);
  } else if (a.repeat === 'une-fois') a.active = false;
  else a.due = addMonths(a.due, periodOf(a));
  a.lastPaid = op.date;
  return { fromPot, overflow: op.cents - fromPot };
}
/** Annuler le classement « dépense annuelle » d'un paiement : la cagnotte et l'échéance reviennent. */
export function unpayAnnual(a, op) {
  if (a) {
    a.saved = (a.saved || 0) + (op.fromPot || 0);
    if (op.prevDue) a.due = op.prevDue;
    if (op.prevBills) { a.bills = op.prevBills; refreshVariable(a); }
    a.active = true;
  }
  for (const k of ['kind', 'annualId', 'fromPot', 'overflow', 'prevDue', 'prevBills']) delete op[k];
}

// ---------- épargne ----------
/** Une dépense payée avec une enveloppe d'épargne (imprévu, voyage…) : hors budget, l'enveloppe baisse. */
export function payFromEnvelope(e, op, st = null) {
  op.kind = 'epargne'; op.envId = e.id; delete op.cat;
  const before = e.saved || 0;
  e.saved = Math.max(0, before - op.cents);
  const taken = before - e.saved;
  op.fromSaved = taken;
  // un projet daté (voyage…) : ce qui est dépensé pour lui compte comme atteint (e.spent), sinon le montant
  // par mois remonterait comme si l'argent avait été perdu. L'objectif choisi ne change pas.
  if (isGoal(e) && taken > 0) { e.spent = (e.spent || 0) + taken; op.spentAdd = taken; }
  if (st) holderMoved(st, 'env:' + e.id, e.saved - before);
}
export function unpayFromEnvelope(e, op, st = null) {
  if (e) {
    const back = op.fromSaved ?? op.cents;
    e.saved = (e.saved || 0) + back;
    if (op.spentAdd) e.spent = Math.max(0, (e.spent || 0) - op.spentAdd);
    if (st) holderMoved(st, 'env:' + e.id, back);
  }
  delete op.kind; delete op.envId; delete op.fromSaved; delete op.spentAdd;
}
/** Un projet « objectif + date » (le coussin de sécurité garde son objectif : il se reconstitue). */
export const isGoal = (e) => !!(e && e.kind !== 'coussin' && e.target && e.end);
/** La date d'un projet est passée sans que l'objectif soit atteint : ce qui manque. */
export function goalLate(e, ym) {
  if (!(e && e.target && e.end) || monthsBetween(ym, e.end) >= 0) return 0;
  return Math.max(0, e.target - progressOf(e));
}
/** Où en est un projet : ce qui est de côté, plus (projet daté) ce qui a déjà été dépensé pour lui. */
export const progressOf = (e) => (e.saved || 0) + (isGoal(e) ? e.spent || 0 : 0);
export const env = (st, id) => st.envelopes.find((e) => e.id === id);
/**
 * Supprime un projet d'épargne, quel qu'il soit (coussin compris). Son argent déjà mis de côté va dans le projet
 * toId (avec sa place sur les livrets), ou, sans toId, sort de l'épargne : sur un livret il redevient « sans but ».
 */
export function removeEnvelope(st, id, toId = null) {
  const e = env(st, id);
  if (!e) return;
  const to = toId && toId !== id ? env(st, toId) : null;
  if (to) to.saved = (to.saved || 0) + (e.saved || 0);
  for (const acc of st.accounts || []) {
    const k = 'env:' + id;
    if (!acc.alloc || !acc.alloc[k]) continue;
    if (to) acc.alloc['env:' + to.id] = (acc.alloc['env:' + to.id] || 0) + acc.alloc[k];
    delete acc.alloc[k];
  }
  st.envelopes = st.envelopes.filter((x) => x.id !== id);
  st.removedEnvelopes = [...new Set([...(st.removedEnvelopes || []), id])];
}
/** Le projet qui reçoit l'argent qui n'a plus de place (coussin, sinon le premier projet). */
export const fallbackEnvelope = (st) => env(st, 'coussin') || st.envelopes[0] || null;
export function cushionTarget(st) {
  const oblig = st.cats.filter((c) => c.fam === 'oblig').reduce((s, c) => s + (c.quota || 0), 0);
  return Math.max(3 * oblig, 100000); // au moins 1 000 €
}

/**
 * Ce qu'un projet d'épargne demande ce mois-ci : (objectif − déjà mis de côté) ÷ mois restants jusqu'à sa date
 * (mois de fin compris). Sans date : son montant fixe par mois s'il en a un. Le calcul part du début du mois.
 */
export function potMonthly(st, e, ym) {
  const mo = st.months[ym] || {};
  const thisMonth = mo.saved ? ((mo.savedParts || []).find((p) => p.id === e.id) || { cents: 0 }).cents : 0;
  const before = progressOf(e) - thisMonth;
  if (e.target && e.end) {
    if (monthsBetween(ym, e.end) < 0) return 0;
    return ceil100(Math.max(0, e.target - before) / (monthsBetween(ym, e.end) + 1));
  }
  return e.target ? Math.max(0, Math.min(e.monthly || 0, e.target - before)) : e.monthly || 0;
}
const byName = (a, b) => a.name.localeCompare(b.name, 'fr', { sensitivity: 'base' });
/**
 * Le salaire du mois, suivant la règle de l'arbre :
 * 1. l'obligatoire (montants par défaut, gaz lissé, dépenses annuelles du mois) ;
 * 2. l'épargne : la part lissée de chaque projet (+ ce qui a été ajouté ou retiré ce mois-ci, mo.saveAdj) ;
 * 3. les autres catégories (Loisirs et celles ajoutées) à leurs montants par défaut ;
 * ce qui reste n'est attribué nulle part (free) : l'app propose de le répartir. Tout changement (ce mois-ci : mo.adjust, ou par défaut) est redistribué
 * par l'utilisatrice (applyMoves) : rien ne bouge en douce.
 * deficit > 0 : ce qui est prévu dépasse le salaire (mo.cover : ce qui a été pris sur l'épargne déjà faite).
 */
/** Le mois en cours, vu par l'app : un mois plus loin est une projection (setBaseMonth). */
let BASE_YM = null;
export const setBaseMonth = (ym) => { BASE_YM = ym; };
/**
 * Un mois à venir, comme si chaque mois d'ici là se passait comme prévu : l'épargne de chaque projet et les
 * cagnottes des dépenses annuelles avancent, les échéances passées sont payées. Sans ça, un projet daté ou une
 * dépense annuelle demanderait de plus en plus chaque mois (rien n'aurait été mis de côté entre-temps).
 */
function projectTo(st, ym) {
  const cur = { ...st, envelopes: st.envelopes.map((e) => ({ ...e })), annuals: (st.annuals || []).map((a) => ({ ...a })), __proj: true };
  for (let m = BASE_YM; monthsBetween(m, ym) > 0; m = addMonths(m, 1)) {
    const done = !!(st.months[m] || {}).saved; // déjà viré ce mois-là : déjà compté dans « saved »
    const p = monthPlan(cur, m);
    if (!done) {
      for (const x of p.projects) { const e = cur.envelopes.find((y) => y.id === x.id); if (e) e.saved = (e.saved || 0) + x.cents; }
      for (const x of p.annual.parts) { const a = cur.annuals.find((y) => y.id === x.id); if (a) a.saved = (a.saved || 0) + x.cents; }
    }
    for (const a of cur.annuals) {
      if (a.active === false || a.repeat === 'variable' || !a.due || monthsBetween(a.due, m) < 0) continue;
      a.saved = a.smooth && a.repeat !== 'une-fois' ? (a.saved || 0) - a.cents : Math.max(0, (a.saved || 0) - a.cents);
      if (a.repeat === 'une-fois') a.active = false;
      else while (monthsBetween(a.due, m) >= 0) a.due = addMonths(a.due, periodOf(a));
    }
  }
  return cur;
}
export function monthPlan(st, ym) {
  if (BASE_YM && !st.__proj && monthsBetween(BASE_YM, ym) > 0) return monthPlan(projectTo(st, ym), ym);
  const salary = st.profile.salary || 0;
  const mo = st.months[ym] || {};
  const spendCats = st.cats.filter(isSpendCat);
  const ann = annualPlan(st, ym, Infinity);
  if (mo.saved) {
    // virements du mois déjà faits : les cagnottes des dépenses annuelles gardent ce qui a vraiment été viré
    // (sinon, une fois la cagnotte remplie, sa part du mois disparaîtrait et réapparaîtrait comme « pas attribuée »)
    ann.parts = (mo.savedParts || []).filter((p) => p.annual && ann.list.some((a) => a.id === p.annual)).map((p) => ({ id: p.annual, cents: p.cents }));
    ann.total = ann.parts.reduce((t, p) => t + p.cents, 0);
  }
  const annByCat = {};
  const addAnn = (a, cents) => { if (cents > 0) { const c = annualCat(st, a); annByCat[c] = (annByCat[c] || 0) + cents; } };
  for (const p of ann.parts) addAnn(ann.list.find((a) => a.id === p.id), p.cents);
  for (const a of ann.dueNow) addAnn(a, a.st.missing);
  const adj = mo.adjust || {};
  const catAmt = {};
  for (const c of spendCats) catAmt[c.id] = Math.max(0, (c.quota || 0) + (adj[c.id] || 0)) + smoothQuota(st, c.id, ym) + (annByCat[c.id] || 0);
  const famTot = {};
  for (const c of spendCats) famTot[c.fam] = (famTot[c.fam] || 0) + catAmt[c.id];
  const smooth = spendCats.reduce((t, c) => t + smoothQuota(st, c.id, ym), 0);
  const obligBase = spendCats.filter((c) => c.fam === 'oblig').reduce((t, c) => t + (c.quota || 0), 0);
  const annualTotal = ann.total + ann.dueNowMissing;
  const oblig = famTot.oblig || 0;
  const sAdj = mo.saveAdj || {};
  // virements du mois déjà faits : le mois garde ce qui a vraiment été mis de côté (un ajout ou un retrait
  // fait ensuite ne change que les mois suivants)
  const done = mo.saved ? Object.fromEntries((mo.savedParts || []).filter((p) => !p.annual).map((p) => [p.id, p.cents])) : null;
  const projects = st.envelopes.map((e) => ({ id: e.id, cents: done ? done[e.id] || 0 : Math.max(0, potMonthly(st, e, ym) + (sAdj[e.id] || 0)) }));
  // ancien format : une partie de l'épargne du mois prise pour un dépassement, retirée aux derniers projets
  let cut = mo.saveCut || 0;
  for (let i = projects.length - 1; i >= 0 && cut > 0; i--) { const c = Math.min(cut, projects[i].cents); projects[i].cents -= c; cut -= c; }
  const savings = projects.reduce((t, p) => t + p.cents, 0);
  const spendTotal = Object.values(catAmt).reduce((t, x) => t + x, 0);
  const extra = mo.extraIn || 0;
  const rest = salary + extra + (mo.cover || 0) - spendTotal - savings;
  // ce qui reste du salaire n'est attribué nulle part : à répartir par l'utilisatrice (free)
  const free = Math.max(0, rest);
  const alloc = { ...catAmt };
  const others = families(st).filter((f) => f.id !== 'oblig').map((f) => ({ id: f.id, cents: famTot[f.id] || 0 }));
  const loisirs = famTot.loisirs || 0;
  return { salary, oblig, obligBase, smooth, annual: ann, annualTotal, annualDueNow: ann.dueNowMissing, annByCat, projects: projects.filter((p) => p.cents > 0), savings, loisirs, others, famTot, alloc, catAmt, deficit: Math.max(0, -rest), cover: mo.cover || 0, extra, free };
}
/** Résumé pour les alertes : il manque de l'argent ce mois-ci ? */
export function budgetBalance(st, ym) {
  const p = monthPlan(st, ym);
  return { salary: p.salary, savings: p.savings, deficit: p.salary ? p.deficit : 0, loisirs: p.loisirs, cover: p.cover };
}
/** Combien mettre de côté ce mois, et dans quelle enveloppe : chaque projet, puis les cagnottes des dépenses annuelles. */
export function savingsPlan(st, ops, ym) {
  const plan = monthPlan(st, ym);
  const parts = plan.projects.map((p) => ({ ...p }));
  for (const p of plan.annual.parts) parts.push({ id: 'annuel:' + p.id, annual: p.id, cents: p.cents });
  const out = parts.filter((p) => p.cents > 0);
  const c = env(st, 'coussin');
  const cTarget = c ? c.target || cushionTarget(st) : 0;
  return { parts: out, total: out.reduce((s, x) => s + x.cents, 0), annual: plan.annual, cushionTarget: cTarget, cushionPct: !c ? 100 : cTarget ? Math.min(100, Math.round((c.saved / cTarget) * 100)) : 0 };
}

/** L'enveloppe doit-elle rester disponible, ou peut-elle être investie ? */
export function envelopeAdvice(e, ym) {
  if (e.kind === 'coussin') return { where: 'Livret', text: 'Garde-le disponible, sur un livret A ou LDDS : il doit pouvoir payer un imprévu demain, sans risque de baisse.' };
  if (e.kind === 'pot') return { where: 'Livret', text: 'Une cagnotte à dépenser quand il le faut : garde-la sur un livret, disponible tout de suite. Quand tu t’en sers, classe le paiement « Payé avec mon épargne ».' };
  if (e.kind === 'invest') return { where: 'Placement long terme', text: 'Argent dont tu n’auras pas besoin avant 8 ans ou plus : il peut être investi, une fois le coussin plein.' };
  const n = e.date ? monthsBetween(ym, ymOf(e.date)) : null;
  if (n !== null && n < 60) return { where: 'Livret', text: `Ton projet arrive dans ${n <= 1 ? 'moins de 2 mois' : n + ' mois'} : garde cet argent sur un livret. Investi, il pourrait avoir baissé au moment d’en avoir besoin.` };
  return { where: 'À voir', text: 'Projet à plus de 5 ans : une partie pourrait être investie selon ton profil. La leçon « Risque et durée » explique pourquoi.' };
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
export function coach(st, ops, ym) {
  const plan = savingsPlan(st, ops, ym);
  const c = env(st, 'coussin');
  const pct = plan.cushionPct;
  const tips = [];
  if (!st.profile.salary) tips.push('Indique ton salaire dans Réglages : le coach a besoin de savoir ce qui rentre chaque mois.');
  if (c && pct < 100) {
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

// ---------- arbre de l'argent (pour le schéma en flux) ----------
/**
 * Le salaire du mois partagé en grandes parts, puis en postes, d'après la répartition en place.
 * Chaque nœud : {id, label, cents, children?}. Les montants viennent des montants prévus, pas des dépenses.
 */
export function moneyTree(st, ops, ym) {
  const salary = st.profile.salary || 0;
  const leaf = (id, label, cents, extra = {}) => ({ id, label, cents, ...extra });
  const mp = monthPlan(st, ym);
  const plan = savingsPlan(st, ops, ym);
  // dépenses annuelles : leur part du mois apparaît dans la sous-catégorie choisie (forfait transport → Transport…)
  const catsOf = (fam) => st.cats.filter((c) => c.fam === fam)
    .map((c) => leaf('cat:' + c.id, c.name, quotaOf(st, c, ym) + (mp.annByCat[c.id] || 0), { cat: c.id, annual: mp.annByCat[c.id] || 0 })).filter((x) => x.cents > 0);
  const envName = (id) => (env(st, id) || {}).name || id;
  const savingKids = plan.parts.filter((p) => !p.annual).map((p) => leaf('env:' + p.id, envName(p.id), p.cents, { env: p.id }));
  const fams = families(st);
  const parts = [
    { id: 'oblig', label: (famById(st, 'oblig') || { name: 'Obligatoire' }).name, children: catsOf('oblig') },
    { id: 'epargne', label: 'Épargne', children: savingKids },
    ...fams.filter((f) => f.id !== 'oblig').map((f) => ({ id: f.id, label: f.name, color: f.color, children: catsOf(f.id) })),
    { id: 'marge', label: 'Pas encore attribué', children: mp.free > 0 ? [leaf('libre', 'Pas encore attribué', mp.free, { free: true })] : [] },
  ].map((p) => ({ ...p, children: [...p.children].sort((x, y) => y.cents - x.cents), cents: p.children.reduce((s, c) => s + c.cents, 0) })).filter((p) => p.cents > 0);
  const used = parts.reduce((s, p) => s + p.cents, 0);
  return { salary: salary + mp.extra, base: salary, extra: mp.extra, total: Math.max(salary + mp.extra, used), parts, deficit: salary ? mp.deficit : 0 };
}

// ---------- tableau de bord de l'accueil ----------
/**
 * Ce qui va partir du compte dans les `days` prochains jours : paiements récurrents pas encore passés,
 * factures variables prévues, dépenses annuelles qui tombent. [{date, label, cents, kind, approx, monthOnly, ...}]
 */
export function upcoming(st, ops, today, days = 30) {
  const end = addDays(today, days);
  const ym = ymOf(today);
  const out = [];
  for (const m of [ym, addMonths(ym, 1), addMonths(ym, 2)]) {
    for (const x of recStatus(st, ops, m, today)) {
      if (x.state !== 'prevu' || x.date <= today || x.date > end) continue;
      out.push({ date: x.date, label: x.r.label, cents: x.r.cents, kind: 'rec', cat: x.r.cat });
    }
  }
  for (const a of activeAnnuals(st)) {
    if (a.repeat === 'variable') {
      for (const b of predictBills(a, 4)) {
        if (b.date > end) break;
        if (b.date > today) out.push({ date: b.date, label: a.name, cents: b.cents, kind: 'bill', approx: !b.known, annual: a.id });
      }
    } else {
      const s = annualStatus(a, ym);
      const first = `${a.due}-01`;
      if (first <= end && monthsBetween(ym, a.due) >= 0) out.push({ date: first, label: a.name, cents: a.cents, kind: 'annual', monthOnly: true, annual: a.id, missing: s.missing, smooth: !!s.smooth, advance: s.advance || 0 });
    }
  }
  return out.sort((x, y) => x.date.localeCompare(y.date));
}

/**
 * Les mois à venir (1 à `horizon`) où l'argent risque de manquer : paiements fixes + factures du mois
 * + dépenses annuelles pas prêtes, plus le train de vie habituel (courses, loisirs, épargne prévue).
 * [{ym, gap (positif = ce qui manque), perMonth (à mettre de côté d'ici là), causes:[{label, cents}]}]
 */
export function tightMonths(st, ops, today, horizon = 4) {
  const salary = st.profile.salary || 0;
  if (!salary) return [];
  const ym = ymOf(today);
  const billCats = new Set(activeAnnuals(st).filter((a) => a.repeat === 'variable').map((a) => billCat(st, a)));
  const recCats = new Set(st.recurrents.filter((r) => r.active).map((r) => r.cat));
  const lifestyle = st.cats.filter((c) => isSpendCat(c) && !billCats.has(c.id) && !recCats.has(c.id)).reduce((t, c) => t + (c.quota || 0), 0);
  const vars = activeAnnuals(st).filter((a) => a.repeat === 'variable');
  const mp0 = monthPlan(st, ym);
  const base = recMonthly(st) + lifestyle + mp0.savings + mp0.annualTotal + vars.reduce((t, a) => t + smoothAvg(a, ym), 0);
  const out = [];
  for (let k = 1; k <= horizon; k++) {
    const m = addMonths(ym, k);
    // facture lissée : seul ce que la réserve ne couvre pas au moment de la facture pèse sur le mois
    const causes = [];
    for (const b of billsInMonth(st, m).filter((x) => !x.past)) {
      const before = smoothReserve(b.a, m, { withPredicted: true }) + b.cents; // réserve juste avant cette facture
      const short = Math.max(0, b.cents - before);
      if (short > 0) causes.push({ label: `${b.a.name} (réserve insuffisante)`, cents: short, approx: !b.known });
    }
    for (const a of activeAnnuals(st)) {
      if (a.repeat === 'variable' || a.smooth || a.due !== m) continue;
      const s = annualStatus(a, ym);
      const ready = (a.saved || 0) + s.monthly * monthsBetween(ym, m);
      const miss = Math.max(0, a.cents - ready);
      if (miss > 0) causes.push({ label: a.name, cents: miss, missing: true });
    }
    const extra = causes.reduce((t, c) => t + c.cents, 0);
    const gap = base + extra - salary;
    if (extra > 0 && gap > 0) out.push({ ym: m, gap, extra, perMonth: Math.ceil(gap / k / 100) * 100, months: k, causes });
  }
  return out;
}

/** Les sous-catégories qui s'emballent ce mois-ci : budget dépassé, presque atteint, ou trop vite pour la date. */
export function catPace(st, ops, today) {
  const ym = ymOf(today);
  const sum = monthSummary(st, ops, ym, today);
  const day = Number(today.slice(8, 10));
  const dayPct = day / daysInMonth(ym);
  const fixedCats = new Set([...st.recurrents.filter((r) => r.active).map((r) => r.cat), ...activeAnnuals(st).filter((a) => a.repeat === 'variable').map((a) => billCat(st, a))]);
  const countIn = (catId, m) => live(ops).filter((o) => isExpense(o) && o.cat === catId && o.date.startsWith(m)).length;
  const out = [];
  for (const c of sum.free) {
    if (fixedCats.has(c.id) || !c.spent) continue;
    const n = countIn(c.id, ym);
    const usual = (countIn(c.id, addMonths(ym, -1)) + countIn(c.id, addMonths(ym, -2))) / 2;
    const pct = c.quota ? c.spent / c.quota : Infinity;
    let level = null, why = null;
    if (c.spent > c.quota) { level = 'bad'; why = 'over'; }
    else if (pct >= 0.8) { level = 'warn'; why = 'almost'; }
    else if (pct >= 0.5 && pct > dayPct + 0.25) { level = 'warn'; why = 'fast'; }
    else if (usual >= 2 && n >= 4 && n >= usual * 1.5) { level = 'info'; why = 'many'; }
    if (level) out.push({ cat: c, level, why, n, usual: Math.round(usual), pct: Math.round(pct * 100), dayPct: Math.round(dayPct * 100) });
  }
  const rank = { bad: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level] || b.pct - a.pct);
}

// ---------- le mois en cours, depuis le salaire (widget « Il te reste ») ----------
/**
 * Le salaire du mois moins tout ce qui est déjà parti (dépenses, épargne virée, réserve du gaz lissé).
 * Ce qui reste couvre ce qui doit encore partir ce mois-ci (loyer pas encore prélevé, épargne à virer…)
 * et le quotidien. À la fin du mois, le reste est mis de côté : on repart de zéro le mois suivant.
 */
export function monthFlow(st, ops, ym, today) {
  const inMonth = live(ops).filter((o) => o.date.startsWith(ym));
  const income = inMonth.filter(isIncome).reduce((t, o) => t + o.cents, 0);
  const base = income || st.profile.salary || 0;
  const spent = inMonth.filter((o) => isExpense(o) && !o.billOf).reduce((t, o) => t + o.cents, 0)
    + inMonth.filter((o) => o.kind === 'annuel').reduce((t, o) => t + (o.overflow || 0), 0);
  const mo = st.months[ym] || {};
  const smooth = activeAnnuals(st).filter((a) => a.repeat === 'variable' && (!a.smoothFrom || monthsBetween(a.smoothFrom, ym) >= 0)).reduce((t, a) => t + smoothAvg(a, ym), 0);
  const savedOut = (mo.saved ? mo.savedTotal || 0 : 0) + (mo.extraSaved || 0);
  const setAside = savedOut + smooth;
  const reste = base - spent - setAside;
  // ce qui doit encore partir ce mois-ci
  const toGo = [];
  const isNow = today && today.startsWith(ym);
  if (isNow) {
    for (const x of recStatus(st, ops, ym, today)) if (x.state === 'prevu') toGo.push({ label: x.r.label, cents: x.r.cents, date: x.date, kind: 'rec' });
    if (!mo.saved && st.profile.onboarded) {
      const plan = savingsPlan(st, ops, ym);
      if (plan.total > 0) toGo.push({ label: 'Épargne à virer', cents: plan.total, kind: 'save' });
    }
  }
  const toGoTotal = toGo.reduce((t, x) => t + x.cents, 0);
  const free = reste - toGoTotal;
  const dim = daysInMonth(ym);
  const day = isNow ? Number(today.slice(8, 10)) : dim;
  const daysLeft = dim - day + 1;
  return { base, fromIncome: income > 0, spent, setAside, savedOut, smooth, reste, toGo, toGoTotal, free, daysLeft,
    perDay: daysLeft > 0 ? Math.floor(Math.max(0, free) / daysLeft / 100) * 100 : 0, pct: base ? Math.min(100, Math.round(((base - Math.max(0, reste)) / base) * 100)) : 0 };
}

// ---------- livrets : solde noté à la main ↔ enveloppes de l'app ----------
/*
 * Un livret (ou le compte courant) : son solde noté à la main (noted, notedAt) et, librement, combien de
 * chaque enveloppe est dessus (alloc : {clé: montant}). Une enveloppe peut être répartie sur plusieurs
 * livrets. Son « livret par défaut » (h.account) suit tout seul l'épargne du mois et les dépenses payées
 * avec elle : son solde estimé et son attribution bougent du même montant.
 */
/** Ce qui peut être rangé dans un livret : enveloppes d'épargne et cagnottes des dépenses annuelles. */
export function holders(st) {
  return [
    ...st.envelopes.map((e) => ({ key: 'env:' + e.id, env: e.id, label: e.name, h: e })),
    ...activeAnnuals(st).filter((a) => a.repeat !== 'variable').map((a) => ({ key: 'ann:' + a.id, annual: a.id, label: a.name, h: a })),
  ];
}
export const holderByKey = (st, key) => holders(st).find((x) => x.key === key) || null;
const accOf = (st, id) => (st.accounts || []).find((a) => a.id === id) || null;
function migrateProjects(st) {
  // impôts : la partie est retirée ; ce qui était de côté devient un projet ordinaire
  const imp = st.envelopes.find((e) => e.kind === 'impots');
  if (imp) {
    if ((imp.saved || 0) > 0) { imp.kind = 'pot'; imp.name = 'Impôts'; } else st.envelopes = st.envelopes.filter((e) => e !== imp);
    st.removedEnvelopes = [...new Set([...(st.removedEnvelopes || []), 'impots'])];
  }
  delete st.payslips; delete st.tax;
  for (const e of st.envelopes) {
    if (e.kind === 'projet' && e.date && !e.end) e.end = ymOf(e.date);
    if (e.smooth && e.to && !e.end) e.end = e.to;
    delete e.smooth; delete e.from; delete e.to;
  }
  delete st.plan.savingsManual;
}
function migrateAccounts(st) {
  for (const acc of st.accounts || []) {
    if (acc.alloc) continue;
    const mine = holders(st).filter((x) => x.h.account === acc.id);
    const snap = acc.snap || {};
    const moved = mine.reduce((t, x) => t + (x.h.saved || 0) - (snap[x.key] ?? (x.h.saved || 0)), 0);
    acc.noted = (acc.noted || 0) + moved;
    acc.alloc = {};
    for (const x of mine) if ((x.h.saved || 0) > 0) acc.alloc[x.key] = x.h.saved;
    acc.kind = acc.kind || 'livret';
    delete acc.snap;
  }
}
/** Combien d'une enveloppe est placé sur les livrets. */
export function placedOf(st, key) { return (st.accounts || []).reduce((t, a) => t + ((a.alloc || {})[key] || 0), 0); }
/**
 * Un livret : son solde, et à quoi sert chaque euro. month (compte courant) : ce qu'il reste pour finir le mois.
 * gap > 0 : de l'argent sans but ; gap < 0 : l'app compte plus que ce qu'il y a.
 */
export function accountView(st, acc, month = 0) {
  const slices = [];
  for (const [key, cents] of Object.entries(acc.alloc || {})) {
    const x = holderByKey(st, key);
    if (x && cents > 0) slices.push({ key, env: x.env, annual: x.annual, label: x.label, cents });
  }
  if (acc.kind === 'courant' && month > 0) slices.push({ key: 'mois', label: 'Pour finir le mois', cents: month, month: true });
  const assigned = slices.reduce((t, x) => t + x.cents, 0);
  const balance = acc.noted || 0;
  const gap = balance - assigned;
  return { acc, slices, assigned, balance, moved: acc.moved || 0, gap, status: Math.abs(gap) < 100 ? 'ok' : gap > 0 ? 'libre' : 'manque' };
}
/** Noter le vrai solde d'un compte (lu dans l'app de la banque). */
export function noteBalance(st, acc, cents, date) { acc.noted = cents; acc.notedAt = date; acc.moved = 0; }
/** Dire combien d'une enveloppe est sur ce livret (rien d'autre ne bouge). */
export function setAlloc(st, acc, key, cents) {
  acc.alloc = acc.alloc || {};
  if (cents > 0) acc.alloc[key] = cents; else delete acc.alloc[key];
}
/**
 * Dire combien d'une enveloppe est sur ce compte. Ce qui dépasse ce qu'elle avait « pas encore placé »
 * s'ajoute à l'enveloppe : l'onglet Épargne montre tout de suite le bon montant. Baisser le montant laisse
 * l'argent dans l'enveloppe, « pas placé » (il a peut-être changé de livret).
 */
export function allocate(st, acc, key, cents) {
  const x = holderByKey(st, key);
  if (!x) return;
  const cur = (acc.alloc || {})[key] || 0;
  const delta = cents - cur;
  if (delta > 0) {
    const unplaced = Math.max(0, (x.h.saved || 0) - placedOf(st, key));
    x.h.saved = (x.h.saved || 0) + delta - Math.min(delta, unplaced);
  } else if (delta < 0) {
    x.h.saved = Math.max(0, (x.h.saved || 0) + delta);
  }
  setAlloc(st, acc, key, cents);
}
/** Le livret par défaut d'une enveloppe (où va son épargne du mois). */
export function placeHolder(st, key, accId) {
  const x = holderByKey(st, key);
  if (!x) return;
  if (accOf(st, accId)) x.h.account = accId; else delete x.h.account;
}
/** L'app a ajouté (delta > 0) ou retiré de l'argent d'une enveloppe : son livret par défaut suit. */
export function holderMoved(st, key, delta) {
  const x = holderByKey(st, key);
  if (!x || !delta) return;
  const move = (acc, d) => {
    acc.alloc = acc.alloc || {};
    const before = acc.alloc[key] || 0;
    const after = Math.max(0, before + d);
    if (after) acc.alloc[key] = after; else delete acc.alloc[key];
    const real = after - before;
    acc.noted = (acc.noted || 0) + real;
    acc.moved = (acc.moved || 0) + real;
    return real;
  };
  const home = accOf(st, x.h.account);
  if (delta > 0) { if (home) move(home, delta); return; }
  // un retrait : d'abord sur son livret habituel, puis sur les autres comptes qui en gardent une partie
  // (l'argent d'un projet supprimé rangé sur un autre livret, par exemple)
  let left = -delta;
  const order = [home, ...(st.accounts || []).filter((a) => a !== home)].filter((a) => a && (a.alloc || {})[key] > 0);
  for (const acc of order) { if (left <= 0) break; left += move(acc, -left); }
}
/**
 * Corriger d'après la banque : de l'argent déjà sur le livret rangé dans une enveloppe (cents > 0),
 * ou sorti d'une enveloppe sans passer par l'app (cents < 0). L'enveloppe change, le solde non.
 */
export function adjustInAccount(st, acc, key, cents) {
  const x = holderByKey(st, key);
  if (!x) return 0;
  acc.alloc = acc.alloc || {};
  const cur = acc.alloc[key] || 0;
  const real = Math.max(-cur, cents);
  setAlloc(st, acc, key, cur + real);
  x.h.saved = (x.h.saved || 0) + real;
  return real;
}
/** L'épargne de l'app qui n'est placée sur aucun livret (en tout ou en partie). */
export function unplacedSavings(st) {
  return holders(st).map((x) => ({ key: x.key, env: x.env, annual: x.annual, label: x.label, cents: (x.h.saved || 0) - placedOf(st, x.key) })).filter((x) => x.cents > 0);
}
