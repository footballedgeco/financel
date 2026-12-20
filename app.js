// FinanceL : écrans et parcours. La logique de calcul est dans model.js, le coffre chiffré dans vault.js.
import * as V from './vault.js';
import * as M from './model.js';
import * as C from './content.js';
import { parseFile, newEntries, parseAmount } from './parse.js';

const APP_VERSION = '1.8.0';
const AUTO_LOCK_MS = 60 * 1000;

const $ = (id) => document.getElementById(id);
const PRE = ['install', 'setup', 'recovery', 'restore', 'lock', 'app'];
function show(id) {
  for (const s of PRE) $(s).hidden = s !== id;
  $('pre-header').hidden = id === 'app';
  if (id !== 'app') { $('tabs').hidden = true; document.querySelector('main').classList.remove('has-tabs'); }
  window.scrollTo(0, 0);
}
function msg(id, text, kind = '') {
  const el = $(id);
  el.hidden = !text;
  el.className = 'msg' + (kind ? ' ' + kind : '');
  el.textContent = text || '';
}
const euro = (c, dec) => M.fmtEuro(c, dec);
const frDate = (d) => d.slice(8, 10) + '/' + d.slice(5, 7);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const longDate = (d) => cap(new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }));
const today = () => M.todayISO();
const thisMonth = () => today().slice(0, 7);
const daysSince = (iso) => Math.floor((Date.now() - Date.parse(iso)) / 86400000);
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const iosVersion = () => { const m = navigator.userAgent.match(/OS (\d+)[._](\d+)/); return m ? `${m[1]}.${m[2]}` : null; };
const uid = () => crypto.randomUUID();
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

// ---------- statistiques techniques (en clair, sans montant ni date de paiement) ----------
async function stats() { return (await V.getMeta('stats')) || {}; }
async function bumpStats(patch) { const s = { ...(await stats()), ...patch }; await V.setMeta('stats', s); return s; }

// ---------- état en mémoire (seulement déverrouillé) ----------
let OPS = [];
let ST = null;
let pendingWords = null;
let pendingPasskey = null;
let restoreMode = false;

// =====================================================================
// Démarrage, première ouverture, verrou (repris du prototype validé)
// =====================================================================
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const s = await stats();
  const now = new Date().toISOString();
  await bumpStats({ firstOpen: s.firstOpen || now, opens: (s.opens || 0) + 1, lastOpen: now, standaloneSeen: s.standaloneSeen || isStandalone() });
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (isIOS() && !isStandalone() && !sessionStorage.getItem('skipInstall')) return show('install');
  route();
}
async function route() {
  const v = await V.getMeta('vault');
  if (!v) return show('setup');
  if (V.isUnlocked()) return enterApp();
  $('lock-faceid').hidden = !v.wrapPrf;
  if (!v.wrapPrf) msg('lock-msg', 'Face ID n’a pas pu être activé sur cet iPhone : utilise ton code de secours.', 'warn');
  show('lock');
}
$('install-skip').onclick = () => { sessionStorage.setItem('skipInstall', '1'); route(); };

$('setup-go').onclick = async () => {
  msg('setup-msg', '');
  if (!V.webauthnAvailable()) {
    msg('setup-msg', 'Cet appareil ne gère pas les clés d’accès. On continue avec le code de secours seul.', 'warn');
    pendingPasskey = { credId: null, prfSalt: null, prf: null, prfEnabled: false };
  } else {
    $('setup-go').disabled = true;
    try {
      pendingPasskey = await V.createPasskey();
    } catch (e) {
      $('setup-go').disabled = false;
      await bumpStats({ passkeyError: e.name || String(e) });
      return msg('setup-msg', `Face ID n’a pas abouti (${e.name || e}). Réessaie.`, 'bad');
    }
    $('setup-go').disabled = false;
    await bumpStats({ passkeyCreated: true, prfOk: !!pendingPasskey.prf });
  }
  pendingWords = restoreMode ? pendingWords : V.newRecoveryCode();
  if (restoreMode) return finishRestore();
  $('recovery-words').replaceChildren(...pendingWords.map((w) => Object.assign(document.createElement('li'), { textContent: w })));
  show('recovery');
};
$('recovery-done').onclick = async () => {
  if (!confirm('Tu as bien noté les 6 mots sur papier ?')) return;
  await V.createVault(pendingPasskey, pendingWords);
  await V.writeCanary();
  await V.setMeta('appVersion', APP_VERSION);
  pendingWords = null;
  pendingPasskey = null;
  enterApp();
};

let restoreData = null;
$('setup-restore').onclick = () => { msg('restore-msg', ''); show('restore'); };
$('restore-cancel').onclick = () => { restoreMode = false; show('setup'); };
$('restore-go').onclick = async () => {
  const f = $('restore-file').files[0];
  const code = $('restore-code').value;
  if (!f || !code.trim()) return msg('restore-msg', 'Choisis le fichier et écris les 6 mots.', 'warn');
  msg('restore-msg', 'Ouverture…');
  try {
    restoreData = await V.openBackup(JSON.parse(await f.text()), code);
  } catch {
    return msg('restore-msg', 'Impossible d’ouvrir cette sauvegarde : fichier ou code incorrect.', 'bad');
  }
  restoreMode = true;
  pendingWords = V.normalizeCode(code).split(' ');
  msg('setup-msg', `Sauvegarde lue : ${restoreData.data.ops.length} opérations. Crée maintenant ton verrou Face ID.`, 'ok');
  show('setup');
};
async function finishRestore() {
  await V.createVault(pendingPasskey, pendingWords, restoreData.dek);
  await V.putOps(restoreData.data.ops);
  if (restoreData.data.state) await V.setState(restoreData.data.state);
  // une sauvegarde au format actuel n'a pas besoin de migration ; une plus ancienne sera migrée (avec sauvegarde avant)
  if (restoreData.data.state && restoreData.data.state.v >= M.STATE_VERSION) await V.setMeta('appVersion', APP_VERSION);
  await V.writeCanary(restoreData.data.canary && restoreData.data.canary.at);
  await bumpStats({ restoredAt: new Date().toISOString() });
  restoreMode = false; restoreData = null; pendingWords = null; pendingPasskey = null;
  enterApp();
}

$('lock-faceid').onclick = async () => {
  msg('lock-msg', '');
  try {
    await V.unlockWithFaceId();
    await bumpStats({ lastFaceId: new Date().toISOString(), faceIdUnlocks: ((await stats()).faceIdUnlocks || 0) + 1 });
    enterApp();
  } catch (e) {
    await bumpStats({ faceIdError: e.name || e.message });
    msg('lock-msg', `Face ID n’a pas abouti (${e.name || e.message}). Réessaie ou utilise le code de secours.`, 'bad');
  }
};
$('lock-code-go').onclick = async () => {
  msg('lock-msg', 'Vérification…');
  try {
    await V.unlockWithCode($('lock-code').value);
    $('lock-code').value = '';
    msg('lock-msg', '');
    enterApp();
  } catch {
    msg('lock-msg', 'Code incorrect.', 'bad');
  }
};
function doLock() {
  V.lock();
  OPS = []; ST = null;
  $('app').replaceChildren();
  closeOverlay();
  route();
}
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > AUTO_LOCK_MS && V.isUnlocked()) doLock();
  else if (V.isUnlocked() && ST) applyRecurrents().then(() => render(true)).catch(() => {}); // un nouveau jour a pu passer
});

// =====================================================================
// Chargement, migration, sauvegarde avant mise à jour
// =====================================================================
async function loadAll() {
  const { ops, broken } = await V.allOps();
  if (broken) await bumpStats({ brokenRecords: broken });
  OPS = ops;
  const old = await V.getState();
  const lastVersion = await V.getMeta('appVersion');
  const upgrading = lastVersion !== APP_VERSION || !old || old.v < M.STATE_VERSION;
  const hasData = OPS.length > 0 || !!old;
  let snap = null;
  if (upgrading && hasData) {
    // 1. Sauvegarde chiffrée des données telles qu'elles sont, avant d'y toucher.
    snap = { from: lastVersion || '0.2', to: APP_VERSION, at: new Date().toISOString(), file: await V.makeBackup() };
    await V.setMeta('preUpdate', snap);
  }
  try {
    // 2. Migration étape par étape (format 1 → 2…).
    const { st, fixed } = M.migrateState(old ? structuredClone(old) : null, OPS);
    if (fixed.length) await V.putOps(fixed);
    if (upgrading && snap) st.updateNotice = { from: snap.from, to: APP_VERSION };
    ST = st;
    await V.setState(ST);
    await V.setMeta('appVersion', APP_VERSION);
  } catch (e) {
    // 3. En cas d'échec : retour aux données d'avant.
    if (snap) {
      const data = await V.openOwnBackup(snap.file);
      await V.clearOps();
      await V.putOps(data.ops);
      if (data.state) await V.setState(data.state);
    }
    throw e;
  }
  await applyRecurrents();
}
async function saveState() { await V.setState(ST); }
async function saveOps(list) {
  for (const o of list) o.id = o.id || uid();
  await V.putOps(list);
  for (const o of list) {
    const i = OPS.findIndex((x) => x.id === o.id);
    if (i >= 0) OPS[i] = o; else OPS.push(o);
  }
}
async function deleteOp(op) {
  await V.deleteOps([op.id]);
  OPS = OPS.filter((o) => o.id !== op.id);
}
async function applyRecurrents() {
  // un paiement récurrent changé de sous-catégorie : celui de ce mois-ci suit
  const moved = M.syncRecurrentOps(ST, OPS, thisMonth());
  if (moved.length) await saveOps(moved);
  const due = M.dueRecurrents(ST, today(), OPS);
  if (!due.length) return;
  const now = new Date().toISOString();
  const list = due.map((d) => ({ ...d.op, createdAt: now }));
  for (const d of due) ST.recDone[d.key] = true;
  // une facture variable ajoutée devient une vraie facture : la prévision des suivantes s'affine
  for (const d of due) if (d.bill) { const a = annualById(d.bill.annualId); if (a) M.recordBill(a, d.bill, d.op.cents); }
  // un récurrent lié à un emprunt rembourse la dette
  for (const o of list) {
    const r = ST.recurrents.find((x) => x.id === o.recId);
    if (r && r.debtId) payDebt(r.debtId, o.cents);
  }
  await saveOps(list);
  await saveState();
}
function payDebt(debtId, cents) {
  const d = ST.debts.find((x) => x.id === debtId);
  if (!d) return;
  d.paid = (d.paid || 0) + cents;
  if (d.paid >= d.cents) {
    d.done = true; d.doneAt = today();
    for (const r of ST.recurrents) if (r.debtId === d.id) r.active = false;
  }
}

async function enterApp() {
  show('app');
  try {
    await loadAll();
  } catch (e) {
    $('app').replaceChildren(h('section', { class: 'card' }, h('h2', null, 'Mise à jour impossible'),
      h('p', null, 'Tes données n’ont pas été modifiées : elles sont revenues à leur état d’avant. Ferme l’app et rouvre-la. Si ça recommence, fais une sauvegarde depuis l’ancienne version et envoie le message ci-dessous.'),
      h('p', { class: 'small' }, String(e && e.message || e))));
    return;
  }
  nav.tab = 'home'; nav.stack = [];
  if (!ST.profile.onboarded) nav.stack = [{ name: 'onb', params: {} }];
  render();
}

// =====================================================================
// Petits outils d'interface
// =====================================================================
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  for (const c of kids.flat(Infinity)) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}
const ICONS = {
  home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  budget: '<circle cx="12" cy="12" r="9"/><path d="M12 3v9l6 5"/>',
  epargne: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a4 4 0 0 1 8 0v2"/>',
  investir: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  annuel: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M8 15h3"/>',
  tree: '<path d="M4 6h4c4 0 4 6 8 6h4M8 6c4 0 4 12 8 12h4M4 6v0"/><circle cx="4" cy="6" r="1.5"/>',
  apple: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  minus: '<path d="M5 12h14"/><circle cx="12" cy="12" r="9"/>',
  inflow: '<circle cx="12" cy="12" r="9"/><path d="M12 7v10M7 12h10"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r="1"/><circle cx="3.5" cy="12" r="1"/><circle cx="3.5" cy="18" r="1"/>',
  hand: '<path d="M7 11V6a2 2 0 0 1 4 0v5M11 10V4a2 2 0 0 1 4 0v7M15 9a2 2 0 0 1 4 0v5a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-3l-2-4a2 2 0 0 1 3-2l2 2"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
};
function icon(name, size = 24) {
  const s = h('span', { 'aria-hidden': 'true', style: `display:inline-flex;width:${size}px;height:${size}px` });
  s.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return s;
}
/** Texte avec mots du lexique entre crochets : « un taux [taux neutre] ». */
function rich(str) {
  const out = [];
  str.split(/(\[[^\]]+\])/).forEach((part) => {
    const m = part.match(/^\[(.+)\]$/);
    if (m) out.push(h('button', { class: 'term', type: 'button', onclick: () => explain(m[1]) }, m[1]));
    else if (part) out.push(part);
  });
  return out;
}
function explain(term) {
  const t = C.TERMS[term] || C.TERMS[Object.keys(C.TERMS).find((k) => k.toLowerCase() === term.toLowerCase())];
  sheet([h('h2', null, cap(term)), h('p', null, t || ''), h('button', { onclick: closeOverlay }, 'Compris')]);
}
let overlayResolve = null;
function sheet(nodes) {
  closeOverlay();
  const ov = h('div', { class: 'overlay', id: 'overlay', onclick: (e) => { if (e.target.id === 'overlay') closeOverlay(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, nodes));
  document.body.append(ov);
  const f = ov.querySelector('input,textarea');
  if (f) setTimeout(() => f.focus(), 50);
}
function closeOverlay(value) {
  const ov = $('overlay');
  if (ov) ov.remove();
  if (overlayResolve) { const r = overlayResolve; overlayResolve = null; r(value); }
}
/** Question avec boutons : retourne la valeur du bouton choisi (undefined si fermé). */
function ask(title, text, buttons) {
  return new Promise((resolve) => {
    sheet([h('h2', null, title), text ? h('p', null, text) : null,
      ...buttons.map((b) => h('button', { class: b.kind || '', onclick: () => closeOverlay(b.value) }, b.label))]);
    overlayResolve = resolve;
  });
}
/** Demande un montant. */
function askAmount(title, text, initial = '', { zero = false } = {}) {
  return new Promise((resolve) => {
    const inp = h('input', { class: 'amount', inputmode: 'decimal', placeholder: '0 €', value: initial, 'aria-label': 'Montant en euros' });
    const err = h('p', { class: 'small', hidden: true }, 'Indique un montant.');
    const ok = () => {
      const c = parseAmount(inp.value);
      if (zero && inp.value.trim() !== '' && c === 0) return closeOverlay(0);
      if (!c || c <= 0) { err.hidden = false; return; }
      closeOverlay(c);
    };
    sheet([h('h2', null, title), text ? h('p', { class: 'muted' }, text) : null, inp, err,
      h('button', { onclick: ok }, 'Valider'), h('button', { class: 'link', onclick: () => closeOverlay() }, 'Annuler')]);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    overlayResolve = resolve;
  });
}
/** Demande un texte court. */
function askText(title, initial = '') {
  return new Promise((resolve) => {
    const inp = h('input', { value: initial, maxlength: '30', 'aria-label': title });
    const ok = () => { const v = inp.value.trim(); if (v) closeOverlay(v); };
    sheet([h('h2', null, title), inp, h('button', { onclick: ok }, 'Valider'), h('button', { class: 'link', onclick: () => closeOverlay() }, 'Annuler')]);
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    overlayResolve = resolve;
  });
}
let toastTimer = null;
function toast(text) {
  const old = $('toast');
  if (old) old.remove();
  document.body.append(h('div', { class: 'toast', id: 'toast', role: 'status' }, text));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { const t = $('toast'); if (t) t.remove(); }, 3500);
}
function amountInput(id, value) {
  return h('input', { id, inputmode: 'decimal', placeholder: '0', value: value ? (value / 100).toLocaleString('fr-FR') : '', autocomplete: 'off' });
}
const readAmount = (id) => parseAmount($(id).value || '');
function bar(spent, quota, kind) {
  const pct = quota > 0 ? Math.min(100, Math.round((spent / quota) * 100)) : (spent > 0 ? 100 : 0);
  return h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-valuemin': '0', 'aria-valuemax': '100' },
    h('span', { class: kind || '', style: `width:${pct}%` }));
}
function statusLine(kind, text) {
  return h('div', { class: 'status ' + kind }, h('span', { class: 'light', 'aria-hidden': 'true' }), text);
}
function item(main, sub, right, onclick) {
  return h('li', null, h('button', { class: 'item', onclick },
    h('span', null, main, sub ? h('span', { class: 'sub' }, sub) : null),
    h('span', { class: 'row', style: 'flex:0 0 auto;gap:6px' }, right ? h('span', { class: 'amt' }, right) : null, onclick ? h('span', { class: 'chev' }, icon('chev', 18)) : null)));
}

// =====================================================================
// Navigation : 4 onglets + écrans empilés
// =====================================================================
const nav = { tab: 'home', stack: [] };
const TABS = [['home', 'Aujourd’hui'], ['budget', 'Budget'], ['annuel', 'Annuel'], ['epargne', 'Épargne'], ['investir', 'Investir']];
const S = {}; // écrans
function current() { return nav.stack.length ? nav.stack[nav.stack.length - 1] : { name: nav.tab, params: {} }; }
function render(keepScroll) {
  if (!ST) return;
  const y = window.scrollY;
  const cur = current();
  if (cur.name !== 'home') homeEdit = false;
  const nodes = S[cur.name](cur.params || {});
  $('app').classList.toggle('reordering', homeEdit);
  $('app').replaceChildren(...nodes.flat(Infinity).filter(Boolean));
  const root = !nav.stack.length;
  $('tabs').hidden = !root;
  document.querySelector('main').classList.toggle('has-tabs', root);
  $('tabs').replaceChildren(...TABS.map(([id, label]) => h('button', {
    'aria-current': nav.tab === id ? 'page' : null, onclick: () => { nav.tab = id; nav.stack = []; render(); },
  }, icon(id), label)));
  window.scrollTo(0, keepScroll ? y : 0);
}
function go(name, params = {}) { nav.stack.push({ name, params }); render(); }
function replace(name, params = {}) { nav.stack.pop(); nav.stack.push({ name, params }); render(); }
function back() { nav.stack.pop(); render(); }
function home() { nav.tab = 'home'; nav.stack = []; render(); }
function backBar(label = 'Retour', onclick = back) {
  return h('button', { class: 'back', onclick }, '‹ ' + label);
}
function title(t, lead) { return [h('h1', null, t), lead ? h('p', { class: 'lead' }, rich(lead)) : null]; }
const prevLabel = () => {
  const p = nav.stack.length > 1 ? nav.stack[nav.stack.length - 2] : { name: nav.tab };
  return { home: 'Aujourd’hui', budget: 'Budget', annuel: 'Annuel', annuelEdit: 'Retour', arbre: 'Mon arbre', repartition: 'Répartition', epargne: 'Épargne', investir: 'Investir', reglages: 'Réglages', paiements: 'Mes paiements', impots: 'Impôts', attente: 'En attente', classer: 'Catégories', cat: 'Catégorie', historique: 'Mes paiements', recurrents: 'Récurrents', lecons: 'Leçons', cats: 'Catégories' }[p.name] || 'Retour';
};

// ---------- calculs du moment ----------
function taxNow() { return M.taxPlan(ST, thisMonth()); }
function summary(ym = thisMonth()) { return M.monthSummary(ST, OPS, ym, today()); }
function snoozed(key) { return ST.snooze[key] && ST.snooze[key] > today(); }
async function snooze(key, days = 1) { ST.snooze[key] = M.addDays(today(), days); await saveState(); render(); }

// =====================================================================
// Aujourd'hui
// =====================================================================
function todos() {
  const t = [];
  const ym = thisMonth();
  const td = today();
  const mo = ST.months[ym] || {};
  if (ST.updateNotice) {
    t.push({ text: `FinanceL a été mise à jour (version ${ST.updateNotice.to}). Une sauvegarde de tes données a été faite juste avant.`,
      btn: 'L’exporter dans Fichiers', act: () => exportPreUpdate(), alt: 'Plus tard', altAct: async () => { delete ST.updateNotice; await saveState(); render(); } });
  }
  const pend = M.unclassified(OPS);
  if (pend.length) t.push({ text: `${plural(pend.length, 'paiement attend', 'paiements attendent')} d’être classé${pend.length > 1 ? 's' : ''}.`, btn: pend.length > 1 ? 'Les classer' : 'Le classer', act: () => go('classer') });
  if (ST.profile.onboarded && !ST.flags.annualIntro && !(ST.annuals || []).length && !snoozed('annIntro')) {
    t.push({ text: 'Nouveau : tes dépenses annuelles. Assurance, taxe, abonnement à l’année : ajoute-les, l’app les prépare chaque mois.',
      btn: 'Les ajouter', act: () => { nav.tab = 'annuel'; nav.stack = []; render(); }, alt: 'Plus tard', altAct: () => snooze('annIntro', 7) });
  }
  if (!mo.validated && ST.profile.salary) t.push({ text: `Nouveau mois : voici ta répartition pour ${M.monthName(ym)}.`, btn: 'La voir', act: () => go('repartition') });
  const recThisMonth = OPS.filter((o) => o.origin === 'recurrent' && o.date.startsWith(ym) && !o.ignored);
  if (recThisMonth.length && !mo.recChecked) {
    const names = recThisMonth.slice(0, 3).map((o) => `${o.label || 'paiement'} ${euro(o.cents)}`).join(', ');
    t.push({ text: `Tes paiements récurrents de ${M.monthName(ym)} sont comptés : ${names}${recThisMonth.length > 3 ? '…' : ''}. Toujours les mêmes montants ?`,
      btn: 'Oui', act: async () => { ST.months[ym] = { ...mo, recChecked: true }; await saveState(); render(); },
      alt: 'Modifier', altAct: () => go('recurrents') });
  }
  for (const d of M.debtReminders(ST, td)) {
    t.push({ text: `${d.who} te doit ${euro(M.debtLeft(d))} depuis ${M.daysBetween(d.createdAt.slice(0, 10), td)} jours. Pense à lui en parler.`,
      btn: 'C’est remboursé', act: () => markDebtDone(d), alt: 'Me le rappeler plus tard', altAct: () => snooze('debt:' + d.id, 7) });
  }
  const tp = taxNow();
  const plan = M.savingsPlan(ST, OPS, ym, tp.monthly);
  if (mo.validated && plan.total > 0 && !mo.saved && !snoozed('save')) {
    t.push({ text: `Ce mois-ci, mets ${euro(plan.total)} de côté.`, btn: 'Voir le détail', act: () => { nav.tab = 'epargne'; nav.stack = []; render(); }, alt: 'Plus tard', altAct: () => snooze('save', 3) });
  }
  const prev = M.addMonths(ym, -1);
  const started = !ST.profile.startMonth || M.monthsBetween(ST.profile.startMonth, prev) >= 0;
  if (ST.profile.onboarded && started && !ST.payslips[prev] && !snoozed('slip')) {
    t.push({ text: `Ta fiche de paie de ${M.monthName(prev)} est arrivée ? Deux chiffres suffisent.`, btn: 'Les saisir', act: () => go('fiche', { ym: prev }), alt: 'Pas encore', altAct: () => snooze('slip', 3) });
  }
  const mm = Number(ym.slice(5, 7));
  if ((mm === 4 || mm === 5) && !snoozed('declare')) t.push({ text: 'C’est le moment de déclarer tes revenus (avril–mai).', btn: 'Comment faire', act: () => go('declarer'), alt: 'C’est fait', altAct: () => snooze('declare', 60) });
  if (M.weekCheckDue(ST, td)) {
    const n = M.lastWeekOps(OPS, td).length;
    t.push({ text: `Point de la semaine : ${plural(n, 'paiement enregistré', 'paiements enregistrés')}. Il en manque ?`, btn: 'Faire le point', act: () => go('paiements') });
  }
  if (!ST.backup.last || M.daysBetween(ST.backup.last.slice(0, 10), td) >= 7) {
    if (!snoozed('backup')) t.push({ text: 'Sauvegarde de la semaine : 1 minute pour ne rien perdre.', btn: 'Sauvegarder maintenant', act: () => doBackup(), alt: 'Plus tard', altAct: () => snooze('backup', 2) });
  }
  return t;
}
async function moveQuota(toId, fromId, cents) {
  const ym = thisMonth();
  const mo = ST.months[ym] = ST.months[ym] || {};
  mo.adjust = mo.adjust || {};
  mo.adjust[toId] = (mo.adjust[toId] || 0) + cents;
  mo.adjust[fromId] = (mo.adjust[fromId] || 0) - cents;
  await saveState();
  toast('C’est fait. Le budget est rééquilibré pour ce mois.');
  render();
}

/**
 * Le tableau de bord : ce qui demande de l'attention maintenant ou bientôt, du plus urgent au moins urgent.
 * Chaque alerte : {key, level:'bad'|'warn'|'info', title, text, btn, act}.
 */
function alerts() {
  const out = [];
  const ym = thisMonth(), td = today();
  const sum = summary(ym);
  const dd = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const tabTo = (t) => () => { nav.tab = t; nav.stack = []; render(); };
  if (sum.freeQuota > 0 && sum.reste < 0) out.push({ key: 'reste', level: 'bad', title: `Budget du mois dépassé de ${euro(-sum.reste)}`, text: 'Freine sur les loisirs jusqu’à la fin du mois, ou prends sur ton épargne Imprévus si c’en était un.', btn: 'Voir le budget', act: tabTo('budget') });
  // 1. dépenses annuelles pas prêtes à temps
  for (const a of M.annualsByUrgency(ST, ym)) {
    if (a.repeat === 'variable' || !['maintenant', 'urgent', 'rattraper'].includes(a.st.level)) continue;
    const when = a.st.monthsLeft <= 0 ? 'ce mois-ci' : `en ${M.monthName(a.due)}`;
    out.push({ key: 'ann:' + a.id, level: a.st.level === 'rattraper' ? 'warn' : 'bad', title: `${a.name} : il manque ${euro(a.st.missing)}`,
      text: a.st.monthsLeft > 0 ? `${euro(a.cents)} à payer ${when}. Mets ${euro(a.st.monthly)} de côté par mois pour être prête.` : `${euro(a.cents)} à payer ${when} : la cagnotte n’a que ${euro(a.saved || 0)}, le reste sera pris sur ton mois.`,
      btn: 'Voir', act: () => go('annuelEdit', { id: a.id }) });
  }
  // 2. un mois à venir trop chargé (grosse facture de gaz, dépense annuelle pas prête)
  for (const m of M.tightMonths(ST, OPS, td, taxNow().monthly)) {
    const pot = ST.envelopes.find((e) => e.id === 'imprevus' && e.kind === 'pot');
    out.push({ key: 'tight:' + m.ym, level: m.months <= 1 ? 'bad' : 'warn', title: `${cap(M.monthName(m.ym))} sera serré : il manquera ≈${euro(m.gap)}`,
      text: `${m.causes.map((c) => `${c.label} ${c.approx ? '≈' : ''}${euro(c.cents)}${c.missing ? ' pas encore prêts' : ''}`).join(', ')} tombe${m.causes.length > 1 ? 'nt' : ''} ce mois-là. Mets ${euro(m.perMonth)} de côté ${m.months > 1 ? `par mois d’ici là` : 'ce mois-ci'}${pot ? ` dans « ${pot.name} »` : ''}, ou prévois de moins dépenser en loisirs.`,
      btn: 'Voir les 12 prochains mois', act: tabTo('annuel') });
  }
  // 3. les sous-catégories qui s'emballent
  const fix = M.overspendFix(sum);
  for (const p of M.catPace(ST, OPS, td)) {
    const c = p.cat;
    if (p.why === 'over') {
      out.push({ key: 'cat:' + c.id, level: 'bad', title: `${c.name} : budget dépassé de ${euro(c.spent - c.quota)}`, text: `${euro(c.spent)} dépensés pour ${euro(c.quota)} prévus. Prendre la différence sur quoi ?`,
        btn: 'Choisir où la prendre', act: () => go('equilibrer', { id: c.id }) });
    } else if (p.why === 'almost') out.push({ key: 'cat:' + c.id, level: 'warn', title: `${c.name} : ${p.pct} % du budget utilisé`, text: `Il reste ${euro(c.left)} jusqu’à la fin du mois.`, btn: 'Voir', act: () => go('cat', { id: c.id }) });
    else if (p.why === 'fast') out.push({ key: 'cat:' + c.id, level: 'warn', title: `${c.name} : ça part vite`, text: `${p.pct} % du budget déjà utilisé, alors qu’on n’est qu’au ${dd(td)}. Il reste ${euro(c.left)}.`, btn: 'Voir', act: () => go('cat', { id: c.id }) });
    else out.push({ key: 'cat:' + c.id, level: 'info', title: `${c.name} : beaucoup de paiements`, text: `${p.n} paiements ce mois-ci, d’habitude ${p.usual}. Pour l’instant ${euro(c.spent)} sur ${euro(c.quota)}.`, btn: 'Voir', act: () => go('cat', { id: c.id }) });
  }
  // 4. une grosse facture arrive bientôt
  for (const u of M.upcoming(ST, OPS, td, 14)) {
    if (u.kind === 'rec' || u.cents < 5000) continue;
    const n = M.daysBetween(td, u.date);
    out.push({ key: 'soon:' + u.label + u.date, level: 'info', title: u.monthOnly ? `${u.label} tombe en ${M.monthName(u.date.slice(0, 7))}` : `Facture dans ${plural(n, 'jour', 'jours')}`,
      text: u.monthOnly ? `${euro(u.cents)}${u.smooth ? (u.advance ? `, lissée : ton compte avancera ${euro(u.advance)}, remboursés par les mois suivants` : ', lissée : sa cagnotte est prête') : u.missing ? `, il manque ${euro(u.missing)} dans sa cagnotte` : ', sa cagnotte est prête'}.` : `${u.label} : ${u.approx ? 'environ ' : ''}${euro(u.cents)} ${u.approx ? 'vers' : ''} le ${dd(u.date)}. ${(() => { const a = annualById(u.annual); const r = a ? M.smoothReserve(a, u.date.slice(0, 7), { withPredicted: true }) + u.cents : 0; return a ? (r >= u.cents ? ` Ta réserve lissée la couvre (${euro(r)}).` : ` Ta réserve lissée n’aura que ${euro(Math.max(0, r))} : le compte avancera ${euro(u.cents - Math.max(0, r))}.`) : ''; })()}`,
      btn: 'Voir', act: () => go('annuelEdit', { id: u.annual }) });
  }
  const bal = M.budgetBalance(ST, ym, taxNow().monthly);
  if (bal.deficit > 0 && sum.freeQuota > 0) out.push({ key: 'deficit:' + ym, level: 'bad', title: `Ton budget dépasse ton salaire de ${euro(bal.deficit)}`, text: 'L’épargne du mois est déjà à zéro. Où prendre ce qui manque ?', btn: 'Choisir', act: () => go('manque') });
  const rank = { bad: 0, warn: 1, info: 2 };
  return out.filter((x) => !snoozed('al:' + x.key)).sort((a, b) => rank[a.level] - rank[b.level]);
}
let alertsOpen = false;
function dashboard() {
  const list = alerts();
  const shown = alertsOpen ? list : list.slice(0, 3);
  const dot = { bad: '!', warn: '!', info: 'i' };
  return h('section', { class: 'card dash' },
    h('div', { class: 'between' }, h('h2', null, 'Tableau de bord'), list.length ? h('span', { class: 'count' }, plural(list.length, 'point', 'points')) : null),
    list.length ? h('ul', { class: 'alerts' }, shown.map((x) => h('li', { class: 'al ' + x.level },
      h('span', { class: 'ad', 'aria-hidden': 'true' }, dot[x.level]),
      h('div', null, h('p', { class: 'at' }, x.title), h('p', { class: 'ax' }, x.text),
        h('div', { class: 'row', style: 'flex-wrap:wrap;gap:4px 14px' }, h('button', { class: 'link', onclick: x.act }, x.btn), h('button', { class: 'link muted', onclick: () => snooze('al:' + x.key, 7) }, 'Compris'))))))
      : h('p', { class: 'ok-line' }, h('span', { class: 'dot ok' }, '✓'), 'Rien d’inquiétant : tes dépenses et tes prochaines factures sont sous contrôle.'),
    list.length > 3 ? h('button', { class: 'link', onclick: () => { alertsOpen = !alertsOpen; render(true); } }, alertsOpen ? 'Voir moins' : `Voir les ${list.length} points`) : null);
}
function nextDays() {
  const td = today();
  const list = M.upcoming(ST, OPS, td, 30);
  const total = list.reduce((t, u) => t + (u.kind === 'annual' ? (u.smooth ? u.advance : u.missing || 0) : u.cents), 0);
  const short = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  return h('section', { class: 'card' },
    h('div', { class: 'between' }, h('h2', null, 'Les 30 prochains jours'), list.length ? h('span', { class: 'amt' }, euro(total)) : null),
    list.length ? h('ul', { class: 'list upc' }, list.slice(0, 8).map((u) => h('li', { class: 'item' },
      h('span', { class: 'ud' }, u.monthOnly ? cap(M.monthName(u.date.slice(0, 7))).slice(0, 4) + '.' : short(u.date)),
      h('span', { style: 'flex:1;min-width:0' }, u.label, h('span', { class: 'sub' }, u.kind === 'rec' ? 'paiement récurrent' : u.kind === 'bill' ? (u.approx ? 'facture prévue · payée par la réserve lissée' : 'facture reçue · payée par la réserve lissée') : u.smooth ? `dépense annuelle lissée${u.advance ? ` · le compte avance ${euro(u.advance)}` : ' · cagnotte prête'}` : u.missing ? `dépense annuelle · il manque ${euro(u.missing)}` : 'dépense annuelle · cagnotte prête')),
      h('span', { class: 'amt' }, (u.approx ? '≈ ' : '') + euro(u.cents)))))
      : h('p', { class: 'small' }, 'Aucun paiement prévu dans les 30 prochains jours.'),
    list.length ? h('p', { class: 'small' }, 'Ces montants sont déjà prévus : dans ton budget du mois pour les paiements récurrents, dans leur réserve pour le gaz et les dépenses annuelles.') : null);
}
// ---------- « Il te reste » : le salaire du mois, ce qui est parti, ce qui doit encore partir ----------
function flowNow(ym = thisMonth()) { return M.monthFlow(ST, OPS, ym, today(), taxNow().monthly); }
/** Mettre de côté ce qui reste d'un mois (le mois se termine à zéro). */
async function saveLeftover(ym, cents) {
  const envs = ST.envelopes.filter((e) => e.kind !== 'impots');
  const id = await ask(`Mettre ${euro(cents)} de côté`, `C’est ce qui reste de ${M.monthName(ym)}. Vire-le vers ton livret, puis choisis l’enveloppe qui le reçoit.`,
    [...envs.map((e) => ({ label: e.name, value: e.id, kind: e.id === 'coussin' ? undefined : 'secondary' })), { label: 'Annuler', value: null, kind: 'link' }]);
  const e = id && M.env(ST, id);
  if (!e) return;
  e.saved = (e.saved || 0) + cents;
  M.holderMoved(ST, 'env:' + e.id, cents);
  const mo = ST.months[ym] = ST.months[ym] || {};
  mo.extraSaved = (mo.extraSaved || 0) + cents;
  if (ym < thisMonth()) mo.closed = true;
  await saveState(); toast(`${euro(cents)} ajoutés à « ${e.name} ».`); render(true);
}
function resteBlock() {
  const ym = thisMonth();
  const f = flowNow(ym);
  if (!ST.profile.salary && !f.fromIncome) {
    return h('section', { class: 'card' }, h('h2', null, 'Ton budget n’est pas encore prêt'),
      h('p', { class: 'muted' }, 'Indique ton salaire et valide ta répartition : l’app saura ce qu’il te reste chaque jour.'),
      h('button', { onclick: () => go(ST.profile.onboarded ? 'repartition' : 'onb') }, 'Préparer mon budget'));
  }
  const light = f.free < 0 ? 'bad' : f.perDay < 500 && f.daysLeft > 3 ? 'warn' : 'ok';
  const dd = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  // le mois dernier s'est terminé avec un reste ? on le met de côté pour repartir de zéro
  const prev = M.addMonths(ym, -1);
  const pm = ST.months[prev] || {};
  const pf = pm.validated && !pm.closed ? M.monthFlow(ST, OPS, prev, today(), taxNow().monthly) : null;
  const endSoon = f.daysLeft <= 3 && f.free > 0;
  const line = (l, v, cls = '') => h('div', { class: 'fl ' + cls }, h('span', null, l), h('span', { class: 'amt' }, v));
  return h('section', { class: 'hero flow ' + light },
    h('div', { onclick: () => explainFlow(f), role: 'button', 'aria-label': 'Comment est calculé ce montant' },
      h('p', { class: 'hk' }, 'Il te reste pour finir le mois'),
      h('p', { class: 'huge' }, euro(f.reste)),
      h('div', { class: 'hbar' }, h('span', { style: `width:${f.pct}%` })),
      h('div', { class: 'between' }, h('span', { class: 'hs' }, h('span', { class: 'light' }), `${euro(f.spent + f.setAside)} partis sur ${euro(f.base)}`),
        h('span', { class: 'hs' }, plural(f.daysLeft, 'jour', 'jours')))),
    h('div', { class: 'fbox' },
      f.toGo.length ? [h('p', { class: 'fk' }, 'Doit encore partir ce mois-ci'),
        f.toGo.map((x) => line(`${x.label}${x.date ? ' · ' + dd(x.date) : ''}`, '− ' + euro(x.cents)))] : null,
      line('Libre pour le quotidien', euro(f.free), 'strong'),
      f.free > 0 ? h('p', { class: 'fs' }, `Courses, sorties, imprévus : ≈ ${euro(f.perDay)} par jour jusqu’à la fin du mois.`)
        : h('p', { class: 'fs' }, `Ce qui doit encore partir dépasse ce qui reste de ${euro(-f.free)}. Freine jusqu’à la fin du mois.`)),
    endSoon ? h('button', { class: 'hbtn', onclick: () => saveLeftover(ym, f.free) }, `Fin du mois : mettre les ${euro(f.free)} restants de côté`) : null,
    pf && pf.reste > 0 ? h('div', { class: 'fbox' }, h('p', { class: 'fs' }, `${cap(M.monthName(prev))} s’est terminé avec ${euro(pf.reste)} en trop.`),
      h('div', { class: 'row', style: 'flex-wrap:wrap' }, h('button', { class: 'hbtn', onclick: () => saveLeftover(prev, pf.reste) }, 'Les mettre de côté'),
        h('button', { class: 'link light-link', onclick: async () => { ST.months[prev] = { ...pm, closed: true }; await saveState(); render(true); } }, 'Ils ne sont plus là'))) : null);
}
function explainFlow(f) {
  const line = (l, v, sub) => h('li', { class: 'item' }, h('span', { style: 'flex:1' }, l, sub ? h('span', { class: 'sub' }, sub) : null), h('span', { class: 'amt' }, v));
  sheet([
    h('h2', null, 'Comment c’est calculé'),
    h('p', { class: 'muted' }, 'Chaque mois repart de ton salaire. Ce qui reste à la fin va dans ton épargne : le mois se termine à zéro.'),
    h('ul', { class: 'list' },
      line(f.fromIncome ? 'Entrées d’argent du mois' : 'Ton salaire', euro(f.base), f.fromIncome ? null : 'pas encore reçu : on compte ton salaire habituel'),
      line('Déjà dépensé', '− ' + euro(f.spent), 'paiements classés : courses, loyer, sorties…'),
      f.savedOut ? line('Mis de côté', '− ' + euro(f.savedOut), 'épargne du mois virée') : null,
      f.smooth ? line('Réserve du gaz', '− ' + euro(f.smooth), 'la part lissée du mois') : null,
      line('Il te reste', euro(f.reste)),
      f.toGo.map((x) => line(x.label, '− ' + euro(x.cents), x.kind === 'save' ? 'à virer vers ton livret' : 'paiement fixe pas encore passé')),
      line('Libre pour le quotidien', euro(f.free))),
    h('button', { onclick: () => { closeOverlay(); nav.tab = 'budget'; nav.stack = []; render(); } }, 'Voir le budget détaillé'),
    h('button', { class: 'link', onclick: () => closeOverlay() }, 'Fermer'),
  ]);
}

// ---------- livrets : le solde de la banque, et à quoi sert chaque euro ----------
const SLICE = ['--f-accent', '--f-lilac', '--f-sky', '--f-mint', '--f-sand', '--f-peach', '--f-rose'];
/** Camembert (anneau) d'un livret : les enveloppes, puis ce qui n'est pas rangé (gris) ; ce qui manque en rouge. */
function donut(v, size = 92) {
  const r = 15.9155, total = Math.max(v.balance, v.assigned, 1);
  const segs = v.slices.map((x, i) => ({ c: x.cents, col: `var(${SLICE[i % SLICE.length]})` }));
  if (v.gap > 0) segs.push({ c: v.gap, col: 'var(--line)' });
  let off = 0;
  const arcs = segs.map((s) => { const p = (s.c / total) * 100; const el = `<circle r="${r}" cx="21" cy="21" fill="none" stroke="${s.col}" stroke-width="6" stroke-dasharray="${p} ${100 - p}" stroke-dashoffset="${25 - off}"/>`; off += p; return el; }).join('');
  const box = h('span', { class: 'donut', style: `width:${size}px;height:${size}px`, 'aria-hidden': 'true' });
  box.innerHTML = `<svg viewBox="0 0 42 42" width="${size}" height="${size}"><circle r="${r}" cx="21" cy="21" fill="none" stroke="var(--soft)" stroke-width="6"/>${arcs}${v.gap < -99 ? `<circle r="${r + 4.2}" cx="21" cy="21" fill="none" stroke="var(--bad)" stroke-width="1.4" stroke-dasharray="3 2"/>` : ''}</svg>`;
  return box;
}
const sliceCol = (i) => `var(${SLICE[i % SLICE.length]})`;
function accStatus(v) {
  const cc = v.acc.kind === 'courant';
  if (v.status === 'ok') return h('p', { class: 'acst ok' }, cc ? '✓ Ça colle avec ce que l’app attend.' : '✓ Ça colle : chaque euro de ce livret a un but.');
  if (v.status === 'libre') return h('p', { class: 'acst warn' }, cc ? `${euro(v.gap)} de plus que prévu.` : `${euro(v.gap)} sans but sur ce livret.`);
  return h('p', { class: 'acst bad' }, cc ? `Il manque ${euro(-v.gap)} : un paiement oublié ?` : `Tu as attribué ${euro(-v.gap)} de plus que ce qu’il y a.`);
}
function livretsBlock() {
  const accs = ST.accounts || [];
  if (!accs.length) {
    return h('section', { class: 'card livrets' }, h('h2', null, 'Mes livrets'),
      h('p', { class: 'muted' }, 'Note le solde de tes livrets (Livret A, Livret Jeune…). L’app te montre à quoi sert chaque euro, et vérifie que ses comptes collent avec ta banque.'),
      h('button', { class: 'secondary', onclick: () => go('livretNew') }, '+ Ajouter un livret'));
  }
  const views = accs.map(accView);
  const unplaced = M.unplacedSavings(ST);
  const total = views.reduce((t, v) => t + v.balance, 0);
  const stale = accs.filter((a) => !a.notedAt || M.daysBetween(a.notedAt, today()) > 30);
  return h('section', { class: 'card livrets' },
    h('div', { class: 'between' }, h('h2', null, 'Mes livrets'), h('span', { class: 'amt' }, euro(total))),
    views.map((v) => h('button', { class: 'accrow', onclick: () => go('livret', { id: v.acc.id }) },
      donut(v, 76),
      h('span', { class: 'acc-txt' },
        h('span', { class: 'between' }, h('strong', null, v.acc.name), h('span', { class: 'amt' }, euro(v.balance))),
        h('span', { class: 'acc-leg' }, v.slices.slice(0, 4).map((x, i) => h('span', null, h('i', { style: `background:${sliceCol(i)}` }), `${shortName(x.label, 16)} ${Math.round((x.cents / Math.max(1, v.balance)) * 100)} %`)),
          v.gap > 99 ? h('span', null, h('i', { style: 'background:var(--line)' }), `sans but ${Math.round((v.gap / Math.max(1, v.balance)) * 100)} %`) : null),
        accStatus(v)),
      icon('chev', 18))),
    unplaced.length ? h('p', { class: 'small' }, `Épargne pas encore rangée dans un livret : ${unplaced.map((x) => `${x.label} ${euro(x.cents)}`).join(', ')}. Ouvre l’enveloppe dans Épargne pour la placer.`) : null,
    stale.length ? h('p', { class: 'small warn-txt' }, `Solde à mettre à jour : ${stale.map((a) => a.name).join(', ')} (noté il y a plus d’un mois).`) : null,
    h('button', { class: 'link', onclick: () => go('livretNew') }, '+ Ajouter un livret'));
}

// ---------- accueil : blocs qu'on range soi-même (appui long, puis glisser) ----------
const HOME_BLOCKS = ['reste', 'dash', 'next', 'livrets', 'todo', 'tiles', 'tree', 'pending'];
const HOME_NAMES = { reste: 'Il te reste', dash: 'Tableau de bord', next: 'Les 30 prochains jours', livrets: 'Mes livrets', todo: 'À faire maintenant', tiles: 'Raccourcis', tree: 'Où va ton salaire', pending: 'En attente' };
let homeEdit = false;
function homeOrder() {
  const saved = (ST.homeOrder || []).filter((id) => HOME_BLOCKS.includes(id));
  return [...saved, ...HOME_BLOCKS.filter((id) => !saved.includes(id))];
}
async function saveHomeOrder(list) { ST.homeOrder = list; await saveState(); }
function homeBlocks() {
  const all = todos();
  const t = all[0];
  const tot = M.debtTotals(ST);
  const tree = treeNow();
  const tile = (ic, label, onclick, attrs = {}) => h(attrs.for ? 'label' : 'button', { class: 'tile', onclick, ...attrs }, h('span', { class: 'ti' }, icon(ic, 22)), h('span', null, label));
  const B = {
    reste: () => resteBlock(),
    dash: () => (ST.profile.onboarded ? dashboard() : null),
    next: () => (ST.profile.onboarded ? nextDays() : null),
    livrets: () => (ST.profile.onboarded ? livretsBlock() : null),
    todo: () => h('section', { class: 'todo' },
      h('div', { class: 'between' }, h('p', { class: 'kicker' }, 'À faire maintenant'), all.length > 1 ? h('span', { class: 'count' }, `1 sur ${all.length}`) : null),
      t ? [h('p', { class: 't' }, t.text),
        h('div', { class: 'row', style: 'flex-wrap:wrap' },
          h('button', { class: 'strong inline', onclick: t.act }, t.btn),
          t.alt ? h('button', { class: 'link', onclick: t.altAct }, t.alt) : null)]
        : h('p', { class: 't' }, 'Rien pour l’instant. Profite de ta journée !')),
    tiles: () => h('div', { class: 'tiles' },
      tile('apple', 'Récupérer Apple Pay', null, { for: 'import-file', role: 'button' }),
      tile('minus', 'Dépense à la main', () => go('ajout', { sens: 'out' })),
      tile('inflow', 'Entrée d’argent', () => go('ajout', { sens: 'in' })),
      tile('list', 'Mes paiements', () => go('paiements'))),
    tree: () => (tree.salary > 0 && tree.parts.length ? h('section', { class: 'card tree-mini', onclick: () => go('arbre'), role: 'button', 'aria-label': 'Ouvrir l’arbre de ton argent' },
      h('div', { class: 'between' }, h('h2', null, 'Où va ton salaire'), h('span', { class: 'go' }, 'Voir l’arbre ', icon('chev', 16))),
      sankey(tree, { compact: true })) : null),
    pending: () => (tot.open.length ? h('button', { class: 'card pending', onclick: () => go('attente') },
      h('div', { class: 'between' }, h('span', { class: 'kicker' }, 'En attente'), icon('chev', 18)),
      h('span', null, [tot.owed ? 'On me doit ' + euro(tot.owed) : '', tot.owe ? 'je dois ' + euro(tot.owe) : ''].filter(Boolean).join(' · '))) : null),
  };
  const order = homeOrder();
  return order.map((id) => {
    let el = B[id]();
    if (!el) return null;
    // en mode « ranger », chaque carte devient une ligne compacte : plus facile à glisser sur un téléphone
    if (homeEdit) el = h('section', { class: 'card hcompact' }, h('strong', null, HOME_NAMES[id]));
    el.classList.add('hblock');
    el.dataset.block = id;
    if (homeEdit) {
      const mv = async (d) => { const o = homeOrder(); const i = o.indexOf(id); const j = i + d; if (j < 0 || j >= o.length) return; [o[i], o[j]] = [o[j], o[i]]; await saveHomeOrder(o); render(true); };
      el.append(h('span', { class: 'hb-tools' }, h('span', { class: 'hb-grip', 'aria-hidden': 'true' }, '≡'),
        h('button', { class: 'hb-mv', 'aria-label': `Monter « ${HOME_NAMES[id]} »`, onclick: () => mv(-1) }, '↑'),
        h('button', { class: 'hb-mv', 'aria-label': `Descendre « ${HOME_NAMES[id]} »`, onclick: () => mv(1) }, '↓')));
    }
    return el;
  });
}
/** Appui long sur un bloc : on passe en mode « ranger », puis chaque bloc se glisse au doigt. */
function homeGestures(root) {
  let timer = null, start = null;
  const cancel = () => { clearTimeout(timer); timer = null; };
  root.addEventListener('pointerdown', (e) => {
    if (homeEdit || current().name !== 'home') return;
    const blk = e.target.closest('.hblock');
    if (!blk) return;
    start = { x: e.clientX, y: e.clientY };
    timer = setTimeout(() => { timer = null; homeEdit = true; if (navigator.vibrate) navigator.vibrate(12); render(true); }, 550);
  });
  root.addEventListener('pointermove', (e) => { if (timer && start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel(); });
  for (const ev of ['pointerup', 'pointercancel', 'scroll']) root.addEventListener(ev, cancel, true);
  window.addEventListener('scroll', cancel, { passive: true });
  root.addEventListener('contextmenu', (e) => { if (current().name === 'home') e.preventDefault(); });
  // en mode « ranger » : les blocs ne s'ouvrent plus, ils se déplacent
  root.addEventListener('click', (e) => {
    if (!homeEdit || current().name !== 'home') return;
    if (e.target.closest('.hb-mv,.hb-done')) return;
    if (e.target.closest('.hblock')) { e.preventDefault(); e.stopPropagation(); }
  }, true);
  let drag = null;
  root.addEventListener('pointerdown', (e) => {
    if (!homeEdit || current().name !== 'home' || e.target.closest('.hb-mv,.hb-done')) return;
    const el = e.target.closest('.hblock');
    if (!el) return;
    e.preventDefault();
    drag = { el, y0: e.clientY, id: e.pointerId };
    el.setPointerCapture(e.pointerId);
    el.classList.add('dragging');
  });
  root.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { el } = drag;
    const dy = e.clientY - drag.y0;
    el.style.transform = `translateY(${dy}px)`;
    const top = () => el.getBoundingClientRect().top - (e.clientY - drag.y0);
    const sibs = [...root.querySelectorAll('.hblock')].filter((x) => x !== el);
    const before = top();
    for (const s of sibs) {
      const r = s.getBoundingClientRect();
      const mid = r.top + r.height / 2;
      const isAfter = el.compareDocumentPosition(s) & Node.DOCUMENT_POSITION_FOLLOWING;
      if (isAfter && e.clientY > mid && dy > 0) { s.after(el); break; }
      if (!isAfter && e.clientY < mid && dy < 0) { s.before(el); break; }
    }
    const after = top();
    if (after !== before) { drag.y0 += after - before; el.style.transform = `translateY(${e.clientY - drag.y0}px)`; }
    if (e.clientY < 70) window.scrollBy(0, -12); else if (e.clientY > innerHeight - 110) window.scrollBy(0, 12);
  });
  const drop = async (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const { el } = drag;
    drag = null;
    el.classList.remove('dragging');
    el.style.transform = '';
    const shown = [...root.querySelectorAll('.hblock')].map((x) => x.dataset.block);
    const hidden = homeOrder().filter((id) => !shown.includes(id));
    await saveHomeOrder([...shown, ...hidden]);
  };
  root.addEventListener('pointerup', drop);
  root.addEventListener('pointercancel', drop);
}
homeGestures($('app'));
S.home = () => {
  if (homeEdit) {
    return [
      h('header', { class: 'top hb-bar' },
        h('div', null, h('p', { class: 'date' }, 'Ranger l’accueil'), h('h1', null, 'Aujourd’hui')),
        h('button', { class: 'strong inline hb-done', onclick: () => { homeEdit = false; render(true); } }, 'Terminé')),
      h('p', { class: 'lead hb-help' }, 'Fais glisser une carte avec le doigt (ou utilise ↑ ↓) pour la mettre où tu veux.'),
      homeBlocks(),
      h('button', { class: 'link hb-done', onclick: async () => { await saveHomeOrder(null); homeEdit = false; render(true); } }, 'Remettre l’ordre de départ'),
    ];
  }
  return [
    h('header', { class: 'top' },
      h('div', null, h('p', { class: 'date' }, longDate(today())), h('h1', null, 'Aujourd’hui')),
      h('button', { class: 'icon', 'aria-label': 'Réglages', onclick: () => go('reglages') }, icon('gear', 22))),
    homeBlocks(),
    h('p', { class: 'small center hb-hint' }, 'Astuce : reste appuyée sur une carte pour changer l’ordre.'),
  ];
};

// =====================================================================
// Récupérer les paiements Apple Pay (fichier du raccourci)
// =====================================================================
$('import-file').onchange = async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = '';
  if (!f || !ST) return;
  try { await importText(await f.text()); } catch (e) { toast('Lecture impossible : ' + (e.message || e)); }
};
async function importText(text) {
  const { entries, rejected } = parseFile(text);
  const known = OPS.filter((o) => o.origin === 'raccourci' || o.origin === 'eclair');
  const fresh = newEntries(entries, known);
  const now = new Date().toISOString();
  const toSave = [];
  for (const e of fresh) {
    // montant négatif = achat remboursé : il réduira la catégorie où on le range
    const op = { id: uid(), date: e.date, cents: e.cents, sens: 'out', origin: e.origin, createdAt: now };
    if (e.origin === 'eclair') {
      const near = M.findNear(OPS.concat(toSave), e.date, op.cents, 'out', 3);
      if (near) {
        const same = await ask('Déjà enregistré ?', `Ajout éclair de ${euro(Math.abs(op.cents), true)} le ${frDate(e.date)} : un paiement du même montant existe déjà le ${frDate(near.date)}. C’est le même ?`,
          [{ label: 'Oui, c’est le même', value: true }, { label: 'Non, c’en est un autre', value: false, kind: 'secondary' }]);
        if (same !== false) op.ignored = true; // gardé caché pour ne pas reposer la question
      }
    }
    toSave.push(op);
  }
  await saveOps(toSave);
  const added = toSave.filter((o) => !o.ignored).length;
  ST.lastImport = { at: now, lines: entries.length + rejected.length, added, known: entries.length - fresh.length, rejected: rejected.length };
  await saveState();
  await bumpStats({ imports: ((await stats()).imports || 0) + 1 });
  if (rejected.length) toast(`${plural(rejected.length, 'ligne non comprise', 'lignes non comprises')} : ${rejected.slice(0, 2).join(' | ')}`);
  else toast(added ? `${plural(added, 'nouveau paiement', 'nouveaux paiements')}. Les autres étaient déjà là.` : 'Aucun nouveau paiement. Tout était déjà là.');
  if (added) { nav.stack = [{ name: 'classer', params: {} }]; render(); } else render(true);
}

// =====================================================================
// Classer une dépense
// =====================================================================
S.classer = ({ id }) => {
  const pend = M.unclassified(OPS);
  const op = id ? OPS.find((o) => o.id === id) : pend[0];
  if (!op) {
    return [backBar(prevLabel()), ...title('Tout est classé'), h('section', { class: 'card center' }, h('p', { class: 'big' }, '✓'), h('p', null, 'Plus aucun paiement à classer.')), h('button', { onclick: home }, 'Revenir à l’accueil')];
  }
  const idx = pend.findIndex((o) => o.id === op.id);
  const quick = M.quickCats(ST, OPS);
  const ORIG = { raccourci: 'Apple Pay en magasin', eclair: 'Ajout éclair', manuel: 'Ajouté à la main', recurrent: 'Paiement récurrent' };
  const sugg = op.kind !== 'annuel' ? M.matchAnnual(ST, op) : null;
  return [
    backBar(prevLabel()),
    ...title(idx >= 0 ? `Paiement ${idx + 1} sur ${pend.length}` : 'Changer de catégorie', 'Choisis sa catégorie. Un toucher suffit.'),
    h('section', { class: 'card center' },
      h('p', { class: 'huge' }, euro(Math.abs(op.cents), true)),
      h('p', { class: 'muted' }, longDate(op.date) + (op.cents < 0 ? ' · remboursement reçu' : '')),
      h('p', { class: 'small' }, ORIG[op.origin] || '')),
    sugg ? h('section', { class: 'todo' },
      h('p', { class: 'kicker' }, 'Dépense annuelle attendue'),
      h('p', { class: 't' }, `C’est « ${sugg.name} » (${euro(sugg.cents)}, prévue en ${M.monthName(sugg.due)}) ?`),
      h('button', { class: 'strong inline', onclick: () => payAnnualOp(op, sugg) }, 'Oui, payée par sa cagnotte')) : null,
    h('div', { class: 'grid2' },
      quick.map((cid) => { const c = M.catById(ST, cid); return h('button', { class: 'catbtn c-' + (c.color || 'grey'), onclick: () => classify(op, cid) }, c.name); }),
      h('button', { class: 'catbtn c-grey', onclick: () => go('autre', { id: op.id }) }, 'Autre')),
    h('div', { class: 'links' },
      M.activeAnnuals(ST).some((a) => a.repeat !== 'variable') ? h('button', { class: 'link', onclick: () => go('annuelPick', { id: op.id }) }, 'C’est une de mes dépenses annuelles') : null,
      op.cents > 0 && spendableEnvs().length ? h('button', { class: 'link', onclick: () => go('potPick', { id: op.id }) }, 'Je l’ai payé avec mon épargne (imprévu, voyage…)') : null,
      h('button', { class: 'link', onclick: () => go('avance', { id: op.id }) }, 'C’est une avance à me faire rembourser'),
      h('button', { class: 'link', onclick: () => markTransfer(op) }, 'C’est un virement entre mes comptes'),
      h('button', { class: 'link', onclick: () => removeOp(op) }, 'Ce n’est pas un paiement : le supprimer')),
    h('p', { class: 'small' }, 'L’app ne garde que le montant et la date. Le nom du commerçant n’est jamais lu.'),
  ];
};
async function classify(op, catId, note) {
  const wasNew = !op.cat && op.kind !== 'annuel';
  releaseAnnual(op);
  op.cat = catId;
  op.kind = 'depense';
  if (note !== undefined) op.note = note;
  await saveOps([op]);
  const cat = M.catById(ST, catId);
  const pot = ST.envelopes.find((e) => e.id === 'imprevus');
  if (op.cents > 0 && cat.fam === 'loisirs' && pot && (pot.saved || 0) >= op.cents && M.isUnusual(OPS, op)) {
    const r = await ask('C’était prévu ?', `${euro(op.cents, true)}, c’est plus de 2 fois ta dépense habituelle en ${cat.name}.`,
      [{ label: 'Oui, c’était prévu', value: 'ok' }, { label: `Non : le payer avec mon épargne « ${pot.name} »`, value: 'pot', kind: 'secondary' }]);
    if (r === 'pot') { M.payFromEnvelope(pot, op, ST); await saveOps([op]); await saveState(); toast(`Payé avec ${pot.name}. Ton budget n’est pas touché.`); afterClassify(wasNew); return; }
  }
  const s = summary(op.date.slice(0, 7)).cats.find((c) => c.id === op.cat);
  if (s && s.quota) toast(s.light === 'ok' ? `${s.name} : il reste ${euro(s.left)}` : s.light === 'warn' ? `${s.name} : attention, ${s.pct}\u00a0% du budget` : `${s.name} : dépassé de ${euro(-s.left)}`);
  else toast(`Rangé dans ${M.catById(ST, op.cat).name}.`);
  afterClassify(wasNew);
}
function afterClassify(wasNew) {
  // on revient à la liste si on vient de « Préciser » ou d'une fiche
  while (nav.stack.length && ['autre', 'avance', 'annuelPick', 'potPick'].includes(current().name)) nav.stack.pop();
  if (wasNew && M.unclassified(OPS).length) {
    if (current().name === 'classer') { nav.stack[nav.stack.length - 1].params = {}; render(); } else go('classer');
  } else if (current().name === 'classer') back(); else render();
}
async function markTransfer(op) {
  releaseAnnual(op);
  op.kind = 'virement'; delete op.cat;
  const pair = M.findTransferPair(OPS, op);
  const list = [op];
  if (pair && pair.kind !== 'virement') { pair.kind = 'virement'; delete pair.cat; list.push(pair); }
  await saveOps(list);
  toast('Virement entre tes comptes : ni dépense, ni revenu.');
  afterClassify(true);
}
async function removeOp(op) {
  const r = await ask('Supprimer ce paiement ?', `${euro(Math.abs(op.cents), true)} du ${frDate(op.date)}. Il ne comptera plus nulle part.`,
    [{ label: 'Supprimer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]);
  if (!r) return;
  if (op.kind === 'annuel') { releaseAnnual(op); await saveState(); }
  if (op.recId) { ST.recDone[`${op.recId}|${op.date.slice(0, 7)}`] = 'deleted'; await saveState(); } // supprimé exprès : on ne le remet pas
  if (op.origin === 'raccourci' || op.origin === 'eclair') { op.ignored = true; await saveOps([op]); } // gardé caché : le fichier ne le recrée pas
  else await deleteOp(op);
  if (op.recId) toast('Supprimé. Le paiement récurrent continue les autres mois.'); else toast('Supprimé.');
  while (nav.stack.length && ['op', 'autre', 'avance'].includes(current().name)) nav.stack.pop();
  render();
}

S.autre = ({ id }) => {
  const op = OPS.find((o) => o.id === id);
  if (!op) return S.classer({});
  const quick = M.quickCats(ST, OPS);
  const others = ST.cats.filter((c) => !quick.includes(c.id) && c.id !== 'autre');
  const ta = h('textarea', { id: 'note', placeholder: 'Précise la dépense, par exemple « cadeau anniversaire Sami »', maxlength: '80' });
  const nc = h('input', { type: 'checkbox', id: 'newcat' });
  return [
    backBar('Catégories'),
    ...title('C’était quoi ?', 'Écris quelques mots pour t’en souvenir.'),
    h('section', { class: 'card center' }, h('p', { class: 'big' }, euro(Math.abs(op.cents), true)), h('p', { class: 'muted' }, longDate(op.date))),
    h('label', null, 'Précise la dépense', ta),
    h('label', { class: 'check' }, nc, 'En faire une nouvelle catégorie'),
    h('button', { onclick: async () => {
      const note = ta.value.trim().slice(0, 80);
      if (nc.checked) {
        if (!note) return toast('Écris d’abord le nom de la catégorie.');
        const c = { id: 'c-' + uid().slice(0, 8), name: cap(note.slice(0, 30)), fam: 'loisirs', quota: 0, color: C.COLORS[ST.cats.length % C.COLORS.length] };
        ST.cats.push(c);
        await saveState();
        toast(`Catégorie « ${c.name} » créée. Donne-lui un budget dans l’onglet Budget.`);
        return classify(op, c.id);
      }
      classify(op, 'autre', note || undefined);
    } }, 'Enregistrer'),
    others.length ? h('section', { class: 'card' }, h('h3', null, 'Ou range-la dans une autre catégorie'),
      h('div', { class: 'chips' }, others.map((c) => h('button', { class: 'chip', onclick: () => classify(op, c.id, ta.value.trim() || undefined) }, c.name)))) : null,
  ];
};

S.avance = ({ id }) => {
  const op = OPS.find((o) => o.id === id);
  if (!op) return S.classer({});
  const names = [...new Set(ST.debts.map((d) => d.who))].slice(0, 6);
  const who = h('input', { id: 'who', placeholder: 'Prénom, surnom, ou « mon employeur »', maxlength: '40', autocomplete: 'off' });
  const days = h('select', { id: 'days' }, [['7', 'Dans une semaine'], ['14', 'Dans 2 semaines'], ['30', 'Dans un mois'], ['0', 'Ne pas me le rappeler']].map(([v, l]) => h('option', { value: v }, l)));
  days.value = '14';
  return [
    backBar('Catégories'),
    ...title('Une avance', 'Tu as payé pour quelqu’un, ou pour ton employeur. Ça ne comptera pas dans ton budget.'),
    h('section', { class: 'card center' }, h('p', { class: 'big' }, euro(Math.abs(op.cents), true)), h('p', { class: 'muted' }, longDate(op.date))),
    h('label', null, 'Qui doit te rembourser ?', who),
    names.length ? h('div', { class: 'chips' }, names.map((n) => h('button', { class: 'chip', onclick: () => { who.value = n; } }, n))) : null,
    h('label', null, 'Te le rappeler', days),
    h('button', { onclick: async () => {
      const name = who.value.trim();
      if (!name) return toast('Indique qui doit te rembourser.');
      releaseAnnual(op);
      op.kind = 'avance'; delete op.cat;
      ST.debts.push({ id: uid(), dir: 'owed', who: name, cents: Math.abs(op.cents), paid: 0, createdAt: new Date().toISOString(), remindDays: Number(days.value) || null, opId: op.id, done: false, why: 'avance' });
      await saveOps([op]); await saveState();
      toast(`Noté : ${name} te doit ${euro(Math.abs(op.cents), true)}.`);
      afterClassify(true);
    } }, 'Enregistrer'),
  ];
};

// =====================================================================
// Ajouter à la main (dépense ou entrée d'argent)
// =====================================================================
S.ajout = ({ sens = 'out' }) => {
  const isIn = sens === 'in';
  const owed = ST.debts.filter((d) => !d.done && d.dir === 'owed');
  const kinds = [['salaire', 'Salaire'], ['virement', 'Virement reçu'], ...(owed.length ? [['rembourse', 'Quelqu’un me rembourse']] : []), ['emprunt', 'On me prête de l’argent'], ['autre', 'Autre entrée']];
  let kind = 'salaire';
  const chips = h('div', { class: 'chips' });
  const drawChips = () => chips.replaceChildren(...kinds.map(([k, l]) => h('button', { class: 'chip' + (k === kind ? ' on' : ''), 'aria-pressed': String(k === kind), onclick: () => { kind = k; drawChips(); debtBox.hidden = k !== 'rembourse'; } }, l)));
  drawChips();
  const debtSel = h('select', { id: 'debt' }, owed.map((d) => h('option', { value: d.id }, `${d.who} · ${euro(M.debtLeft(d))}`)));
  const debtBox = h('label', { hidden: true }, 'Qui te rembourse ?', debtSel);
  const amt = h('input', { class: 'amount', id: 'amt', inputmode: 'decimal', placeholder: '0 €', 'aria-label': 'Montant en euros', autocomplete: 'off' });
  const date = h('input', { type: 'date', id: 'date', value: today(), max: today() });
  // la sous-catégorie se choisit ici : le paiement compte tout de suite dans le budget et « Il te reste »
  const catSel = catSelect('acat', M.quickCats(ST, OPS)[0] || 'courses');
  catSel.prepend(h('option', { value: '' }, 'Je la choisirai plus tard'));
  return [
    backBar(prevLabel()),
    ...title(isIn ? 'Une entrée d’argent' : 'Un paiement à la main', isIn ? 'Salaire, virement reçu, remboursement : tout ce qui arrive sur un de tes comptes.' : 'Achat en ligne, virement, espèces, oubli : l’app vérifie que ce n’est pas un doublon.'),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Sens' },
      h('button', { class: !isIn ? 'on' : '', 'aria-pressed': String(!isIn), onclick: () => replace('ajout', { sens: 'out' }) }, 'Dépense'),
      h('button', { class: isIn ? 'on' : '', 'aria-pressed': String(isIn), onclick: () => replace('ajout', { sens: 'in' }) }, 'Entrée d’argent')),
    amt,
    h('label', null, 'Date', date),
    isIn ? h('div', null, h('p', { class: 'muted', style: 'margin-bottom:8px' }, 'C’est quoi ?'), chips) : null,
    isIn ? debtBox : null,
    !isIn ? h('label', null, 'Catégorie', catSel) : null,
    !isIn ? h('button', { class: 'link', onclick: () => addExpense(amt, date, null, true) }, 'Autre chose : dépense annuelle, payée avec mon épargne, avance…') : null,
    h('button', { onclick: () => (isIn ? addIncome(amt, date, kind, debtSel) : addExpense(amt, date, catSel.value)) }, 'Ajouter'),
  ];
};
async function addExpense(amtEl, dateEl, catId = null, more = false) {
  const cents = parseAmount(amtEl.value || '');
  const date = dateEl.value;
  if (!cents || cents <= 0 || !date) return toast('Indique un montant et une date.');
  const near = M.findNear(OPS, date, cents, 'out', 3);
  if (near) {
    const same = await ask('Déjà enregistré ?', `Un paiement de ${euro(cents, true)} est déjà enregistré le ${frDate(near.date)}. C’est le même ?`,
      [{ label: 'Oui, c’est le même', value: true }, { label: 'Non, c’en est un autre', value: false, kind: 'secondary' }]);
    if (same !== false) { toast('Rien ajouté : c’était le même.'); return back(); }
  }
  const op = { id: uid(), date, cents, sens: 'out', origin: 'manuel', createdAt: new Date().toISOString() };
  if (catId && !more) { op.cat = catId; op.kind = 'depense'; }
  await saveOps([op]);
  if (!op.cat) return replace('classer', { id: op.id });
  const f = flowNow();
  const c = M.catById(ST, catId);
  toast(`Ajouté : ${euro(cents, true)} en ${c ? c.name : 'dépense'}. Il te reste ${euro(f.reste)} pour finir le mois.`);
  nav.stack = nav.stack.filter((x) => x.name !== 'ajout'); render();
}
async function addIncome(amtEl, dateEl, kind, debtSel) {
  const cents = parseAmount(amtEl.value || '');
  const date = dateEl.value;
  if (!cents || cents <= 0 || !date) return toast('Indique un montant et une date.');
  const near = M.findNear(OPS, date, cents, 'in', 3);
  if (near) {
    const same = await ask('Déjà enregistré ?', `Une entrée de ${euro(cents, true)} est déjà enregistrée le ${frDate(near.date)}. C’est la même ?`,
      [{ label: 'Oui, c’est la même', value: true }, { label: 'Non, c’en est une autre', value: false, kind: 'secondary' }]);
    if (same !== false) { toast('Rien ajouté : c’était la même.'); return back(); }
  }
  const op = { id: uid(), date, cents, sens: 'in', origin: 'manuel', createdAt: new Date().toISOString(), kind: 'revenu', income: kind };
  const list = [op];
  if (kind === 'rembourse') {
    op.kind = 'rembourse';
    const d = ST.debts.find((x) => x.id === debtSel.value);
    if (d) { op.debtId = d.id; payDebt(d.id, cents); toast(d.done ? `${d.who} t’a tout remboursé.` : `Il reste ${euro(M.debtLeft(d))} à récupérer de ${d.who}.`); }
  } else if (kind === 'emprunt') {
    op.kind = 'emprunt';
    await saveOps(list); await saveState();
    return replace('detteNew', { dir: 'owe', cents, opId: op.id });
  } else {
    const pair = M.findTransferPair(OPS, op);
    if (pair) {
      const r = await ask('Virement entre tes comptes ?', `Une sortie de ${euro(cents, true)} le ${frDate(pair.date)} correspond. Si c’est toi qui as viré d’un compte à l’autre, ce n’est ni une dépense ni un revenu.`,
        [{ label: 'Oui, entre mes comptes', value: true }, { label: 'Non', value: false, kind: 'secondary' }]);
      if (r) { op.kind = 'virement'; pair.kind = 'virement'; delete pair.cat; list.push(pair); }
    }
    if (op.kind === 'revenu') toast(`Entrée de ${euro(cents, true)} ajoutée.`); else toast('Virement entre tes comptes noté.');
    if (kind === 'salaire' && op.kind === 'revenu' && ST.profile.salary && Math.abs(cents - ST.profile.salary) > ST.profile.salary * 0.1) {
      await saveOps(list); await saveState();
      const r = await ask('Ton salaire a changé ?', `Tu avais indiqué ${euro(ST.profile.salary)} par mois. On refait ta répartition avec ${euro(cents)} ?`,
        [{ label: 'Oui, mettre à jour', value: true }, { label: 'Non, c’est exceptionnel', value: false, kind: 'secondary' }]);
      if (r) { ST.profile.salary = cents; await saveState(); return replace('repartition'); }
      return back();
    }
  }
  await saveOps(list); await saveState();
  back();
}

// =====================================================================
// Mes paiements, point de la semaine, historique, récurrents
// =====================================================================
S.paiements = () => {
  const li = ST.lastImport;
  const week = M.lastWeekOps(OPS, today());
  const pend = M.unclassified(OPS).length;
  return [
    backBar(prevLabel()),
    ...title('Mes paiements', 'Ton raccourci Apple Pay note le montant et la date de chaque paiement en magasin. L’ajout éclair note tes achats en ligne.'),
    h('label', { class: 'btn', for: 'import-file', role: 'button' }, 'Récupérer mes paiements Apple Pay'),
    li ? h('section', { class: 'card' },
      h('p', { class: 'small' }, `Fichier du raccourci · lu le ${new Date(li.at).toLocaleDateString('fr-FR')}`),
      h('h2', null, li.added ? plural(li.added, 'nouveau paiement', 'nouveaux paiements') : 'Aucun nouveau paiement'),
      h('p', { class: 'muted' }, 'Seuls la date et le montant arrivent dans l’app. Les paiements déjà récupérés sont ignorés.'),
      pend ? h('button', { class: 'strong inline', onclick: () => go('classer') }, `Classer (${pend})`) : null) : null,
    (() => {
      const ym = thisMonth();
      const list = OPS.filter((o) => o.date.startsWith(ym) && !o.ignored && o.sens === 'out').sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
      return h('section', { class: 'card' },
        h('div', { class: 'between' }, h('h2', null, `Ce mois-ci : ${plural(list.length, 'paiement', 'paiements')}`), h('span', { class: 'amt' }, euro(list.reduce((t, o) => t + o.cents, 0)))),
        list.length ? h('ul', { class: 'list' }, list.slice(0, 15).map((o) => item(frDate(o.date), catLabel(o) || 'à classer', euro(o.cents, true), () => go('op', { id: o.id })))) : h('p', { class: 'small' }, 'Aucun paiement ce mois-ci.'),
        list.length > 15 ? h('button', { class: 'link', onclick: () => go('historique', { ym }) }, `Voir les ${list.length}`) : null,
        h('button', { onclick: () => go('ajout', { sens: 'out' }) }, '+ Ajouter un paiement à la main'));
    })(),
    h('section', { class: 'card' },
      h('h2', null, `Point de la semaine : ${plural(week.length, 'paiement enregistré', 'paiements enregistrés')}. Il en manque ?`),
      h('p', { class: 'muted' }, 'Compare avec l’app de ta banque (tes deux comptes), puis ajoute un virement, un prélèvement ou des espèces.'),
      week.length ? h('ul', { class: 'list' }, week.slice(0, 20).map((o) => item(frDate(o.date), catLabel(o), euro(o.cents, true), () => go('op', { id: o.id })))) : null,
      h('button', { class: 'secondary', onclick: () => go('ajout', { sens: 'out' }) }, 'Ajouter à la main'),
      h('button', { onclick: async () => { ST.week.lastCheck = today(); await saveState(); toast('Merci ! Rendez-vous dans une semaine.'); back(); } }, 'Tout y est')),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('recurrents') }, 'Mes paiements récurrents (loyer, abonnements)'),
      h('button', { class: 'link', onclick: () => go('historique', { ym: thisMonth() }) }, 'Tous mes paiements'),
      h('a', { class: 'link', href: 'guide.html' }, 'Installer le raccourci Apple Pay et l’ajout éclair')),
  ];
};
function catLabel(o) {
  if (o.kind === 'virement') return 'Virement entre mes comptes';
  if (o.kind === 'avance') { const d = ST.debts.find((x) => x.opId === o.id); return 'Avance' + (d ? ' · ' + d.who : ''); }
  if (o.kind === 'rembourse') return 'Remboursement reçu';
  if (o.kind === 'annuel') return 'Dépense annuelle · ' + ((annualById(o.annualId) || {}).name || '');
  if (o.kind === 'emprunt') return 'Argent emprunté';
  if (o.kind === 'facture') return `${o.label || 'Facture'} · payée par la réserve lissée`;
  if (o.kind === 'epargne') return 'Payé avec l’épargne · ' + ((M.env(ST, o.envId) || {}).name || '');
  if (o.sens === 'in') return { salaire: 'Salaire', virement: 'Virement reçu', autre: 'Entrée d’argent' }[o.income] || 'Entrée d’argent';
  if (o.ignored) return 'Doublon écarté';
  if (!o.cat) return 'À classer';
  const c = M.catById(ST, o.cat);
  return (c ? c.name : 'Autre') + (o.note ? ' · ' + o.note : '');
}
S.historique = ({ ym = thisMonth() }) => {
  const list = M.live(OPS).filter((o) => o.date.startsWith(ym)).sort((a, b) => b.date.localeCompare(a.date) || (b.createdAt || '').localeCompare(a.createdAt || ''));
  const nav2 = (n) => { nav.stack[nav.stack.length - 1].params = { ym: M.addMonths(ym, n) }; render(); };
  return [
    backBar(prevLabel()),
    h('div', { class: 'between' },
      h('button', { class: 'icon', 'aria-label': 'Mois précédent', onclick: () => nav2(-1) }, '‹'),
      h('h1', { style: 'text-align:center' }, cap(M.monthName(ym, true))),
      h('button', { class: 'icon', 'aria-label': 'Mois suivant', onclick: () => nav2(1), disabled: ym >= thisMonth() }, '›')),
    list.length ? h('section', { class: 'card' }, h('ul', { class: 'list' }, list.map((o) => item(catLabel(o), longDate(o.date), (o.sens === 'in' ? '+ ' : '') + euro(Math.abs(o.cents), true), () => go('op', { id: o.id })))))
      : h('p', { class: 'muted' }, 'Aucun paiement ce mois-ci.'),
  ];
};
S.op = ({ id }) => {
  const o = OPS.find((x) => x.id === id);
  if (!o) return [backBar(prevLabel()), h('p', null, 'Ce paiement n’existe plus.')];
  const ORIG = { raccourci: 'Apple Pay en magasin (raccourci)', eclair: 'Ajout éclair', manuel: 'Ajouté à la main', recurrent: 'Paiement récurrent' };
  return [
    backBar(prevLabel()),
    ...title(o.sens === 'in' ? 'Entrée d’argent' : 'Paiement'),
    h('section', { class: 'card center' },
      h('p', { class: 'huge' + (o.sens === 'in' ? ' in' : '') }, (o.sens === 'in' ? '+ ' : '') + euro(Math.abs(o.cents), true)),
      h('p', { class: 'muted' }, longDate(o.date)),
      h('p', null, catLabel(o)),
      h('p', { class: 'small' }, ORIG[o.origin] || '')),
    o.sens === 'out' && o.kind !== 'annuel' ? h('button', { onclick: () => go('classer', { id: o.id }) }, o.cat || o.kind ? 'Changer de catégorie' : 'Classer') : null,
    o.kind && o.kind !== 'depense' && o.sens === 'out' ? h('button', { class: 'secondary', onclick: async () => {
      if (o.kind === 'avance') ST.debts = ST.debts.filter((d) => d.opId !== o.id);
      releaseAnnual(o);
      o.kind = 'depense'; await saveOps([o]); await saveState(); replace('classer', { id: o.id });
    } }, o.kind === 'annuel' ? 'Ce n’est pas une dépense annuelle' : 'Ce n’est pas un virement ni une avance') : null,
    o.origin === 'manuel' ? h('button', { class: 'secondary', onclick: async () => {
      const c = await askAmount('Nouveau montant', null, (Math.abs(o.cents) / 100).toLocaleString('fr-FR'));
      if (c) { o.cents = o.cents < 0 ? -c : c; await saveOps([o]); render(); }
    } }, 'Corriger le montant') : null,
    h('button', { class: 'danger', onclick: () => removeOp(o) }, 'Supprimer'),
  ];
};

/** Liste des sous-catégories rangées par famille. */
function catSelect(id, value) {
  const sel = h('select', { id }, Object.entries(C.FAMILIES).map(([fam, f]) => h('optgroup', { label: f.name }, ST.cats.filter((c) => c.fam === fam).map((c) => h('option', { value: c.id }, c.name)))));
  sel.value = value;
  return sel;
}
S.recurrents = () => {
  const vars = M.activeAnnuals(ST).filter((a) => a.repeat === 'variable');
  const byCat = ST.cats.filter((c) => ST.recurrents.some((r) => r.cat === c.id));
  const orphan = ST.recurrents.filter((r) => !M.catById(ST, r.cat));
  const recItem = (r) => item(r.label + (r.active ? '' : ' (arrêté)'), `Le ${r.day} du mois`, euro(r.cents), () => go('recEdit', { id: r.id }));
  return [
    backBar(prevLabel()),
    ...title('Paiements récurrents', 'Loyer, forfait, box, abonnements : définis-les une fois, l’app les ajoute seule chaque mois, déjà rangés dans leur sous-catégorie.'),
    byCat.length || orphan.length ? h('section', { class: 'card' },
      byCat.map((c) => [h('p', { class: 'kicker grp' }, `${c.name} · ${C.FAMILIES[c.fam] ? C.FAMILIES[c.fam].name : ''}`), h('ul', { class: 'list' }, ST.recurrents.filter((r) => r.cat === c.id).map(recItem))]),
      orphan.length ? [h('p', { class: 'kicker grp' }, 'Sans sous-catégorie'), h('ul', { class: 'list' }, orphan.map(recItem))] : null)
      : h('p', { class: 'muted' }, 'Aucun pour l’instant.'),
    h('button', { onclick: () => go('recEdit', {}) }, '+ Ajouter un paiement récurrent'),
    h('section', { class: 'card' },
      h('h3', null, 'Factures variables'),
      h('p', { class: 'small' }, 'Gaz, électricité, eau : un montant différent à chaque facture. L’app compte chaque mois la moyenne de tes 12 derniers mois, et ajoute seule la vraie facture le jour du prélèvement, payée par cette réserve.'),
      vars.length ? h('ul', { class: 'list' }, vars.map((a) => {
        const nb = M.predictBills(a, 1)[0];
        return item(a.name, nb ? `Lissé : ${euro(M.smoothAvg(a, thisMonth()))}/mois · prochaine facture ${nb.known ? '' : '≈ '}${euro(nb.cents)} ${nb.known ? 'le' : 'vers le'} ${frDate(nb.date)}` : 'Ajoute ses factures', euro(M.smoothAvg(a, thisMonth())) + '/mois', () => go('annuelEdit', { id: a.id }));
      })) : null,
      h('button', { class: 'link', onclick: () => go('annuelEdit', { name: 'Gaz et électricité', variable: true }) }, '+ Ajouter une facture variable')),
    h('p', { class: 'small' }, 'Les entrées d’argent (salaire, virements reçus) se saisissent toujours à la main.'),
  ];
};
S.recEdit = ({ id, cat: catPreset }) => {
  const r = ST.recurrents.find((x) => x.id === id) || { label: '', cents: 0, day: 5, cat: catPreset || 'loyer', active: true };
  const oldCat = id ? r.cat : null;
  const lab = h('input', { id: 'rl', value: r.label, placeholder: 'Loyer, forfait mobile, box, Netflix…', maxlength: '40' });
  const day = h('input', { id: 'rd', type: 'number', min: '1', max: '31', inputmode: 'numeric', value: String(r.day) });
  const cat = catSelect('rc', r.cat);
  // le nom suffit souvent à trouver la sous-catégorie (forfait → Forfait mobile, box → Box internet)
  let touched = !!id || !!catPreset;
  cat.addEventListener('change', () => { touched = true; });
  lab.addEventListener('input', () => { if (touched) return; const g = M.guessCat(ST, lab.value); if (g) cat.value = g; });
  return [
    backBar(prevLabel()),
    ...title(id ? 'Modifier' : 'Nouveau paiement récurrent'),
    h('label', null, 'Nom', lab),
    h('label', null, 'Montant par mois (€)', amountInput('ra', r.cents)),
    h('label', null, 'Jour du mois', day),
    h('label', null, 'Sous-catégorie', cat),
    h('button', { class: 'link', onclick: () => go('catEdit', { fam: 'oblig' }) }, '+ Créer une nouvelle sous-catégorie'),
    h('button', { onclick: async () => {
      const cents = readAmount('ra');
      const d = Math.min(31, Math.max(1, Number(day.value) || 1));
      if (!lab.value.trim() || !cents) return toast('Indique un nom et un montant.');
      const isNew = !id;
      Object.assign(r, { label: lab.value.trim(), cents, day: d, cat: cat.value });
      // le paiement déjà ajouté ce mois-ci suit la modification
      const cur = OPS.find((o) => o.recId === r.id && !o.ignored && o.date.startsWith(thisMonth()));
      if (cur) {
        const date = `${thisMonth()}-${String(Math.min(d, M.daysInMonth(thisMonth()))).padStart(2, '0')}`;
        if (date > today()) { await deleteOp(cur); delete ST.recDone[`${r.id}|${thisMonth()}`]; } // son jour n'est pas encore arrivé
        else { Object.assign(cur, { cat: r.cat, cents, label: r.label, date }); await saveOps([cur]); }
      }
      if (isNew) { r.id = uid(); r.since = thisMonth(); ST.recurrents.push(r); }
      // un récurrent fixe le montant attendu de sa sous-catégorie ; l'ancienne le perd s'il a changé de place
      const c = M.catById(ST, r.cat);
      if (c) c.quota = Math.max(c.quota || 0, M.recMonthly(ST, c.id));
      const o = oldCat && oldCat !== r.cat ? M.catById(ST, oldCat) : null;
      if (o) o.quota = Math.max(M.recMonthly(ST, o.id), (o.quota || 0) - cents);
      await saveState();
      await applyRecurrents();
      toast(isNew ? 'Ajouté. Il sera compté chaque mois.' : 'Modifié.');
      back();
    } }, 'Enregistrer'),
    id ? h('button', { class: 'secondary', onclick: async () => { r.active = !r.active; await saveState(); render(); } }, r.active ? 'Arrêter ce paiement' : 'Le reprendre') : null,
    id ? h('button', { class: 'danger', onclick: async () => {
      if (!(await ask('Supprimer ?', 'Les paiements déjà comptés restent. Il ne sera plus ajouté les prochains mois.', [{ label: 'Supprimer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
      ST.recurrents = ST.recurrents.filter((x) => x.id !== id); await saveState(); back();
    } }, 'Supprimer') : null,
  ];
};

// =====================================================================
// Budget du mois
// =====================================================================
let budgetYm = null;
S.budget = () => {
  const ym = budgetYm && budgetYm < thisMonth() ? budgetYm : thisMonth();
  const sum = summary(ym);
  const isNow = ym === thisMonth();
  const setYm = (n) => { budgetYm = M.addMonths(ym, n); render(true); };
  const fix = isNow ? M.overspendFix(sum) : null;
  const statusTxt = (c) => c.quota === 0 && c.spent > 0 ? `Pas de budget prévu · ${euro(c.spent)}` : c.light === 'ok' ? `Il reste ${euro(c.left)}` : c.light === 'warn' ? `Attention : ${c.pct}\u00a0%` : `Dépassé de ${euro(-c.left)}`;
  return [
    h('header', { class: 'top' },
      h('div', null, h('p', { class: 'date' }, cap(M.monthName(ym, ym.slice(0, 4) !== today().slice(0, 4)))), h('h1', null, 'Budget du mois')),
      h('div', { class: 'row', style: 'flex:0 0 auto' },
        h('button', { class: 'icon', 'aria-label': 'Mois précédent', onclick: () => setYm(-1) }, '‹'),
        h('button', { class: 'icon', 'aria-label': 'Mois suivant', disabled: isNow, onclick: () => setYm(1) }, '›'))),
    h('p', { class: 'lead' }, 'Tes trois familles : Obligatoire, Loisirs, Épargne. Touche une ligne pour la détailler.'),
    h('button', { class: 'card treelink', onclick: () => go('arbre') }, h('span', { class: 'ti' }, icon('tree', 22)), h('span', null, h('strong', null, 'L’arbre de ton argent'), h('span', { class: 'sub' }, 'Où va chaque euro de ton salaire')), icon('chev', 18)),
    sum.annualPaid ? h('p', { class: 'small' }, `Dépenses annuelles payées ce mois-ci : ${euro(sum.annualPaid)}, dont ${euro(sum.annualOverflow)} hors cagnotte.`) : null,
    sum.freeQuota === 0 ? h('section', { class: 'card' }, h('p', null, 'Aucun montant prévu pour l’instant.'), h('button', { onclick: () => go('repartition') }, 'Préparer ma répartition')) : null,
    famCard('oblig', sum.oblig, sum.famOblig, ym, isNow, statusTxt),
    famCard('loisirs', sum.loisirs, sum.famLoisirs, ym, isNow, statusTxt),
    sum.pending ? h('button', { class: 'secondary', onclick: () => go('classer') }, `À classer : ${euro(sum.pending, true)}`) : null,
    fix ? h('section', { class: 'todo' },
      h('p', { class: 't' }, `${fix.over.name} : budget dépassé de ${euro(fix.need)}. Prendre la différence sur quoi ?`),
      h('div', { class: 'row' }, h('button', { class: 'strong inline', onclick: () => go('equilibrer', { id: fix.over.id }) }, 'Choisir'))) : null,
    h('section', { class: 'card famcard' },
      h('button', { class: 'plain', onclick: () => { nav.tab = 'epargne'; nav.stack = []; render(); } },
        h('div', { class: 'between' }, h('span', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor('epargne')}` }), C.EPARGNE.name), icon('chev', 18)),
        h('span', { class: 'small' }, ST.envelopes.filter((e) => e.kind !== 'impots').map((e) => e.name).join(' · '))),
      h('div', { class: 'between' }, h('span', null, 'Total par mois'), h('span', { class: 'amt' }, euro(ST.plan.savingsManual ?? ST.plan.savings ?? 0))),
      h('span', { class: 'small' }, (ST.plan.savingsManual ?? null) !== null ? 'Fixé par toi' : 'Automatique : 20 % de ton salaire'),
      sum.savingsUsed ? h('span', { class: 'small' }, `Payé avec ton épargne ce mois-ci : ${euro(sum.savingsUsed)} (hors budget)`) : null,
      h('button', { class: 'link', onclick: editSavings }, 'Changer le total d’épargne')),
    h('section', { class: 'card' }, h('div', { class: 'between' }, h('h3', null, 'Entrées d’argent du mois'), h('span', { class: 'amt in' }, euro(sum.income))),
      h('button', { class: 'link', onclick: () => go('ajout', { sens: 'in' }) }, '+ Ajouter une entrée d’argent')),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('repartition') }, 'Changer ma répartition'),
      h('button', { class: 'link', onclick: () => go('historique', { ym }) }, 'Tous les paiements du mois'),
      h('button', { class: 'link', onclick: () => go('cats') }, 'Mes catégories')),
  ];
};
/** Une famille du budget : son total, puis chaque sous-catégorie avec sa barre. */
function famCard(fam, list, tot, ym, isNow, statusTxt) {
  const F = C.FAMILIES[fam];
  const rows = list.filter((c) => c.quota || c.spent);
  const recs = M.recStatus(ST, OPS, ym, today());
  const dd = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  /** Ce que disent les paiements récurrents d'une sous-catégorie ce mois-ci. */
  const recTxt = (c) => {
    const mine = recs.filter((x) => x.r.cat === c.id);
    if (!mine.length) return null;
    const todo = mine.filter((x) => x.state === 'prevu');
    if (todo.length) return { lt: 'ok', t: `${todo.map((x) => `${x.r.label} : prévu le ${dd(x.date)}`).join(' · ')}${mine.length > todo.length ? ' · le reste est passé ✓' : ''}` };
    const done = mine.filter((x) => x.state === 'passe');
    if (done.length) return { lt: 'ok', t: done.length === 1 ? `Prélevé le ${dd(done[0].date)} ✓` : 'Paiements fixes passés ✓' };
    return { lt: 'ok', t: 'Paiement fixe supprimé ce mois-ci' };
  };
  return h('section', { class: 'card famcard' },
    h('div', { class: 'between' }, h('span', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor(fam)}` }), F.name), h('span', { class: 'amt' }, `${euro(tot.spent)} / ${euro(tot.quota)}`)),
    bar(tot.spent, tot.quota, M.light(tot.spent, tot.quota) === 'ok' ? '' : M.light(tot.spent, tot.quota)),
    rows.map((c) => {
      // un paiement fixe payé pile au montant prévu, c'est normal : pas d'alerte
      const fixed = M.recMonthly(ST, c.id) + M.billQuota(ST, c.id, ym);
      const paid = fixed && c.quota && c.spent > 0 && c.spent <= c.quota;
      const lt = paid || M.smoothQuota(ST, c.id, ym) ? 'ok' : c.light;
      const sv = M.activeAnnuals(ST).filter((a) => a.repeat === 'variable' && M.billCat(ST, a) === c.id);
      const rt = sv.length ? { t: sv.map((a) => `${a.name} lissé : ${euro(M.smoothAvg(a, ym))}/mois · réserve ${euro(M.smoothReserve(a, ym))}`).join(' · ') }
        : c.spent <= c.quota ? recTxt(c) : null;
      const txt = rt ? rt.t : paid && c.spent === c.quota ? 'Payé ✓' : isNow && c.spent < c.quota && fixed > c.spent ? 'Paiement fixe pas encore passé' : statusTxt(c);
      return h('button', { class: 'budrow', onclick: () => go('cat', { id: c.id, ym }) },
        h('div', { class: 'between' }, h('span', null, c.name), h('span', { class: 'amt' }, `${euro(c.spent)} / ${euro(c.quota)}`)),
        bar(c.spent, c.quota, lt === 'ok' ? '' : lt),
        h('span', { class: 'status ' + lt, style: 'font-weight:500;font-size:13.5px' }, txt));
    }),
    !rows.length
      ? h('p', { class: 'small' }, 'Aucun montant prévu.') : null,
    h('button', { class: 'link', onclick: () => go('catEdit', { fam }) }, `+ Ajouter une sous-catégorie ${fam === 'oblig' ? 'obligatoire' : 'de loisirs'}`));
}
/** Les paiements récurrents et factures variables d'une sous-catégorie, avec de quoi en relier un. */
function recCard(catId) {
  const recs = ST.recurrents.filter((r) => r.cat === catId);
  const vars = M.activeAnnuals(ST).filter((a) => a.repeat === 'variable' && M.billCat(ST, a) === catId);
  const others = ST.recurrents.filter((r) => r.cat !== catId);
  return h('section', { class: 'card' },
    h('h3', null, 'Paiements récurrents'),
    recs.length || vars.length ? h('ul', { class: 'list' },
      recs.map((r) => item(r.label + (r.active ? '' : ' (arrêté)'), `Le ${r.day} du mois`, euro(r.cents), () => go('recEdit', { id: r.id }))),
      vars.map((a) => { const nb = M.predictBills(a, 1)[0]; return item(a.name, nb ? `Facture variable · prochaine vers le ${frDate(nb.date)}` : 'Facture variable', nb ? '≈ ' + euro(nb.cents) : '', () => go('annuelEdit', { id: a.id })); }))
      : h('p', { class: 'small' }, 'Aucun paiement récurrent relié à cette sous-catégorie.'),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('recEdit', { cat: catId }) }, '+ Nouveau paiement récurrent ici'),
      others.length ? h('button', { class: 'link', onclick: async () => {
        const r = await ask('Relier un paiement récurrent', 'Il sera rangé ici à partir de maintenant.', [...others.map((x) => ({ label: `${x.label} · ${euro(x.cents)} (${(M.catById(ST, x.cat) || {}).name || 'sans sous-catégorie'})`, value: x.id, kind: 'secondary' })), { label: 'Annuler', value: null, kind: 'link' }]);
        const x = r && ST.recurrents.find((y) => y.id === r);
        if (!x) return;
        const o = M.catById(ST, x.cat), c = M.catById(ST, catId);
        x.cat = catId;
        if (c) c.quota = Math.max(c.quota || 0, M.recMonthly(ST, c.id));
        if (o) o.quota = Math.max(M.recMonthly(ST, o.id), (o.quota || 0) - x.cents);
        await saveState(); toast(`${x.label} est maintenant dans ${c ? c.name : 'cette sous-catégorie'}.`); render(true);
      } }, 'Relier un paiement récurrent existant') : null));
}
S.cat = ({ id, ym = thisMonth() }) => {
  const c = M.catById(ST, id);
  if (!c) return [backBar(prevLabel()), h('p', null, 'Catégorie supprimée.')];
  const s = summary(ym).cats.find((x) => x.id === id);
  const list = M.live(OPS).filter((o) => M.isExpense(o) && o.cat === id && o.date.startsWith(ym)).sort((a, b) => b.date.localeCompare(a.date));
  return [
    backBar(prevLabel()),
    ...title(c.name, (C.FAMILIES[c.fam] || C.FAMILIES.loisirs).name + ' · ' + (C.FAMILIES[c.fam] || C.FAMILIES.loisirs).help),
    h('section', { class: 'card' },
      h('div', { class: 'between' }, h('span', { class: 'muted' }, cap(M.monthName(ym))), h('span', { class: 'amt' }, `${euro(s.spent)} / ${euro(s.quota)}`)),
      bar(s.spent, s.quota, s.light === 'ok' ? '' : s.light),
      h('button', { class: 'secondary', onclick: async () => {
        const v = await askAmount('Budget par mois', c.fam === 'oblig' ? 'Le montant attendu chaque mois.' : 'Il s’appliquera dès ce mois-ci.', c.quota ? (c.quota / 100).toLocaleString('fr-FR') : '');
        if (v) { c.quota = v; await saveState(); render(true); }
      } }, 'Changer le montant par mois')),
    list.length ? h('section', { class: 'card' }, h('ul', { class: 'list' }, list.map((o) => item(longDate(o.date), o.note || null, euro(o.cents, true), () => go('op', { id: o.id })))))
      : h('p', { class: 'muted' }, 'Aucune dépense ce mois-ci.'),
    c.fam === 'oblig' || ST.recurrents.some((r) => r.cat === id) ? recCard(id) : null,
    h('button', { class: 'link', onclick: () => go('catEdit', { id }) }, 'Renommer ou supprimer la catégorie'),
  ];
};
S.cats = () => [
  backBar(prevLabel()),
  ...title('Mes catégories', 'Trois familles. Dans chacune, ajoute ou supprime les sous-catégories qui te ressemblent.'),
  Object.entries(C.FAMILIES).map(([fam, f]) => h('section', { class: 'card' },
    h('h3', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor(fam)}` }), f.name), h('p', { class: 'small' }, f.help),
    h('ul', { class: 'list' }, ST.cats.filter((c) => c.fam === fam).map((c) => item(c.name, recNames(c.id), euro(c.quota || 0) + '/mois', () => go('catEdit', { id: c.id })))),
    h('button', { class: 'link', onclick: () => go('catEdit', { fam }) }, '+ Ajouter une sous-catégorie'))),
  h('section', { class: 'card' },
    h('h3', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor('epargne')}` }), C.EPARGNE.name), h('p', { class: 'small' }, C.EPARGNE.help),
    h('ul', { class: 'list' }, item('Total par mois', savingsTotalTxt().split(' · ')[1], euro(ST.plan.savingsManual ?? ST.plan.savings ?? 0), editSavings),
      ST.envelopes.filter((e) => e.kind !== 'impots').map((e) => item(e.name, envKindTxt(e), euro(e.saved || 0), () => go('env', { id: e.id })))),
    h('button', { class: 'link', onclick: () => go('potNew') }, '+ Ajouter une sous-catégorie d’épargne')),
];
/** Les paiements récurrents reliés à une sous-catégorie, en une ligne. */
const recNames = (catId) => {
  const n = [...ST.recurrents.filter((r) => r.cat === catId && r.active).map((r) => r.label), ...M.activeAnnuals(ST).filter((a) => a.repeat === 'variable' && M.billCat(ST, a) === catId).map((a) => a.name + ' (variable)')];
  return n.length ? '↻ ' + n.join(', ') : null;
};
const envKindTxt = (e) => (e.kind === 'pot' && e.smooth && e.target ? `objectif ${euro(e.target)} lissé · ${euro(M.potMonthly(ST, e, thisMonth()))} par mois` : e.kind === 'pot' ? (e.monthly ? `${euro(e.monthly)} par mois` : 'pas de montant par mois') : e.kind === 'coussin' ? '3 mois d’obligatoire' : e.kind === 'invest' ? 'quand le coussin est plein' : e.kind === 'projet' ? 'projet daté' : null);
S.catEdit = ({ id, fam: famPreset }) => {
  const c = M.catById(ST, id) || { name: '', fam: famPreset || 'loisirs', quota: 0, w: 0, color: C.COLORS[ST.cats.length % C.COLORS.length] };
  const name = h('input', { id: 'cn', value: c.name, maxlength: '30' });
  const fam = h('select', { id: 'cf' }, Object.entries(C.FAMILIES).map(([k, f]) => h('option', { value: k }, f.name)));
  fam.value = c.fam;
  const used = id ? OPS.filter((o) => o.cat === id).length : 0;
  return [
    backBar(prevLabel()),
    ...title(id ? 'Modifier la sous-catégorie' : 'Nouvelle sous-catégorie', id ? null : 'Elle apparaîtra dans le budget, l’arbre et les cases pour classer.'),
    h('label', null, 'Nom', name),
    h('label', null, 'Famille', fam),
    h('label', null, 'Montant par mois (€)', amountInput('cq', c.quota)),
    h('button', { onclick: async () => {
      if (!name.value.trim()) return toast('Donne un nom.');
      Object.assign(c, { name: name.value.trim(), fam: fam.value, quota: readAmount('cq') || 0 });
      if (!id) { c.id = 'c-' + uid().slice(0, 8); ST.cats.push(c); }
      await saveState(); toast('Enregistré.'); back();
    } }, 'Enregistrer'),
    id && M.isSpendCat(c) ? recCard(id) : null,
    id && id !== 'autre' ? h('button', { class: 'danger', onclick: async () => {
      if (!(await ask('Supprimer la catégorie ?', used ? `Ses ${used} paiements passeront dans « Autre ».` : null, [{ label: 'Supprimer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
      const moved = OPS.filter((o) => o.cat === id).map((o) => ({ ...o, cat: 'autre' }));
      if (moved.length) await saveOps(moved);
      ST.cats = ST.cats.filter((x) => x.id !== id);
      for (const r of ST.recurrents) if (r.cat === id) r.cat = 'autre';
      await saveState(); nav.stack = nav.stack.filter((s) => !(s.name === 'cat' && s.params.id === id)); back();
    } }, 'Supprimer') : null,
  ];
};

// ---------- budget dépassé : d'où prendre la différence ----------
S.equilibrer = ({ id }) => {
  const ym = thisMonth();
  const c = summary(ym).cats.find((x) => x.id === id);
  if (!c) return [backBar(prevLabel()), h('p', null, 'Catégorie introuvable.')];
  const need = Math.max(0, c.spent - c.quota);
  if (!need) return [backBar(prevLabel()), ...title(c.name, 'Pas de dépassement : rien à équilibrer.')];
  const src = M.overspendSources(ST, OPS, ym, today(), id, taxNow().monthly);
  // proposition : les loisirs d'abord, puis l'épargne du mois, puis l'épargne déjà faite
  const order = (x) => (x.type === 'cat' ? (x.fam === 'loisirs' ? 0 : 1) : x.type === 'save' ? 2 : 3);
  src.sort((a, b) => order(a) - order(b) || b.max - a.max);
  let left = need;
  const val = {};
  for (const x of src) { const v = Math.min(x.max, left); val[x.type + x.id] = v; left -= v; }
  const restEl = h('p', { class: 'msg' });
  const outs = {};
  const upd = () => {
    const tot = Object.values(val).reduce((t, v) => t + v, 0);
    for (const [k, el] of Object.entries(outs)) el.textContent = euro(val[k]);
    const r = need - tot;
    restEl.className = 'msg ' + (r === 0 ? 'ok' : r > 0 ? 'warn' : 'bad');
    restEl.textContent = r === 0 ? `Les ${euro(need)} sont couverts.` : r > 0 ? `Encore ${euro(r)} à trouver.` : `C’est ${euro(-r)} de trop : baisse un curseur.`;
  };
  const rows = src.map((x) => {
    const k = x.type + x.id;
    const max = Math.min(x.max, need);
    const r = h('input', { type: 'range', min: '0', max: String(Math.round(max / 100)), step: '1', value: String(Math.round(val[k] / 100)), 'aria-label': x.label });
    r.addEventListener('input', () => { val[k] = Math.min(max, Number(r.value) * 100); upd(); });
    outs[k] = h('span', { class: 'amt' });
    return h('div', { class: 'slide' },
      h('div', { class: 'between' }, h('span', null, x.label, h('span', { class: 'sub' }, x.type === 'cat' ? `il y reste ${euro(x.max)}` : x.type === 'save' ? `${euro(x.max)} prévus ce mois-ci` : `${euro(x.max)} de côté`)), outs[k]), r);
  });
  setTimeout(upd, 0);
  return [
    backBar(prevLabel()),
    ...title(`${c.name} : ${euro(need)} de plus que prévu`, `${euro(c.spent)} dépensés pour ${euro(c.quota)} prévus en ${M.monthName(ym)}. Fais glisser les curseurs pour dire d’où prendre la différence.`),
    src.length ? h('section', { class: 'card' }, rows, restEl) : h('p', { class: 'muted' }, 'Rien où la prendre ce mois-ci : elle sera prise sur ton compte.'),
    src.length ? h('button', { onclick: async () => {
      const picks = src.map((x) => ({ type: x.type, id: x.id, cents: val[x.type + x.id] || 0 }));
      const tot = picks.reduce((t, p) => t + p.cents, 0);
      if (tot > need) return toast('C’est trop : baisse un curseur.');
      M.coverOverspend(ST, ym, id, picks);
      await saveState(); toast(tot === need ? 'Équilibré.' : `${euro(tot)} déplacés. Il reste ${euro(need - tot)} de dépassement.`); back();
    } }, 'Valider') : null,
  ];
};
/** Le budget du mois dépasse le salaire et l'épargne du mois est à zéro : où prendre le manque ? */
S.manque = () => {
  const ym = thisMonth();
  const bal = M.budgetBalance(ST, ym, taxNow().monthly);
  const envs = ST.envelopes.filter((e) => e.kind !== 'impots' && (e.saved || 0) > 0);
  return [
    backBar(prevLabel()),
    ...title(bal.deficit ? `Il manque ${euro(bal.deficit)} ce mois-ci` : 'Rien ne manque', bal.deficit ? 'Tes sous-catégories, tes impôts et tes dépenses annuelles prévus dépassent ton salaire, et l’épargne du mois est déjà à zéro.' : 'Ton salaire couvre tout ce qui est prévu ce mois-ci.'),
    bal.deficit ? [
      envs.length ? h('section', { class: 'card' }, h('h3', null, 'Le prendre sur mon épargne'),
        h('ul', { class: 'list' }, envs.map((e) => item(e.name, `${euro(e.saved)} de côté`, euro(Math.min(e.saved, bal.deficit)), async () => {
          const c = M.coverDeficit(ST, ym, e.id, bal.deficit);
          await saveState(); toast(`${euro(c)} pris sur « ${e.name} ».`); render(true);
        })))) : h('p', { class: 'muted' }, 'Pas d’épargne de côté pour l’instant.'),
      h('button', { class: 'secondary', onclick: () => { nav.tab = 'budget'; nav.stack = []; render(); } }, 'Baisser plutôt une sous-catégorie'),
    ] : h('button', { onclick: back }, 'Retour'),
  ];
};

// ---------- répartition ----------
/** L'arbre tel qu'il serait avec cette répartition (sans rien enregistrer). */
function previewTree(split, ym, taxMonthly) {
  const st = structuredClone(ST);
  M.applySplit(st, split, ym);
  return M.moneyTree(st, OPS, ym, taxMonthly);
}
S.repartition = () => {
  const ym = thisMonth();
  const tp = taxNow();
  const split = M.proposeSplit(ST, OPS, ym, tp.monthly);
  // les dépenses annuelles sont comptées dans la sous-catégorie choisie pour chacune (Assurance → Obligatoire…)
  const pt = split.salary ? previewTree(split, ym, tp.monthly) : null;
  const annIn = (fam) => (pt ? (pt.parts.find((p) => p.id === fam) || { children: [] }).children.reduce((t, c) => t + (c.annual || 0), 0) : 0);
  const famSub = (fam, base) => { const a = annIn(fam); return a ? `${base} · dont ${euro(a)} de dépenses annuelles${fam === 'oblig' && split.annualDueNow ? ` (${euro(split.annualDueNow)} à payer ce mois-ci)` : ''}` : base; };
  const lines = [
    ['Obligatoire', split.oblig + annIn('oblig'), famSub('oblig', split.billsTotal ? `dont ${split.bills.map((b) => `${b.a.name} ${euro(b.cents)}`).join(', ')} (lissé sur 12 mois)` : 'loyer, énergie, courses, transport…')],
    ['Impôts', split.taxMonthly, 'le solde de septembre'],
    ['Épargne', split.savings, (split.savingsManual !== null ? 'fixé par toi' : '20 % du salaire') + ' · touche pour changer', editSavings],
    ['Loisirs', split.loisirs + annIn('loisirs'), famSub('loisirs', 'shopping, restos, sorties…')],
  ];
  const left = split.salary - lines.reduce((s, l) => s + l[1], 0) - (split.annual - annIn('oblig') - annIn('loisirs'));
  return [
    backBar(prevLabel()),
    ...title(`Ta répartition de ${M.monthName(ym)}`, split.basedOnHabits ? 'Calculée sur tes dépenses des 2 derniers mois.' : 'Point de départ : 50 % pour l’obligatoire, 30 % pour les loisirs, 20 % pour l’épargne. Elle s’ajustera à tes vraies dépenses après 2 mois.'),
    h('section', { class: 'card' },
      h('div', { class: 'between' }, h('span', { class: 'muted' }, 'Ton salaire net par mois'), h('button', { class: 'link', onclick: async () => {
        const v = await askAmount('Ton salaire net par mois', 'Le montant qui arrive sur ton compte (après impôt prélevé).', ST.profile.salary ? (ST.profile.salary / 100).toLocaleString('fr-FR') : '');
        if (v) { ST.profile.salary = v; await saveState(); render(true); }
      } }, split.salary ? euro(split.salary) : 'Indiquer')),
      h('ul', { class: 'list' }, lines.filter(([l, v]) => v > 0 || l === 'Épargne' || l === 'Loisirs').map(([l, v, sub, fn]) => item(l, sub, euro(v), fn))),
      split.annualNeed > split.annualSave ? h('p', { class: 'msg warn' }, `Tes dépenses annuelles demanderaient ${euro(split.annualNeed)} ce mois-ci : le salaire ne suffit pas pour tout. Les plus urgentes passent d’abord, les autres sont « à rattraper ».`) : null,
      split.annual > 0 && split.savings < Math.round(split.salary * 0.2 / 1000) * 1000 ? h('p', { class: 'small' }, 'Tes dépenses annuelles passent avant l’épargne ce mois-ci : une facture datée ne peut pas attendre.') : null,
      h('p', { class: 'small' }, left < 0 ? `Il manque ${euro(-left)} : tout ce qui est prévu dépasse ton salaire.` : 'Chaque euro du salaire a une place : ce qui reste après les dépenses va dans ton épargne.')),
    split.salary ? h('section', { class: 'card tree-card' }, h('h3', null, 'En image'), sankey(previewTree(split, ym, tp.monthly), { onNode: explainNode })) : null,
    Object.entries(C.FAMILIES).map(([fam, f]) => h('details', { class: 'card' }, h('summary', null, 'Détail : ' + f.name),
      h('ul', { class: 'list' }, ST.cats.filter((c) => c.fam === fam).map((c) => item(c.name, M.recMonthly(ST, c.id) ? 'paiement fixe' : null, euro(split.quotas[c.id] ?? c.quota ?? 0)))))),
    split.salary ? h('button', { onclick: async () => {
      M.applySplit(ST, split, ym);
      await saveState(); toast('Répartition validée pour ' + M.monthName(ym) + '.');
      if (current().name === 'repartition') back();
    } }, 'C’est bon') : h('p', { class: 'muted' }, 'Indique d’abord ton salaire.'),
    h('button', { class: 'link', onclick: () => go('cats') }, 'Je corrige les montants catégorie par catégorie'),
  ];
};

// =====================================================================
// En attente : avances et prêts
// =====================================================================
async function markDebtDone(d) {
  d.done = true; d.doneAt = today(); d.paid = d.cents;
  for (const r of ST.recurrents) if (r.debtId === d.id) r.active = false;
  await saveState();
  toast(d.dir === 'owed' ? `${d.who} t’a remboursé. Bravo !` : `Plus rien à rendre à ${d.who}.`);
  render(true);
}
S.attente = () => {
  const tot = M.debtTotals(ST);
  const sect = (dir, label) => {
    const list = tot.open.filter((d) => d.dir === dir);
    return h('section', { class: 'card' },
      h('div', { class: 'between' }, h('h2', null, label), h('span', { class: 'amt' }, euro(dir === 'owed' ? tot.owed : tot.owe))),
      list.length ? h('ul', { class: 'list' }, list.map((d) => h('li', { style: 'padding:10px 0;display:flex;flex-direction:column;gap:8px' },
        h('div', { class: 'between' }, h('span', null, h('strong', null, d.who), h('span', { class: 'sub small', style: 'display:block' }, (d.why === 'avance' ? 'Avance du ' : 'Depuis le ') + new Date(d.createdAt).toLocaleDateString('fr-FR') + (d.monthly ? ` · ${euro(d.monthly)}/mois` : ''))), h('span', { class: 'amt' }, euro(M.debtLeft(d)))),
        h('div', { class: 'row', style: 'flex-wrap:wrap' },
          h('button', { class: 'strong inline', onclick: () => (dir === 'owed' ? markDebtDone(d) : repayPart(d)) }, dir === 'owed' ? 'Marquer remboursé' : 'J’ai remboursé'),
          dir === 'owed' ? h('button', { class: 'link', onclick: () => partReceived(d) }, 'Une partie seulement') : null))))
        : h('p', { class: 'muted' }, 'Rien en attente.'));
  };
  const done = ST.debts.filter((d) => d.done).slice(-5).reverse();
  return [
    backBar(prevLabel()),
    ...title('En attente', 'L’argent prêté, avancé ou emprunté. Il ne compte pas dans ton budget.'),
    sect('owed', 'On me doit'),
    sect('owe', 'Je dois'),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('detteNew', { dir: 'owed' }) }, '+ J’ai prêté de l’argent'),
      h('button', { class: 'link', onclick: () => go('detteNew', { dir: 'owe' }) }, '+ On m’a prêté de l’argent')),
    done.length ? h('details', { class: 'card' }, h('summary', null, 'Déjà réglés'), h('ul', { class: 'list' }, done.map((d) => item(d.who, d.dir === 'owed' ? 'm’a remboursé' : 'remboursé', euro(d.cents))))) : null,
    h('p', { class: 'small' }, 'Quand quelqu’un te rembourse par virement, ajoute l’entrée d’argent et choisis « Quelqu’un me rembourse » : la ligne disparaît d’ici.'),
  ];
};
async function partReceived(d) {
  const c = await askAmount(`Combien ${d.who} t’a rendu ?`, `Il restait ${euro(M.debtLeft(d))}.`);
  if (!c) return;
  payDebt(d.id, c); await saveState(); render(true);
}
async function repayPart(d) {
  const c = await askAmount(`Combien as-tu rendu à ${d.who} ?`, `Il restait ${euro(M.debtLeft(d))}. Ce sera compté comme dépense obligatoire.`, d.monthly ? (d.monthly / 100).toLocaleString('fr-FR') : '');
  if (!c) return;
  M.ensureLoanCat(ST);
  await saveOps([{ id: uid(), date: today(), cents: c, sens: 'out', origin: 'manuel', kind: 'depense', cat: 'pret-remb', note: 'Remboursement ' + d.who, createdAt: new Date().toISOString() }]);
  payDebt(d.id, c); await saveState(); toast(d.done ? `Tout est rendu à ${d.who}.` : `Il reste ${euro(M.debtLeft(d))} à rendre.`); render(true);
}
S.detteNew = ({ dir, cents, opId }) => {
  const owed = dir === 'owed';
  const who = h('input', { id: 'who', placeholder: 'Prénom ou surnom', maxlength: '40', autocomplete: 'off' });
  const days = h('select', { id: 'days' }, [['7', 'Dans une semaine'], ['14', 'Dans 2 semaines'], ['30', 'Dans un mois'], ['0', 'Ne pas me le rappeler']].map(([v, l]) => h('option', { value: v }, l)));
  days.value = '14';
  const day = h('input', { id: 'dd', type: 'number', min: '1', max: '28', inputmode: 'numeric', value: '5' });
  return [
    backBar(prevLabel()),
    ...title(owed ? 'J’ai prêté de l’argent' : 'On m’a prêté de l’argent', owed ? 'Pour savoir qui te doit quoi, avec un rappel doux.' : 'Le remboursement deviendra une dépense obligatoire tant qu’il court.'),
    h('label', null, owed ? 'À qui ?' : 'Qui t’a prêté ?', who),
    h('label', null, 'Combien (€) ?', amountInput('dc', cents)),
    owed ? h('label', null, 'Te le rappeler', days) : h('label', null, 'Je rembourse chaque mois (€, facultatif)', amountInput('dm', 0)),
    owed ? null : h('label', null, 'Le … du mois', day),
    h('button', { onclick: async () => {
      const c = readAmount('dc');
      if (!who.value.trim() || !c) return toast('Indique un nom et un montant.');
      const d = { id: uid(), dir, who: who.value.trim(), cents: c, paid: 0, createdAt: new Date().toISOString(), remindDays: owed ? Number(days.value) || null : null, done: false, opId: opId || null };
      if (!owed) {
        const m = readAmount('dm');
        if (m) {
          d.monthly = m;
          M.ensureLoanCat(ST);
          ST.recurrents.push({ id: uid(), label: 'Rembourser ' + d.who, cents: m, day: Math.min(28, Math.max(1, Number(day.value) || 5)), cat: 'pret-remb', active: true, since: M.addMonths(thisMonth(), 1), debtId: d.id });
          const lc = M.catById(ST, 'pret-remb'); lc.quota = M.recMonthly(ST, 'pret-remb');
        }
      }
      ST.debts.push(d); await saveState();
      toast('Noté.'); back();
    } }, 'Enregistrer'),
  ];
};

// =====================================================================
// Épargne
// =====================================================================
/** Le total d'épargne par mois : automatique (20 % du salaire) ou fixé à la main. */
function savingsTotalTxt() {
  const man = ST.plan.savingsManual;
  return man !== null && man !== undefined ? `${euro(man)} par mois · fixé par toi` : `${euro(ST.plan.savings || 0)} par mois · automatique (20 % du salaire)`;
}
async function editSavings() {
  const man = ST.plan.savingsManual;
  const auto = man === null || man === undefined;
  const r = await ask('Combien épargner chaque mois ?', auto ? `Aujourd’hui : automatique, 20 % de ton salaire (${euro(ST.plan.savings || 0)}).` : `Aujourd’hui : ${euro(man)}, fixé par toi.`,
    [{ label: 'Fixer le montant moi-même', value: 'man' }, auto ? null : { label: 'Revenir à l’automatique (20 %)', value: 'auto', kind: 'secondary' }, { label: 'Annuler', value: null, kind: 'link' }].filter(Boolean));
  if (!r) return;
  if (r === 'man') {
    const v = await askAmount('Épargne par mois', 'Le total à mettre de côté chaque mois : coussin, imprévus, projets, investir. Mets 0 pour ne rien épargner ce mois-ci.', !auto ? (man / 100).toLocaleString('fr-FR') : ((ST.plan.savings || 0) / 100).toLocaleString('fr-FR'), { zero: true });
    if (typeof v !== 'number') return;
    ST.plan.savingsManual = v;
  } else ST.plan.savingsManual = null;
  const ym = thisMonth();
  const split = M.proposeSplit(ST, OPS, ym, taxNow().monthly);
  const mo = ST.months[ym] || {};
  if (!mo.saved) ST.plan.savings = split.savings;
  await saveState();
  if (mo.validated && !mo.saved) {
    const go2 = await ask('C’est noté', `Épargne : ${euro(split.savings)} par mois${split.savings < (ST.plan.savingsManual ?? 0) ? ' (le maximum possible avec ton salaire)' : ''}. On ajuste aussi tes loisirs dans la répartition de ce mois ?`,
      [{ label: 'Oui, voir la répartition', value: true }, { label: 'Plus tard', value: false, kind: 'secondary' }]);
    if (go2) return go('repartition');
  } else toast(mo.saved ? 'C’est noté pour le mois prochain : l’épargne de ce mois est déjà faite.' : 'C’est noté.');
  render(true);
}
/** Où virer l'épargne du mois : par livret. */
function transferPlan(parts) {
  const by = new Map();
  for (const p of parts) {
    const key = p.annual ? 'ann:' + p.annual : 'env:' + p.id;
    const x = M.holderByKey(ST, key);
    const a = x && accById(x.h.account);
    const k = a ? a.name : '';
    by.set(k, (by.get(k) || 0) + p.cents);
  }
  if (!(ST.accounts || []).length) return null;
  return h('div', { class: 'xfer' }, [...by].map(([k, c]) => h('p', { class: 'small' }, k ? `→ Vire ${euro(c)} vers ${k}` : `→ ${euro(c)} pour des enveloppes sans livret choisi`)));
}
S.epargne = () => {
  const ym = thisMonth();
  const tp = taxNow();
  const plan = M.savingsPlan(ST, OPS, ym, tp.monthly);
  const mo = ST.months[ym] || {};
  const envs = ST.envelopes;
  const tot = M.debtTotals(ST);
  const envName = (id) => (M.env(ST, id) || {}).name || id;
  return [
    h('header', { class: 'top' }, h('div', null, h('h1', null, 'Épargne'))),
    h('p', { class: 'lead' }, 'Chaque euro mis de côté a un but.'),
    mo.saved ? h('section', { class: 'card center' }, h('p', { class: 'muted' }, `Ce mois-ci, tu as mis de côté`), h('p', { class: 'big' }, euro(mo.savedTotal || 0)), statusLine('ok', `C’est fait pour ${M.monthName(ym)}`), h('button', { class: 'link', onclick: editSavings }, 'Changer le total : ' + savingsTotalTxt()))
      : plan.total > 0 ? h('section', { class: 'card' },
        h('p', { class: 'muted' }, 'Ce mois-ci, mets de côté'),
        h('p', { class: 'big' }, euro(plan.total)),
        h('ul', { class: 'list' }, plan.parts.map((p) => item(p.annual ? (annualById(p.annual) || {}).name : envName(p.id), p.annual ? 'dépense annuelle' : null, euro(p.cents)))),
        transferPlan(plan.parts) || h('p', { class: 'small' }, 'Fais un virement vers ton livret (ou ton placement), puis touche « C’est fait ».'),
        h('button', { onclick: async () => {
          for (const p of plan.parts) {
            if (p.annual) { const a = annualById(p.annual); if (a) { a.saved = (a.saved || 0) + p.cents; M.holderMoved(ST, 'ann:' + a.id, p.cents); } } else { M.env(ST, p.id).saved += p.cents; M.holderMoved(ST, 'env:' + p.id, p.cents); }
          }
          ST.months[ym] = { ...mo, saved: true, savedTotal: plan.total, savedParts: plan.parts };
          await saveState(); toast('Bravo ! Ton épargne avance.'); render(true);
        } }, 'C’est fait'),
        h('button', { class: 'link', onclick: editSavings }, 'Changer le total : ' + savingsTotalTxt()))
        : h('section', { class: 'card' }, h('p', null, 'Valide ta répartition pour savoir combien mettre de côté chaque mois.'), h('button', { onclick: () => go('repartition') }, 'Ma répartition')),
    envs.map((e) => {
      const target = e.kind === 'coussin' ? (e.target || plan.cushionTarget) : e.kind === 'impots' ? Math.max(0, tp.current.reduce((s, r) => s + Math.max(0, r.solde), 0)) : e.target || 0;
      const sub = e.kind === 'coussin' ? 'Garde-le disponible, sur un livret.' : e.kind === 'impots' ? 'Pour le solde d’impôt de l’an prochain.'
        : e.kind === 'invest' ? (plan.cushionPct >= 100 ? 'Ton coussin est plein : tu peux investir.' : 'Commence quand le coussin est plein.')
          : e.kind === 'pot' && e.smooth && e.target ? `Objectif ${euro(e.target)} lissé jusqu’en ${M.monthName(e.to, true)} : ${euro(M.potMonthly(ST, e, ym))} par mois.` : e.kind === 'pot' ? (e.monthly ? `${euro(e.monthly)} par mois. Pour payer quand il le faut.` : 'Pas de montant par mois. Touche pour en mettre un.')
          : `${e.date ? cap(M.monthName(e.date.slice(0, 7), true)) + ' · ' : ''}${euro(M.projectMonthly(e, ym))} par mois.`;
      return h('button', { class: 'card', style: 'text-align:left;color:var(--ink);font-weight:400;border-radius:var(--radius)', onclick: () => go(e.kind === 'impots' ? 'impots' : 'env', { id: e.id }) },
        h('div', { class: 'between' }, h('strong', null, e.name), h('span', { class: 'amt' }, target ? `${euro(e.saved)} / ${euro(target)}` : euro(e.saved))),
        target ? bar(e.saved, target, 'acc') : null,
        h('span', { class: 'small' }, sub));
    }),
    h('div', { class: 'row' }, h('button', { class: 'secondary', onclick: () => go('potNew') }, '+ Sous-catégorie'), h('button', { class: 'secondary', onclick: () => go('projetNew') }, '+ Projet daté')),
    (ST.accounts || []).length ? h('section', { class: 'card' }, h('h3', null, 'Mes livrets'), h('ul', { class: 'list' }, ST.accounts.map((a) => { const v = accView(a); return item(a.name, v.status === 'ok' ? 'Tout colle ✓' : v.status === 'libre' ? `${euro(v.gap)} pas rangés` : `il manque ${euro(-v.gap)}`, euro(v.balance), () => go('livret', { id: a.id })); })),
      h('button', { class: 'link', onclick: () => go('livretNew') }, '+ Ajouter un livret'))
      : h('button', { class: 'link', onclick: () => go('livretNew') }, '+ Noter mes livrets (Livret A, Livret Jeune…)'),
    h('button', { class: 'link', onclick: () => go('cats') }, 'Gérer mes catégories (obligatoire, loisirs, épargne)'),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('impots') }, 'Mes impôts'),
      h('button', { class: 'link', onclick: () => { nav.tab = 'annuel'; nav.stack = []; render(); } }, 'Mes dépenses annuelles'),
      h('button', { class: 'link', onclick: () => go('attente') }, `Avances et prêts${tot.open.length ? ` · on me doit ${euro(tot.owed)}, je dois ${euro(tot.owe)}` : ''}`)),
  ];
};
/** Objectif lissé changé : le montant par mois des mois restants est recalculé, et on demande d'où prendre la différence. */
async function changePotTarget(e) {
  const ym = thisMonth();
  const c = await askAmount('Nouvel objectif', `Aujourd’hui : ${euro(e.target)}, dont ${euro(e.saved || 0)} déjà mis de côté. Le montant par mois des mois restants sera recalculé.`, (e.target / 100).toLocaleString('fr-FR'));
  if (!c) return;
  const before = M.potMonthly(ST, e, ym);
  e.target = c;
  const after = M.potMonthly(ST, e, ym);
  const diff = after - before;
  if (diff > 0) {
    const loisirs = ST.cats.filter((x) => x.fam === 'loisirs' && (x.quota || 0) >= diff);
    const pots = ST.envelopes.filter((x) => x.id !== e.id && x.kind === 'pot' && !x.smooth && (x.monthly || 0) >= diff);
    const r = await ask(`${euro(after)} par mois au lieu de ${euro(before)}`, `D’où prendre les ${euro(diff)} de plus chaque mois ?`, [
      { label: 'Sur le reste de mon épargne (coussin, investir…)', value: 'rest' },
      ...loisirs.map((x) => ({ label: `Sur mes loisirs : ${x.name} (${euro(x.quota)}/mois)`, value: 'cat:' + x.id, kind: 'secondary' })),
      ...pots.map((x) => ({ label: `Sur mon épargne « ${x.name} » (${euro(x.monthly)}/mois)`, value: 'pot:' + x.id, kind: 'secondary' })),
    ]);
    if (r && r.startsWith('cat:')) { const x = M.catById(ST, r.slice(4)); x.quota -= diff; }
    else if (r && r.startsWith('pot:')) { const x = M.env(ST, r.slice(4)); x.monthly -= diff; }
    await saveState();
    toast(`${e.name} : ${euro(after)} par mois jusqu’en ${M.monthName(e.to, true)}.`);
  } else {
    await saveState();
    toast(diff < 0 ? `${euro(-diff)} de moins par mois : ils vont au reste de ton épargne.` : 'C’est noté.');
  }
  render(true);
}
S.env = ({ id }) => {
  const e = M.env(ST, id);
  if (!e) return [backBar(prevLabel()), h('p', null, 'Enveloppe supprimée.')];
  const ym = thisMonth();
  const plan = M.savingsPlan(ST, OPS, ym, taxNow().monthly);
  const target = e.kind === 'coussin' ? (e.target || plan.cushionTarget) : e.target || 0;
  const adv = M.envelopeAdvice(e, ym);
  const move = async (sign) => {
    const c = await askAmount(sign > 0 ? 'Combien as-tu ajouté ?' : 'Combien as-tu retiré ?', null);
    if (!c) return;
    const before = e.saved || 0;
    e.saved = Math.max(0, before + sign * c); M.holderMoved(ST, 'env:' + e.id, e.saved - before); await saveState(); render(true);
  };
  return [
    backBar(prevLabel()),
    ...title(e.name),
    h('section', { class: 'card' },
      h('p', { class: 'big' }, euro(e.saved)),
      target ? h('p', { class: 'muted' }, `sur ${euro(target)} · ${Math.min(100, Math.round((e.saved / target) * 100))} %`) : null,
      target ? bar(e.saved, target, 'acc') : null,
      e.kind === 'projet' ? h('p', { class: 'muted' }, `${euro(M.projectMonthly(e, ym))} par mois pour y arriver ${e.date ? 'en ' + M.monthName(e.date.slice(0, 7), true) : ''}.`) : null,
      e.kind === 'coussin' ? h('p', { class: 'muted' }, rich(`Cible : 3 mois de dépenses obligatoires. Place-le sur un [livret A] ou un [LDDS].`)) : null),
    h('section', { class: 'card' }, h('h3', null, adv.where), h('p', null, rich(adv.text))),
    h('div', { class: 'row' }, h('button', { class: 'secondary', onclick: () => move(1) }, 'J’ai ajouté'), h('button', { class: 'secondary', onclick: () => move(-1) }, 'J’ai retiré')),
    e.kind === 'coussin' || e.kind === 'projet' ? h('button', { class: 'link', onclick: async () => {
      const c = await askAmount('Montant visé', e.kind === 'coussin' ? `Proposé : ${euro(plan.cushionTarget)} (3 mois d’obligatoires).` : null, target ? (target / 100).toLocaleString('fr-FR') : '');
      if (c) { e.target = c; await saveState(); render(true); }
    } }, 'Changer le montant visé') : null,
    e.kind === 'pot' && e.smooth && e.target ? h('section', { class: 'card' },
      h('h3', null, 'Objectif lissé'),
      h('p', null, `${euro(e.target)} d’ici ${M.monthName(e.to, true)} : ${euro(M.potMonthly(ST, e, ym))} par mois${M.monthsBetween(ym, e.to) >= 0 ? `, encore ${plural(M.monthsBetween(ym, e.to) + 1, 'mois', 'mois')}` : ''}.`),
      h('button', { class: 'secondary', onclick: () => changePotTarget(e) }, 'Changer l’objectif'),
      h('button', { class: 'link', onclick: async () => { e.smooth = false; e.monthly = M.potMonthly(ST, e, ym); await saveState(); render(true); } }, 'Ne plus lisser (montant fixe par mois)')) : null,
    e.kind === 'pot' && !e.smooth ? h('button', { class: 'link', onclick: async () => {
      const t = e.target || await askAmount('Montant visé', 'Il sera divisé sur les 12 prochains mois.', '');
      if (!t) return;
      Object.assign(e, { target: t, smooth: true, from: ym, to: M.addMonths(ym, 11) });
      await saveState(); render(true);
    } }, 'Lisser l’objectif sur l’année') : null,
    e.kind === 'pot' && !e.smooth ? h('button', { class: 'link', onclick: async () => {
      const c = await askAmount('Combien mettre de côté chaque mois ?', 'Mets 0 pour ne rien y ajouter chaque mois.', e.monthly ? (e.monthly / 100).toLocaleString('fr-FR') : '', { zero: true });
      if (typeof c === 'number') { e.monthly = c || 0; await saveState(); render(true); }
    } }, e.monthly ? `Changer le montant par mois (${euro(e.monthly)})` : 'Mettre un montant par mois') : null,
    e.kind === 'pot' && !e.smooth ? h('button', { class: 'link', onclick: async () => {
      const c = await askAmount('Montant visé (facultatif)', 'Une fois atteint, l’app arrête d’y ajouter.', e.target ? (e.target / 100).toLocaleString('fr-FR') : '');
      if (c) { e.target = c; await saveState(); render(true); }
    } }, 'Changer le montant visé') : null,
    accountLine('env:' + e.id, e.name),
    h('button', { class: 'link', onclick: async () => {
      const n = await askText('Nom de cette épargne', e.name);
      if (n) { e.name = n.slice(0, 30); await saveState(); render(true); }
    } }, 'Renommer'),
    e.kind === 'invest' ? h('button', { class: 'link', onclick: () => { nav.tab = 'investir'; nav.stack = []; render(); } }, 'Aller dans Investir') : null,
    e.kind !== 'coussin' ? h('button', { class: 'danger', onclick: async () => {
      if (!(await ask(`Supprimer « ${e.name} » ?`, e.saved ? `Les ${euro(e.saved)} déjà mis de côté iront dans le coussin de sécurité.` : null, [{ label: 'Supprimer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
      M.env(ST, 'coussin').saved += e.saved || 0;
      ST.envelopes = ST.envelopes.filter((x) => x.id !== id);
      ST.removedEnvelopes = [...new Set([...(ST.removedEnvelopes || []), id])];
      await saveState(); back();
    } }, 'Supprimer') : h('p', { class: 'small' }, 'Le coussin de sécurité ne se supprime pas : c’est la base de ton épargne.'),
  ];
};
// ---------- livrets ----------
const accById = (id) => (ST.accounts || []).find((a) => a.id === id);
const accView = (acc) => M.accountView(ST, acc, acc.kind === 'courant' ? Math.max(0, flowNow().reste) : 0);
const holderName = (key) => (M.holderByKey(ST, key) || { label: '?' }).label;
/** Choisir le livret par défaut d'une enveloppe : celui où arrive son épargne du mois. */
async function pickAccount(key, label) {
  const x = M.holderByKey(ST, key);
  if (!x) return;
  const accs = (ST.accounts || []).filter((a) => a.kind !== 'courant');
  const r = await ask(`Où vire-t-on l’épargne de « ${label} » ?`, accs.length ? 'Chaque mois, ce que tu mets de côté pour elle arrive sur ce livret : l’app le suit toute seule.' : 'Ajoute d’abord un livret.',
    [...accs.map((a) => ({ label: a.name, value: a.id, kind: a.id === x.h.account ? undefined : 'secondary' })), x.h.account ? { label: 'Aucun livret', value: '-', kind: 'secondary' } : null, { label: '+ Nouveau livret', value: '+', kind: 'link' }, { label: 'Annuler', value: null, kind: 'link' }].filter(Boolean));
  if (!r) return;
  if (r === '+') return go('livretNew', { with: key });
  M.placeHolder(ST, key, r === '-' ? null : r);
  await saveState(); render(true);
}
/** Où est l'argent d'une enveloppe : sur quels livrets, combien, et ce qui n'est placé nulle part. */
function accountLine(key, label) {
  const x = M.holderByKey(ST, key);
  if (!x) return null;
  const def = accById(x.h.account);
  const places = (ST.accounts || []).filter((a) => ((a.alloc || {})[key] || 0) > 0);
  const free = (x.h.saved || 0) - M.placedOf(ST, key);
  return h('section', { class: 'card' },
    h('h3', null, 'Où est cet argent ?'),
    places.length || free > 0 ? h('ul', { class: 'list' },
      places.map((a) => item(a.name, null, euro(a.alloc[key]), () => editAlloc(a, key))),
      free > 0 ? item('Pas encore placé sur un livret', null, euro(free), (ST.accounts || []).length ? () => allocTo(key) : null) : null)
      : h('p', { class: 'small' }, 'Rien pour l’instant.'),
    h('div', { class: 'between' }, h('span', { class: 'small' }, `Épargne du mois virée sur : ${def ? def.name : 'aucun livret choisi'}`), h('button', { class: 'link', onclick: () => pickAccount(key, label) }, 'Changer')),
    (ST.accounts || []).length ? h('button', { class: 'link', onclick: () => allocTo(key) }, '+ Placer un montant sur un livret') : h('button', { class: 'link', onclick: () => go('livretNew', { with: key }) }, '+ Ajouter un livret'));
}
/** Placer un montant libre d'une enveloppe sur un livret (choisi). */
async function allocTo(key) {
  const accs = ST.accounts || [];
  const r = accs.length === 1 ? accs[0].id : await ask('Sur quel compte ?', null, [...accs.map((a) => ({ label: a.name, value: a.id, kind: 'secondary' })), { label: 'Annuler', value: null, kind: 'link' }]);
  const acc = r && accById(r);
  if (acc) await editAlloc(acc, key);
}
/** Combien de cette enveloppe est sur ce livret : montant libre. */
async function editAlloc(acc, key) {
  const x = M.holderByKey(ST, key);
  if (!x) return;
  const cur = (acc.alloc || {})[key] || 0;
  const free = (x.h.saved || 0) - M.placedOf(ST, key);
  const v = await askAmount(`${x.label} sur ${acc.name}`, `Le montant de « ${x.label} » qui est sur ce compte. Elle a ${euro(x.h.saved || 0)} en tout${free > 0 ? `, dont ${euro(free)} pas encore placés` : ''}. Mets 0 pour l’enlever.`, cur ? (cur / 100).toLocaleString('fr-FR') : free > 0 ? (free / 100).toLocaleString('fr-FR') : '', { zero: true });
  if (typeof v !== 'number') return;
  M.setAlloc(ST, acc, key, v);
  if (!x.h.account && acc.kind !== 'courant' && v > 0) M.placeHolder(ST, key, acc.id);
  await saveState();
  if (v > (x.h.saved || 0) - (M.placedOf(ST, key) - v)) toast(`Attention : c’est plus que ce que « ${x.label} » contient (${euro(x.h.saved || 0)}).`);
  render(true);
}
async function noteBalanceAsk(acc) {
  const v = await askAmount(`Solde de ${acc.name}`, 'Le montant affiché dans l’app de ta banque aujourd’hui.', acc.notedAt ? ((acc.noted || 0) / 100).toLocaleString('fr-FR') : '', { zero: true });
  if (typeof v !== 'number') return false;
  M.noteBalance(ST, acc, v, today());
  await saveState(); render(true);
  return true;
}
S.livret = ({ id }) => {
  const acc = accById(id);
  if (!acc) return [backBar(prevLabel()), h('p', null, 'Livret supprimé.')];
  const cc = acc.kind === 'courant';
  const v = accView(acc);
  const pct = (c) => `${Math.round((c / Math.max(1, v.balance)) * 100)} %`;
  const dd = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
  const choices = M.holders(ST).filter((x) => x.env || (x.h.saved || 0) > 0);
  const pickHolder = (title, text, list) => ask(title, text, [...list.map((x) => ({ label: `${x.label} · ${euro(x.h.saved || 0)}`, value: x.key, kind: 'secondary' })), { label: 'Annuler', value: null, kind: 'link' }]);
  return [
    backBar(prevLabel()),
    ...title(acc.name, cc ? 'Ton compte de tous les jours : l’argent du mois (obligatoire et loisirs), et l’épargne que tu y laisses.' : 'À quoi sert chaque euro de ce livret. Tu choisis librement combien de chaque enveloppe est dessus.'),
    h('section', { class: 'card center' },
      donut(v, 168),
      h('p', { class: 'big' }, euro(v.balance)),
      h('p', { class: 'muted' }, acc.notedAt ? `Noté le ${dd(acc.notedAt)}${v.moved ? ` · ${v.moved > 0 ? '+' : '−'} ${euro(Math.abs(v.moved))} depuis (épargne suivie par l’app)` : ''}` : 'Solde pas encore noté'),
      h('button', { class: 'secondary', onclick: () => noteBalanceAsk(acc) }, 'Noter le solde de ma banque')),
    h('section', { class: 'card' }, h('h3', null, 'À quoi sert cet argent'),
      v.slices.length || v.gap > 0 ? h('ul', { class: 'list' },
        v.slices.map((x, i) => item(h('span', { class: 'row', style: 'gap:10px;justify-content:flex-start' }, h('span', { class: 'sw', style: `background:${sliceCol(i)}` }), x.label),
          x.month ? 'd’après « Il te reste », pour l’obligatoire et les loisirs' : `${pct(x.cents)} de ce compte · touche pour changer le montant`, euro(x.cents), x.month ? () => home() : () => editAlloc(acc, x.key))),
        v.gap > 0 ? item(h('span', { class: 'row', style: 'gap:10px;justify-content:flex-start' }, h('span', { class: 'sw', style: 'background:var(--line)' }), 'Sans but pour l’instant'), pct(v.gap), euro(v.gap)) : null)
        : h('p', { class: 'small' }, 'Aucune enveloppe sur ce compte pour l’instant.'),
      h('button', { class: 'link', onclick: async () => {
        const r = await pickHolder('Attribuer un montant', 'Choisis l’enveloppe, puis le montant qui est sur ce compte : librement, même si elle en demande plus.', choices);
        if (r) await editAlloc(acc, r);
      } }, '+ Attribuer un montant d’une enveloppe')),
    h('section', { class: 'card recon ' + v.status },
      h('h3', null, v.status === 'ok' ? 'Tout colle avec ta banque' : v.status === 'libre' ? (cc ? 'Plus d’argent que prévu' : 'De l’argent sans but') : (cc ? 'Moins d’argent que prévu' : 'Il manque de l’argent')),
      h('div', { class: 'recgrid' },
        h('span', null, 'Solde du compte'), h('span', { class: 'amt' }, euro(v.balance)),
        h('span', null, cc ? 'Attendu par l’app' : 'Attribué à tes enveloppes'), h('span', { class: 'amt' }, euro(v.assigned)),
        h('span', null, h('strong', null, v.status === 'ok' ? 'Écart' : v.gap > 0 ? (cc ? 'En plus' : 'Sans but') : 'Il manque')), h('strong', { class: 'amt' }, euro(Math.abs(v.gap)))),
      v.status === 'ok' ? h('p', { class: 'small' }, 'Chaque euro a un but. Note le solde de temps en temps (une fois par mois) pour vérifier que ça colle toujours.')
        : v.status === 'libre' ? [h('p', { class: 'small' }, cc ? 'Un salaire, un remboursement ou un virement pas encore noté dans l’app ? Ajoute-le. Sinon, donne un but à cet argent :' : 'Ça arrive quand tu as mis de l’argent ici sans le dire à l’app, ou avec les intérêts. Donne-lui un but :'),
          cc ? h('button', { class: 'secondary', onclick: () => go('ajout', { sens: 'in' }) }, 'Ajouter une entrée d’argent') : null,
          h('button', { onclick: async () => {
            const r = await pickHolder(`Ranger ${euro(v.gap)}`, 'Dans quelle enveloppe ? Elle augmente, le solde ne bouge pas.', choices.filter((x) => x.env));
            if (!r) return;
            M.adjustInAccount(ST, acc, r, v.gap); await saveState(); toast(`Rangé dans « ${holderName(r)} ».`); render(true);
          } }, `Ranger les ${euro(v.gap)} dans une enveloppe`)]
          : [h('p', { class: 'small' }, cc ? `L’app attend ${euro(v.assigned)} sur ce compte, il n’y a que ${euro(v.balance)}. Le plus souvent : un paiement pas encore noté dans l’app.` : `Tu as attribué ${euro(v.assigned)} à tes enveloppes, mais le compte n’a que ${euro(v.balance)}. Trois raisons possibles :`),
            cc ? h('button', { onclick: () => go('ajout', { sens: 'out' }) }, 'Ajouter un paiement oublié') : h('ol', { class: 'small reasons' },
              h('li', null, 'Tu as retiré de l’argent sans le noter dans l’app : dis de quelle enveloppe il est sorti.'),
              h('li', null, 'Tu as touché « C’est fait » pour l’épargne du mois mais le virement n’est pas encore parti : fais-le, puis note le nouveau solde.'),
              h('li', null, 'Le solde noté n’est plus à jour, ou un montant attribué est trop grand : corrige-le.')),
            v.slices.filter((x) => !x.month).length ? h('button', { class: cc ? 'secondary' : '', onclick: async () => {
              const r = await ask(`De quelle enveloppe sont sortis les ${euro(-v.gap)} ?`, 'Elle baisse, le solde du compte ne bouge pas.', [...v.slices.filter((x) => !x.month).map((x) => ({ label: `${x.label} · ${euro(x.cents)}`, value: x.key, kind: 'secondary' })), { label: 'Annuler', value: null, kind: 'link' }]);
              if (!r) return;
              const got = -M.adjustInAccount(ST, acc, r, v.gap);
              await saveState(); toast(got < -v.gap ? `${euro(got)} retirés : il manque encore ${euro(-v.gap - got)}.` : 'Corrigé. Tout colle.'); render(true);
            } }, 'J’ai retiré de l’argent d’une enveloppe') : null,
            h('button', { class: 'secondary', onclick: () => noteBalanceAsk(acc) }, 'Noter le solde à nouveau')]),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: async () => { const n = await askText('Nom du compte', acc.name); if (n) { acc.name = n.slice(0, 30); await saveState(); render(true); } } }, 'Renommer'),
      h('button', { class: 'link danger-link', onclick: async () => {
        if (!(await ask(`Retirer « ${acc.name} » ?`, 'Tes enveloppes gardent leur argent, il ne sera simplement plus placé sur ce compte.', [{ label: 'Retirer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
        for (const x of M.holders(ST)) if (x.h.account === acc.id) M.placeHolder(ST, x.key, null);
        ST.accounts = ST.accounts.filter((a) => a.id !== acc.id);
        await saveState(); back();
      } }, 'Retirer ce compte')),
  ];
};
S.livretNew = ({ with: preKey } = {}) => {
  const name = h('input', { id: 'ln', placeholder: 'Livret A, Livret Jeune, LDDS…', maxlength: '30', autocomplete: 'off' });
  let kind = 'livret';
  const cand = M.unplacedSavings(ST).filter((x) => x.cents > 0 || x.key === preKey);
  const boxes = cand.map((x) => h('label', { class: 'check' }, h('input', { type: 'checkbox', value: x.key, 'data-c': String(x.cents), checked: x.key === preKey }), h('span', null, `${x.label} · ${euro(x.cents)}`)));
  const candBox = cand.length ? h('section', { class: 'card' }, h('h3', null, 'Qu’y a-t-il dessus ?'), h('p', { class: 'small' }, 'Coche les enveloppes dont l’argent est ici. Tu pourras ensuite changer chaque montant librement.'), boxes) : null;
  const hasCC = (ST.accounts || []).some((a) => a.kind === 'courant');
  return [
    backBar(prevLabel()),
    ...title('Nouveau compte', 'Un livret d’épargne ou ton compte courant. Tu notes son solde de temps en temps, l’app te dit à quoi sert chaque euro.'),
    h('div', { class: 'chips' }, [...['Livret A', 'Livret Jeune', 'LDDS', 'LEP'].map((n) => [n, 'livret']), ...(hasCC ? [] : [['Compte courant', 'courant']])].map(([n, k]) => h('button', { class: 'chip', onclick: () => { name.value = n; kind = k; } }, n))),
    h('label', null, 'Nom', name),
    h('label', null, 'Solde aujourd’hui (€), lu dans l’app de ta banque', amountInput('lb', 0)),
    candBox,
    h('button', { onclick: async () => {
      if (!name.value.trim()) return toast('Donne un nom.');
      if (/courant/i.test(name.value) && !hasCC) kind = 'courant';
      const acc = { id: 'l-' + uid().slice(0, 8), name: name.value.trim(), kind, alloc: {} };
      ST.accounts = [...(ST.accounts || []), acc];
      for (const b of boxes) { const c = b.querySelector('input'); if (c.checked) { M.setAlloc(ST, acc, c.value, Number(c.dataset.c) || 0); if (kind !== 'courant') M.placeHolder(ST, c.value, acc.id); } }
      M.noteBalance(ST, acc, readAmount('lb') || 0, today());
      await saveState(); replace('livret', { id: acc.id });
    } }, 'Ajouter'),
  ];
};
S.potNew = () => {
  const name = h('input', { id: 'pn', placeholder: 'Imprévus, voyage, vélo…', maxlength: '30' });
  const monthlyBox = h('label', null, 'Combien par mois (€) ?', amountInput('pm', 0));
  const cb = h('input', { type: 'checkbox', id: 'psm' });
  const smoothChk = h('div', null, h('label', { class: 'check' }, cb, h('span', null, h('strong', null, 'Lisser sur l’année'))),
    h('p', { class: 'small' }, 'Le montant visé divisé en 12 : par exemple 1 200 € → 100 € par mois, qui apparaissent chaque mois dans l’épargne de l’arbre.'));
  cb.addEventListener('change', () => { monthlyBox.hidden = cb.checked; });
  return [
    backBar(prevLabel()),
    ...title('Nouvelle sous-catégorie d’épargne', 'Une enveloppe pour un but. Tu y mets un peu chaque mois, et tu payes avec quand il le faut.'),
    h('label', null, 'Pour quoi ?', name),
    h('label', null, 'Montant visé (€, facultatif)', amountInput('pt', 0)),
    smoothChk,
    monthlyBox,
    h('button', { onclick: async () => {
      if (!name.value.trim()) return toast('Donne un nom.');
      const smooth = smoothChk.querySelector('input').checked;
      if (smooth && !readAmount('pt')) return toast('Indique le montant visé pour le lisser.');
      ST.envelopes.push({ id: 'e-' + uid().slice(0, 8), kind: 'pot', name: cap(name.value.trim()), monthly: smooth ? 0 : readAmount('pm') || 0, target: readAmount('pt') || 0, saved: 0,
        ...(smooth ? { smooth: true, from: thisMonth(), to: M.addMonths(thisMonth(), 11) } : {}) });
      await saveState(); toast('Ajouté à ton épargne.'); back();
    } }, 'Créer'),
    h('button', { class: 'link', onclick: () => replace('projetNew') }, 'C’est un projet avec une date (permis, voiture…)'),
  ];
};
S.projetNew = () => {
  const name = h('input', { id: 'pn', placeholder: 'Vacances d’été, permis, voiture…', maxlength: '40' });
  const date = h('input', { id: 'pd', type: 'month', min: M.addMonths(thisMonth(), 1), value: M.addMonths(thisMonth(), 6) });
  const hint = h('p', { class: 'muted' });
  const upd = () => {
    const c = readAmount('pt'); const d = date.value;
    hint.textContent = c && d ? `Soit ${euro(M.projectMonthly({ target: c, saved: 0, date: d + '-01' }, thisMonth()))} par mois pour y arriver.` : '';
  };
  const amt = amountInput('pt', 0); amt.addEventListener('input', upd); date.addEventListener('input', upd);
  return [
    backBar(prevLabel()),
    ...title('Nouveau projet', 'Un but, un montant, une date : l’app calcule combien mettre de côté chaque mois.'),
    h('label', null, 'Pour quoi ?', name),
    h('label', null, 'Combien (€) ?', amt),
    h('label', null, 'Pour quand ?', date),
    hint,
    h('button', { onclick: async () => {
      const c = readAmount('pt');
      if (!name.value.trim() || !c || !date.value) return toast('Indique un nom, un montant et une date.');
      ST.envelopes.push({ id: 'p-' + uid().slice(0, 8), kind: 'projet', name: name.value.trim(), target: c, date: date.value + '-01', saved: 0 });
      await saveState(); toast('Projet créé.'); back();
    } }, 'Créer le projet'),
  ];
};

// =====================================================================
// Impôts
// =====================================================================
S.impots = () => {
  const ym = thisMonth();
  const tp = taxNow();
  const cur = tp.current[0];
  const prev = M.addMonths(ym, -1);
  const lastSlip = Object.keys(ST.payslips).sort().pop();
  const askMonth = lastSlip && lastSlip >= prev ? null : (ST.payslips[prev] ? ym : prev);
  return [
    backBar(prevLabel()),
    ...title('Impôts', 'Ton employeur prélève un [taux neutre]. Le reste se paiera en septembre de l’année suivante : on le prépare.'),
    !ST.profile.startMonth ? h('section', { class: 'todo' }, h('p', { class: 't' }, 'Depuis quel mois travailles-tu ?'), h('p', { class: 'small' }, 'Pour estimer ton revenu de l’année.'),
      h('input', { type: 'month', id: 'sm', value: ym, max: ym }),
      h('button', { class: 'strong inline', onclick: async () => { ST.profile.startMonth = $('sm').value || ym; await saveState(); render(true); } }, 'Valider')) : null,
    cur ? [
      h('section', { class: 'card' },
        h('p', { class: 'muted' }, 'Mets de côté ce mois-ci'),
        h('p', { class: 'big' }, euro(tp.monthly)),
        h('p', { class: 'muted' }, cur.solde <= 0 ? `Bonne nouvelle : pour ${cur.year}, ce qui est prélevé sur ta paie suffit${cur.solde < 0 ? `, et environ ${euro(-cur.solde)} devraient t’être rendus l’été ${cur.year + 1}` : ''}.`
          : tp.monthly > 0 ? `Avec ${euro(tp.monthly)} par mois jusqu’en août ${cur.year + 1}, tu auras de quoi payer le solde estimé.` : 'Le solde estimé est déjà mis de côté. Bravo !')),
      h('section', { class: 'card' },
        h('ul', { class: 'list' },
          item(`Impôt estimé sur ${cur.year}`, cur.months < cur.worked ? `d’après ${plural(cur.months, 'fiche de paie', 'fiches de paie')} sur ${cur.worked} mois` : null, cur.fromAvis ? '–' : euro(cur.est)),
          item('Prélevé sur ta paie', 'sur l’année, estimé', cur.fromAvis ? '–' : euro(cur.pasYear)),
          item(cur.spread ? `Reste à payer en sept.–déc. ${cur.year + 1}` : `Reste à payer en septembre ${cur.year + 1}`, cur.fromAvis ? 'd’après ton avis d’impôt' : null, euro(Math.max(0, cur.solde))),
          item('Déjà mis de côté', null, euro(cur.covered))),
        h('p', { class: 'small' }, `Estimation indicative (${C.TAX.label}, personne seule, abattement de 10 %, décote comprise), confirmée par ta déclaration au printemps. Le chiffre officiel reste celui du simulateur des impôts.`)),
    ] : h('section', { class: 'card' }, h('p', null, 'Pour estimer ton impôt, l’app a besoin de ta fiche de paie : deux chiffres par mois.')),
    askMonth ? h('section', { class: 'todo' },
      h('p', { class: 't' }, `Ta fiche de paie de ${M.monthName(askMonth)} est arrivée ?`),
      h('p', { class: 'small' }, rich('Deux chiffres suffisent : [net imposable] et impôt prélevé.')),
      h('button', { class: 'strong inline', onclick: () => go('fiche', { ym: askMonth }) }, 'Les saisir')) : null,
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('fiches') }, 'Mes fiches de paie'),
      h('button', { class: 'link', onclick: () => go('declarer') }, 'Déclarer mes revenus (avril–mai)'),
      cur ? h('button', { class: 'link', onclick: async () => {
        const c = await askAmount(`Ton avis d’impôt ${cur.year + 1} (revenus ${cur.year})`, 'Le montant « reste à payer » indiqué sur ton avis, reçu l’été.');
        if (c) { ST.tax.avis[cur.year] = c; await saveState(); render(true); }
      } }, 'J’ai reçu mon avis d’impôt') : null,
      cur && ym >= `${cur.year + 1}-09` ? h('button', { class: 'link', onclick: async () => {
        const e = M.env(ST, 'impots'); e.saved = Math.max(0, e.saved - Math.max(0, cur.solde));
        ST.tax.paid[cur.year] = true; await saveState(); toast('Solde payé. Bravo !'); render(true);
      } }, `Le solde ${cur.year} est payé`) : null),
  ];
};
S.fiche = ({ ym }) => {
  const p = ST.payslips[ym] || {};
  const month = h('input', { type: 'month', id: 'fm', value: ym, max: thisMonth() });
  return [
    backBar(prevLabel()),
    ...title('Ta fiche de paie', 'Deux chiffres, une fois par mois.'),
    h('label', null, 'Mois', month),
    h('label', null, h('span', null, rich('[net imposable] (€)')), amountInput('fn', p.net)),
    h('p', { class: 'small' }, 'Sur ta fiche : ligne « Net imposable » ou « Montant net imposable », souvent près du bas.'),
    h('label', null, 'Impôt prélevé à la source (€)', amountInput('fp', p.pas)),
    h('p', { class: 'small' }, 'Ligne « Impôt sur le revenu prélevé à la source ». Mets 0 s’il n’y en a pas.'),
    h('button', { onclick: async () => {
      const net = readAmount('fn'); const pasRaw = $('fp').value.trim();
      const pas = pasRaw === '' || pasRaw === '0' ? 0 : readAmount('fp');
      if (!net || pas === null) return toast('Indique les deux chiffres.');
      const m = month.value || ym;
      ST.payslips[m] = { net, pas };
      if (!ST.profile.startMonth || m < ST.profile.startMonth) ST.profile.startMonth = m;
      await saveState(); toast('Fiche de paie enregistrée.');
      if (nav.stack.some((s) => s.name === 'impots')) back(); else replace('impots');
    } }, 'Enregistrer'),
    p.net ? h('button', { class: 'danger', onclick: async () => { delete ST.payslips[ym]; await saveState(); back(); } }, 'Supprimer cette fiche') : null,
  ];
};
S.fiches = () => {
  const list = Object.entries(ST.payslips).sort((a, b) => b[0].localeCompare(a[0]));
  return [
    backBar(prevLabel()),
    ...title('Mes fiches de paie'),
    list.length ? h('section', { class: 'card' }, h('ul', { class: 'list' }, list.map(([m, p]) => item(cap(M.monthName(m, true)), `Impôt prélevé : ${euro(p.pas || 0, true)}`, euro(p.net, true), () => go('fiche', { ym: m })))))
      : h('p', { class: 'muted' }, 'Aucune pour l’instant.'),
    h('button', { onclick: () => go('fiche', { ym: M.addMonths(thisMonth(), -1) }) }, '+ Ajouter une fiche de paie'),
  ];
};
S.declarer = () => [
  backBar(prevLabel()),
  ...title('Déclarer tes revenus', 'Chaque année, en avril–mai, sur impots.gouv.fr. Environ 15 minutes.'),
  h('section', { class: 'card' }, h('ol', { class: 'steps' },
    h('li', null, 'Va sur impots.gouv.fr, espace « Particulier ». Si c’est ta toute première déclaration, choisis « Première déclaration en ligne » : on te demandera une pièce d’identité.'),
    h('li', null, 'Vérifie le salaire déjà rempli (case « Salaires ») : il doit correspondre à la somme de tes nets imposables de l’année. Corrige-le si besoin.'),
    h('li', null, 'Garde la déduction forfaitaire de 10 % pour frais (c’est automatique), sauf si un conseiller t’a dit autre chose.'),
    h('li', null, 'Valide. Ton nouveau taux de prélèvement s’applique sur ta paie à partir de septembre.'),
    h('li', null, 'L’été, tu reçois ton avis d’impôt. Entre son « reste à payer » dans l’écran Impôts : l’app ajuste ce qu’il faut mettre de côté.'))),
  h('p', { class: 'small' }, 'FinanceL ne se connecte pas à impots.gouv.fr et n’y envoie rien.'),
  h('button', { onclick: async () => { ST.snooze.declare = M.addDays(today(), 60); await saveState(); back(); } }, 'C’est fait'),
];

// =====================================================================
// Investir : leçons, coach, marchés, simulateur, profil, placements
// =====================================================================
let MARKETS = null;
async function loadMarkets() {
  const cached = await V.getMeta('markets');
  if (cached) MARKETS = cached;
  if (cached && cached.fetchedAt && daysSince(cached.fetchedAt) < 1) return;
  try {
    // Fichier public, le même pour tout le monde : la requête ne contient rien sur l'utilisateur.
    const r = await fetch('markets.json', { cache: 'no-cache', credentials: 'omit' });
    if (!r.ok) return;
    const data = await r.json();
    MARKETS = { ...data, fetchedAt: new Date().toISOString() };
    await V.setMeta('markets', MARKETS);
    if (current().name === 'investir') render(true);
  } catch { /* hors ligne : on garde la dernière version */ }
}
function livretTxt() {
  return MARKETS && MARKETS.livretA ? `${String(MARKETS.livretA).replace('.', ',')} % par an en ce moment` : 'environ 1,7 % par an fin 2026';
}
function marketCard() {
  const w = MARKETS && MARKETS.indices && MARKETS.indices.find((x) => x.id === 'world');
  const pct = (v) => `${v > 0 ? '+' : ''}${v.toLocaleString('fr-FR', { maximumFractionDigits: 1, minimumFractionDigits: 1 })} %`;
  return h('section', { class: 'card' },
    h('h3', null, 'Les marchés cette semaine'),
    w && typeof w.week === 'number'
      ? h('p', null, `Les grandes bourses mondiales : `, h('strong', { class: w.week >= 0 ? 'in' : '' }, pct(w.week)), `. ${Math.abs(w.week) >= 3 ? (w.week < 0 ? 'Une baisse comme ça arrive plusieurs fois par an.' : 'Une belle semaine, ça ne dure pas toujours.') : ''} Pour un placement sur 10 ans, rien à faire.`)
      : h('p', { class: 'muted' }, 'Les chiffres de la semaine ne sont pas encore arrivés. Ils se téléchargent quand tu as du réseau.'),
    MARKETS && MARKETS.indices ? h('ul', { class: 'list' }, MARKETS.indices.filter((x) => x.id !== 'world' && typeof x.week === 'number').map((x) => item(x.name, null, pct(x.week)))) : null,
    MARKETS && MARKETS.updated ? h('p', { class: 'small' }, `Mis à jour le ${new Date(MARKETS.updated).toLocaleDateString('fr-FR')}${MARKETS.livretA ? ` · livret A : ${String(MARKETS.livretA).replace('.', ',')} %` : ''}${typeof MARKETS.inflation === 'number' ? ` · inflation sur un an : ${MARKETS.inflation.toLocaleString('fr-FR')} %` : ''}`) : null,
    h('button', { class: 'link', onclick: () => sheet([h('h2', null, 'Pourquoi « rien à faire » ?'),
      h('p', null, 'Les bourses montent et descendent chaque semaine. Sur 10 ans ou plus, ces mouvements comptent peu : ce qui compte, c’est de verser régulièrement et de ne pas vendre dans la panique.'),
      h('p', { class: 'muted' }, 'Ces chiffres sont téléchargés depuis un fichier public, le même pour tout le monde. L’app n’envoie rien sur toi.'),
      h('button', { onclick: closeOverlay }, 'Compris')]) }, 'Pourquoi ?'));
}
S.investir = () => {
  loadMarkets();
  const ym = thisMonth();
  const td = today();
  if (!ST.invest.lessonStart) { ST.invest.lessonStart = td; saveState(); }
  const ls = M.lessonState(ST, td);
  const tips = M.coach(ST, OPS, ym, taxNow().monthly);
  const plan = M.savingsPlan(ST, OPS, ym, taxNow().monthly);
  const open = plan.cushionPct >= 100;
  const li = ls.next !== null ? ls.next : null;
  return [
    h('header', { class: 'top' }, h('h1', null, 'Investir')),
    h('p', { class: 'lead' }, 'Une leçon par semaine. Tu avances à ton rythme.'),
    li !== null ? h('section', { class: 'card' },
      h('p', { class: 'progress' }, `LEÇON ${li + 1} SUR 10 · 2 MINUTES`),
      h('h2', null, C.LESSONS[li].q),
      h('button', { class: 'strong inline', onclick: () => go('lecon', { i: li }) }, 'Lire la leçon'))
      : h('section', { class: 'card' }, h('p', { class: 'progress' }, `${ls.done} LEÇON${ls.done > 1 ? 'S' : ''} SUR 10 LUE${ls.done > 1 ? 'S' : ''}`),
        h('p', null, ls.done >= 10 ? 'Tu as fini le parcours. Bravo !' : 'La prochaine leçon arrive la semaine prochaine.')),
    h('section', { class: 'todo' }, h('p', { class: 'kicker' }, 'Ton coach'), h('p', { class: 't', style: 'font-weight:500' }, tips[0] || 'Tout est sur les rails. Continue comme ça.')),
    marketCard(),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('simu') }, 'Simuler : si je place 50 € par mois…'),
      h('button', { class: 'link', onclick: () => go(ST.invest.profile ? 'profilRes' : 'profil', { q: 0 }) }, ST.invest.profile ? `Mon profil : ${C.PROFILES[ST.invest.profile].name}` : 'Mon profil d’investisseur (6 questions)'),
      h('button', { class: 'link', onclick: () => go('placements') }, 'Mes placements'),
      h('button', { class: 'link', onclick: () => go('lecons') }, 'Toutes les leçons')),
    !open ? h('p', { class: 'small' }, 'L’espace investissement s’ouvre en entier quand ton coussin pour imprévus est plein. En attendant, lis les leçons et fais des simulations.') : null,
    h('p', { class: 'small' }, 'FinanceL explique et donne des repères généraux. Elle ne conseille jamais un produit précis : en France, c’est réservé aux conseillers agréés (CIF).'),
  ];
};
S.lecons = () => {
  const ls = M.lessonState(ST, today());
  return [
    backBar(prevLabel()),
    ...title('Les leçons', 'Une nouvelle chaque semaine.'),
    h('section', { class: 'card' }, h('ul', { class: 'list' }, C.LESSONS.map((l, i) => i < ls.unlocked
      ? item(`${i + 1}. ${l.title}`, ST.invest.lessonsDone.includes(i) ? 'Lue' : 'À lire', null, () => go('lecon', { i }))
      : item(`${i + 1}. ${l.title}`, 'Bientôt', null)))),
  ];
};
S.lecon = ({ i }) => {
  const l = C.LESSONS[i];
  return [
    backBar(prevLabel()),
    h('p', { class: 'progress' }, `LEÇON ${i + 1} SUR 10`),
    h('h1', null, l.q),
    h('section', { class: 'card' }, l.body.map((p) => h('p', null, rich(p.replace('{livretA}', livretTxt()))))),
    h('p', { class: 'keep' }, 'À retenir : ', l.keep),
    h('button', { onclick: async () => {
      if (!ST.invest.lessonsDone.includes(i)) ST.invest.lessonsDone.push(i);
      await saveState(); toast('Leçon terminée. La suivante arrive la semaine prochaine.'); back();
    } }, 'J’ai compris'),
  ];
};
S.simu = () => {
  const m = h('input', { id: 'sm', inputmode: 'decimal', value: '50', 'aria-label': 'Montant par mois' });
  const y = h('input', { id: 'sy', type: 'range', min: '1', max: '40', value: '10', 'aria-label': 'Durée en années' });
  const yl = h('strong');
  const out = h('ul', { class: 'list' });
  const paid = h('p', { class: 'muted' });
  const upd = () => {
    const c = parseAmount(m.value || '') || 0;
    const n = Number(y.value);
    yl.textContent = `${n} an${n > 1 ? 's' : ''}`;
    const res = C.SCENARIOS.map((s) => ({ s, r: M.simulate(c, n, s.rate) }));
    paid.textContent = `Tu auras versé ${euro(res[0].r.paid)}.`;
    out.replaceChildren(...res.map(({ s, r }) => item(s.name, `${Math.round(s.rate * 100)} % par an`, euro(r.value))));
  };
  m.addEventListener('input', upd); y.addEventListener('input', upd);
  setTimeout(upd);
  return [
    backBar(prevLabel()),
    ...title('Simuler', 'Si je place une somme chaque mois, combien j’aurai ?'),
    h('label', null, 'Chaque mois (€)', m),
    h('label', null, h('span', null, 'Pendant ', yl), y),
    h('section', { class: 'card' }, paid, out),
    h('p', { class: 'small' }, 'Trois hypothèses, sans garantie. Les performances passées ne disent pas l’avenir. ' + C.SCENARIOS.map((s) => `${s.name} : ${s.help}`).join(' ')),
  ];
};
S.profil = ({ q = 0, answers = [] }) => {
  const item2 = C.QUIZ[q];
  return [
    backBar('Investir', () => { nav.stack = nav.stack.filter((s) => s.name !== 'profil'); render(); }),
    h('p', { class: 'progress' }, `QUESTION ${q + 1} SUR ${C.QUIZ.length}`),
    h('h1', null, item2.q),
    h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, item2.a.map((a, i) => h('button', { class: 'secondary', onclick: async () => {
      const next = [...answers, i];
      if (q + 1 < C.QUIZ.length) return replace('profil', { q: q + 1, answers: next });
      ST.invest.answers = next; ST.invest.profile = C.profileFromAnswers(next);
      await saveState(); replace('profilRes', {});
    } }, a))),
  ];
};
S.profilRes = () => {
  const p = C.PROFILES[ST.invest.profile];
  return [
    backBar(prevLabel()),
    h('p', { class: 'progress' }, 'TON PROFIL'),
    h('h1', null, p.name),
    h('section', { class: 'card' }, h('p', null, p.text), bar(p.actions, 100, 'acc'), h('p', { class: 'small' }, `${p.actions} % actions diversifiées · ${100 - p.actions} % sans risque`)),
    h('p', { class: 'muted' }, rich('C’est une répartition générale par type de placement, pas un conseil sur un produit. Les actions diversifiées se trouvent par exemple dans un [ETF] monde, logé dans un [PEA] ou une [assurance-vie].')),
    h('button', { class: 'secondary', onclick: () => replace('profil', { q: 0 }) }, 'Refaire le questionnaire'),
  ];
};
S.placements = () => {
  const hs = ST.invest.holdings;
  const last = hs[hs.length - 1];
  const putIn = M.env(ST, 'invest').saved;
  return [
    backBar(prevLabel()),
    ...title('Mes placements', 'Note la valeur totale de tes placements quand tu veux (sur l’app de ta banque ou de ton assurance).'),
    last ? h('section', { class: 'card' },
      h('p', { class: 'muted' }, `Le ${new Date(last.date).toLocaleDateString('fr-FR')}`),
      h('p', { class: 'big' }, euro(last.cents)),
      putIn ? h('p', { class: last.cents >= putIn ? 'in' : '' }, `${last.cents >= putIn ? '+' : '−'} ${euro(Math.abs(last.cents - putIn))} par rapport à ce que tu as versé (${euro(putIn)}).`) : null)
      : h('p', { class: 'muted' }, 'Rien noté pour l’instant.'),
    h('button', { onclick: async () => {
      const c = await askAmount('Valeur de tes placements aujourd’hui', null);
      if (!c) return;
      hs.push({ date: today(), cents: c }); await saveState(); render(true);
    } }, 'Noter la valeur d’aujourd’hui'),
    hs.length > 1 ? h('section', { class: 'card' }, h('ul', { class: 'list' }, hs.slice().reverse().map((x) => item(new Date(x.date).toLocaleDateString('fr-FR'), null, euro(x.cents))))) : null,
  ];
};

// =====================================================================
// Première ouverture : un écran par question
// =====================================================================
S.onb = () => {
  const step = ST.profile.onboardStep || 0;
  const next = async (patch) => { if (patch) patch(); ST.profile.onboardStep = step + 1; await saveState(); render(); };
  const prog = step ? h('div', { class: 'onbprog' }, h('p', { class: 'progress' }, `ÉTAPE ${step} SUR 7`), h('div', { class: 'dots' }, [1, 2, 3, 4, 5, 6, 7].map((i) => h('span', { class: i <= step ? 'on' : '' })))) : null;
  const skip = (txt = 'Je le ferai plus tard') => h('button', { class: 'link', onclick: () => next() }, txt);
  if (step === 0) {
    return [prog, ...title('Bienvenue !', null),
      h('section', { class: 'card' }, h('p', null, 'On règle FinanceL en 7 petites étapes, une question à la fois. Environ 5 minutes.'),
        h('p', { class: 'muted' }, 'Tout reste sur ton iPhone. Tu pourras tout changer plus tard dans Réglages.')),
      h('button', { onclick: () => next() }, 'C’est parti')];
  }
  if (step === 1) {
    return [prog, ...title('Combien gagnes-tu par mois ?', 'Ton salaire net, celui qui arrive sur ton compte.'),
      amountInput('os', ST.profile.salary),
      h('button', { onclick: () => { const c = readAmount('os'); if (!c) return toast('Indique ton salaire.'); next(() => { ST.profile.salary = c; }); } }, 'Suivant')];
  }
  if (step === 2) {
    const m = h('input', { type: 'month', id: 'om', value: ST.profile.startMonth || thisMonth(), max: thisMonth() });
    return [prog, ...title('Depuis quel mois travailles-tu ?', 'C’est ta première année : ça sert à préparer tes impôts de l’an prochain.'), m,
      h('button', { onclick: () => next(() => { ST.profile.startMonth = m.value || thisMonth(); }) }, 'Suivant')];
  }
  if (step === 3) {
    const day = h('input', { id: 'old', type: 'number', min: '1', max: '31', inputmode: 'numeric', value: '5' });
    return [prog, ...title('Ton loyer', 'Combien, et quel jour du mois il part de ton compte.'),
      h('label', null, 'Montant (€)', amountInput('ol', 0)),
      h('label', null, 'Le … du mois', day),
      h('button', { onclick: () => {
        const c = readAmount('ol');
        if (!c) return toast('Indique le montant, ou touche « Je n’ai pas de loyer ».');
        next(() => {
          ST.recurrents.push({ id: uid(), label: 'Loyer', cents: c, day: Math.min(31, Math.max(1, Number(day.value) || 5)), cat: 'loyer', active: true, since: thisMonth() });
          M.catById(ST, 'loyer').quota = c;
        });
      } }, 'Suivant'),
      skip('Je n’ai pas de loyer')];
  }
  if (step === 4) {
    const others = ST.recurrents.filter((r) => r.cat !== 'loyer');
    return [prog, ...title('D’autres paiements fixes ?', 'Téléphone, internet, électricité, assurance, abonnements, transport… Chaque mois, même montant.'),
      others.length ? h('section', { class: 'card' }, h('ul', { class: 'list' }, others.map((r) => item(r.label, `le ${r.day}`, euro(r.cents))))) : null,
      h('button', { class: 'secondary', onclick: () => go('recEdit', {}) }, '+ Ajouter un paiement fixe'),
      h('button', { onclick: async () => { await applyRecurrents(); next(); } }, others.length ? 'C’est tout' : 'Je n’en ai pas d’autre')];
  }
  if (step === 5) {
    const list = ST.annuals || [];
    return [prog, ...title('Des factures qui te surprennent ?', 'Assurance ou taxe une fois par an, gaz et électricité tous les 2 mois plus chers en hiver… L’app les préparera un peu chaque mois.'),
      list.length ? h('section', { class: 'card' }, h('ul', { class: 'list' }, list.map((a) => item(a.name, cap(M.monthName(a.due)), euro(a.cents))))) : null,
      h('div', { class: 'chips' }, C.ANNUAL_SUGGESTIONS.slice(0, 4).map((n) => h('button', { class: 'chip', onclick: () => go('annuelEdit', { name: n }) }, '+ ' + n)),
        h('button', { class: 'chip', onclick: () => go('annuelEdit', { name: 'Gaz et électricité', variable: true }) }, '+ Gaz et électricité')),
      h('button', { class: 'secondary', onclick: () => go('annuelEdit', {}) }, '+ Ajouter une dépense annuelle'),
      h('button', { onclick: () => next(() => { ST.flags.annualIntro = true; }) }, list.length ? 'C’est tout' : 'Je n’en ai pas')];
  }
  if (step === 6) {
    return [prog, ...title('Tes paiements Apple Pay', 'Deux raccourcis notent le montant et la date de tes paiements, rien d’autre. À installer une fois.'),
      h('section', { class: 'card' }, h('ol', { class: 'steps' },
        h('li', null, 'En magasin : une automatisation note chaque paiement Apple Pay.'),
        h('li', null, 'En ligne : le bouton Action ouvre «\u00a0FinanceL éclair\u00a0», tu tapes le montant.'),
        h('li', null, 'Dans FinanceL : « Récupérer mes paiements Apple Pay », puis tu les classes d’un toucher.'))),
      h('a', { class: 'btn', href: 'guide.html' }, 'Ouvrir le pas-à-pas'),
      skip('C’est fait, ou je le ferai plus tard')];
  }
  // étape 7 : la répartition, en arbre
  const split = M.proposeSplit(ST, OPS, thisMonth(), 0);
  return [prog, ...title('Ta répartition', 'Voici comment l’app propose de partager ton salaire chaque mois. Touche une branche pour savoir à quoi elle sert.'),
    h('section', { class: 'card tree-card' }, sankey(previewTree(split, thisMonth(), 0), { onNode: explainNode })),
    h('section', { class: 'card' }, h('ul', { class: 'list' },
      item('Obligatoire', 'loyer, énergie, courses…', euro(split.oblig)),
      split.annual ? item('Dépenses annuelles', 'préparées chaque mois', euro(split.annual)) : null,
      item('Épargne', 'coussin, imprévus, voyage', euro(split.savings)),
      item('Loisirs', 'shopping, restos, sorties…', euro(split.loisirs)))),
    h('p', { class: 'small' }, 'Point de départ : la règle 50/30/20. Elle s’ajustera à tes vraies dépenses après 2 mois.'),
    h('button', { onclick: async () => {
      M.applySplit(ST, split, thisMonth());
      ST.profile.onboarded = true;
      ST.invest.lessonStart = today();
      ST.week.lastCheck = today();
      ST.backup.last = ST.backup.last || null;
      await saveState();
      nav.stack = []; nav.tab = 'home';
      toast('Tout est prêt !');
      render();
    } }, 'C’est bon'),
    h('button', { class: 'link', onclick: async () => { ST.profile.onboarded = true; await saveState(); nav.stack = [{ name: 'cats', params: {} }]; render(); } }, 'Je préfère régler les montants moi-même')];
};

// =====================================================================
// Réglages
// =====================================================================
S.reglages = () => [
  backBar(prevLabel()),
  ...title('Réglages'),
  h('section', { class: 'card', style: 'padding-top:6px;padding-bottom:6px' }, h('ul', { class: 'list' },
    item('Mon salaire et ma répartition', ST.profile.salary ? euro(ST.profile.salary) + ' par mois' : null, null, () => go('repartition')),
    item('Mes catégories', null, null, () => go('cats')),
    item('Mes paiements récurrents', null, null, () => go('recurrents')),
    item('Mes dépenses annuelles', null, null, () => { nav.tab = 'annuel'; nav.stack = []; render(); }),
    item('L’arbre de mon argent', null, null, () => go('arbre')),
    item('Mes paiements', null, null, () => go('paiements')),
    item('Mes deux comptes', null, null, () => go('comptes')),
    item('Avances et prêts', null, null, () => go('attente')),
    item('Mes fiches de paie', null, null, () => go('fiches')))),
  h('section', { class: 'card', style: 'padding-top:6px;padding-bottom:6px' }, h('ul', { class: 'list' },
    item('Sauvegarde', ST.backup.last ? 'Dernière : ' + new Date(ST.backup.last).toLocaleDateString('fr-FR') : 'Jamais faite', null, () => go('sauvegarde')),
    item('Face ID et code de secours', null, null, () => go('securite')),
    item('Raccourcis Apple Pay', null, null, () => { location.href = 'guide.html'; }),
    item('Stockage et bilan technique', null, null, () => go('bilan')),
    item('Confidentialité', null, null, () => go('confidentialite')))),
  h('button', { class: 'secondary', onclick: doLock }, 'Verrouiller'),
  h('button', { class: 'danger', onclick: wipe }, 'Tout effacer'),
  h('p', { class: 'small', style: 'text-align:center' }, `FinanceL ${APP_VERSION}`),
];
S.comptes = () => [
  backBar(prevLabel()),
  ...title('Mes deux comptes', 'Une seule vue pour les deux.'),
  h('section', { class: 'card' },
    h('p', null, 'L’app ne sait pas de quel compte vient un paiement, et n’a besoin d’aucun numéro de compte. Ton budget est commun à tes deux comptes.'),
    h('p', null, 'Quand tu vires de l’argent de l’un à l’autre, ce n’est ni une dépense ni un revenu : classe la sortie « C’est un virement entre mes comptes ». Si tu ajoutes l’entrée correspondante, l’app te propose de l’associer.'),
    h('p', { class: 'muted' }, 'Au point de la semaine, compare avec l’app de chacune de tes deux banques.')),
];
S.confidentialite = () => [
  backBar(prevLabel()),
  ...title('Confidentialité'),
  h('section', { class: 'card' },
    h('p', null, 'Tes données restent sur cet iPhone, chiffrées (AES-GCM 256 bits). Face ID déverrouille la clé.'),
    h('p', null, 'L’app ne garde que des montants, des dates, tes catégories et les mots que tu écris. Jamais le nom d’un commerçant, d’une banque ou un numéro de compte.'),
    h('p', null, 'Aucun serveur, aucun compte, aucune statistique, aucune IA. Le seul téléchargement est un fichier public de nouvelles des marchés, le même pour tout le monde.'),
    h('p', { class: 'muted' }, 'Le code de l’app est public et vérifiable sur GitHub (footballedgeco/financel).')),
];
S.sauvegarde = () => [
  backBar(prevLabel()),
  ...title('Sauvegarde', 'Un fichier chiffré, illisible sans ton code de secours. Range-le dans Fichiers (iCloud Drive).'),
  h('section', { class: 'card' },
    h('p', { class: 'muted' }, ST.backup.last ? `Dernière sauvegarde : ${new Date(ST.backup.last).toLocaleDateString('fr-FR')}.` : 'Jamais sauvegardé.'),
    h('button', { onclick: doBackup }, 'Sauvegarder maintenant')),
  h('section', { class: 'card' }, h('h3', null, 'Avant chaque mise à jour'),
    h('p', { class: 'muted' }, 'FinanceL fait seule une sauvegarde de tes données juste avant de les adapter à une nouvelle version. Elle reste sur l’iPhone.'),
    h('button', { class: 'secondary', onclick: exportPreUpdate }, 'Exporter la sauvegarde d’avant mise à jour')),
  h('p', { class: 'small' }, 'Pour restaurer : sur un iPhone neuf (ou après « Tout effacer »), ouvre FinanceL et touche « J’ai une sauvegarde à restaurer ». Il faut le fichier et les 6 mots.'),
];
async function shareFile(obj, name) {
  const file = new File([JSON.stringify(obj)], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file] });
  } else {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  }
}
async function doBackup() {
  try {
    await saveState();
    await shareFile(await V.makeBackup(), `FinanceL-sauvegarde-${today()}.json`);
    ST.backup.last = new Date().toISOString();
    await saveState();
    await bumpStats({ lastBackup: ST.backup.last });
    toast('Sauvegarde prête. Choisis « Enregistrer dans Fichiers ».');
    render(true);
  } catch (e) {
    if (e.name !== 'AbortError') toast('Sauvegarde impossible : ' + (e.message || e));
  }
}
async function exportPreUpdate() {
  const snap = await V.getMeta('preUpdate');
  if (!snap) return toast('Aucune mise à jour n’a encore eu lieu.');
  try {
    await shareFile(snap.file, `FinanceL-avant-${snap.to}-${snap.at.slice(0, 10)}.json`);
    if (ST.updateNotice) { delete ST.updateNotice; await saveState(); }
    toast('Choisis « Enregistrer dans Fichiers ».');
    render(true);
  } catch (e) {
    if (e.name !== 'AbortError') toast('Export impossible : ' + (e.message || e));
  }
}
S.securite = () => [
  backBar(prevLabel()),
  ...title('Face ID et code de secours'),
  h('section', { class: 'card' }, h('h3', null, 'Code de secours'),
    h('p', { class: 'muted' }, 'Tes 6 mots ouvrent l’app et tes sauvegardes si Face ID ne marche plus. Perdus ? Crée-en de nouveaux (les anciennes sauvegardes garderont les anciens mots).'),
    h('button', { class: 'secondary', onclick: async () => {
      if (!(await ask('Nouveau code de secours ?', 'Les anciens mots ne marcheront plus pour ouvrir l’app. Fais une nouvelle sauvegarde juste après.', [{ label: 'Créer 6 nouveaux mots', value: true }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
      const words = V.newRecoveryCode();
      await V.rewrapCode(words);
      sheet([h('h2', null, 'Tes 6 nouveaux mots'), h('p', null, 'Note-les sur papier.'), h('ol', { class: 'words' }, words.map((w) => h('li', null, w))),
        h('button', { onclick: () => { closeOverlay(); doBackup(); } }, 'Je les ai notés : sauvegarder')]);
    } }, 'Créer un nouveau code de secours')),
  h('section', { class: 'card' }, h('h3', null, 'Face ID'),
    h('p', { class: 'muted' }, 'Si Face ID ne déverrouille plus l’app, recrée la clé.'),
    h('button', { class: 'secondary', onclick: async () => {
      try { const pk = await V.createPasskey(); await V.rewrapPasskey(pk); toast('Face ID est prêt.'); } catch (e) { toast('Face ID n’a pas abouti : ' + (e.name || e.message)); }
    } }, 'Recréer la clé Face ID')),
];
S.bilan = () => {
  const box = h('ul', { class: 'checks' });
  (async () => {
    const s = await stats();
    const v = await V.getMeta('vault');
    const canary = await V.readCanary();
    const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
    const items = [
      [isStandalone() ? 'ok' : 'warn', isStandalone() ? 'Ouverte depuis l’écran d’accueil' : 'Ouverte dans le navigateur, pas depuis l’icône'],
      [v && v.wrapPrf ? 'ok' : 'bad', v && v.wrapPrf ? 'Face ID déverrouille la clé de chiffrement' : 'Face ID non disponible pour le chiffrement'],
      [canary && !canary.broken ? 'ok' : 'bad', `Données intactes depuis ${v ? daysSince(v.createdAt) : 0} jour(s)`],
      [persisted ? 'ok' : 'warn', persisted ? 'Stockage persistant accordé par iOS' : 'Stockage persistant non accordé (sauvegarde chaque semaine)'],
      ['wait', `${s.opens || 0} ouvertures · ${M.live(OPS).length} opérations · version ${APP_VERSION}`],
    ];
    box.replaceChildren(...items.map(([k, t]) => h('li', null, h('span', { class: 'dot ' + k, 'aria-hidden': 'true' }, k === 'ok' ? '✓' : k === 'bad' ? '✕' : k === 'warn' ? '!' : '·'), h('span', null, t))));
  })();
  return [
    backBar(prevLabel()),
    ...title('Stockage et bilan'),
    h('section', { class: 'card' }, box),
    h('button', { class: 'secondary', onclick: copyDiag }, 'Copier le bilan technique'),
    h('p', { class: 'small' }, 'Le bilan ne contient ni montant ni date : seulement des oui / non et des nombres, pour aider en cas de problème.'),
  ];
};
async function copyDiag() {
  const s = await stats();
  const v = await V.getMeta('vault');
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
  const live = M.live(OPS);
  const lines = [
    `FinanceL ${APP_VERSION} · bilan du ${new Date().toLocaleString('fr-FR')}`,
    `iOS : ${iosVersion() || 'inconnu'} · écran d’accueil : ${isStandalone() ? 'oui' : 'non'}`,
    `Face ID (PRF) : ${v && v.wrapPrf ? 'oui' : 'non'} · déverrouillages : ${s.faceIdUnlocks || 0}${s.faceIdError ? ' · dernière erreur : ' + s.faceIdError : ''}`,
    `Stockage persistant : ${persisted === null ? 'inconnu' : persisted ? 'oui' : 'non'} · données depuis ${v ? daysSince(v.createdAt) : 0} j · ouvertures : ${s.opens || 0}`,
    `Opérations : ${live.length} (magasin ${live.filter((o) => o.origin === 'raccourci').length}, éclair ${live.filter((o) => o.origin === 'eclair').length}, main ${live.filter((o) => o.origin === 'manuel').length}, récurrent ${live.filter((o) => o.origin === 'recurrent').length}, à classer ${M.unclassified(OPS).length})`,
    `Récupérations : ${s.imports || 0}` + (ST.lastImport ? ` · dernière : ${ST.lastImport.lines} lignes, ${ST.lastImport.added} nouvelles, ${ST.lastImport.rejected} refusées` : ''),
    `Catégories : ${ST.cats.length} · récurrents : ${ST.recurrents.length} · enveloppes : ${ST.envelopes.length} · fiches de paie : ${Object.keys(ST.payslips).length}`,
  ].join('\n');
  try { await navigator.clipboard.writeText(lines); toast('Bilan copié.'); } catch { prompt('Copie ce bilan :', lines); }
}
async function wipe() {
  if (!(await ask('Tout effacer ?', 'Les paiements, réglages et la clé de chiffrement seront supprimés de cet iPhone.', [{ label: 'Tout effacer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
  if (!(await ask('Vraiment ?', 'Sans sauvegarde et code de secours, rien ne pourra être récupéré.', [{ label: 'Oui, tout effacer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
  V.lock();
  OPS = []; ST = null;
  await V.wipeAll();
  location.reload();
}

// =====================================================================
// Arbre de l'argent : schéma en flux (salaire → grandes parts → postes)
// =====================================================================
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c]));
const shortName = (s, n = 22) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const partColor = (id) => `var(--f-${(C.PARTS[id] || C.PARTS.marge).color})`;
function treeNow() { return M.moneyTree(ST, OPS, thisMonth(), taxNow().monthly); }

/** Dessine l'arbre. compact : seulement salaire → parts (carte de l'accueil). onNode(node, part) au toucher. */
function sankey(tree, { compact = false, onNode } = {}) {
  const W = 360;
  const total = tree.total || 1;
  const parts = tree.parts;
  const ribbon = (xa, a0, a1, xb, b0, b1) => {
    const xm = (xa + xb) / 2;
    return `M${xa} ${a0}C${xm} ${a0} ${xm} ${b0} ${xb} ${b0}L${xb} ${b1}C${xm} ${b1} ${xm} ${a1} ${xa} ${a1}Z`;
  };
  const pill = (x, y, lines, anchor, size) => {
    const w = Math.max(...lines.map((l) => l.t.length)) * size * 0.56 + 12;
    const hgt = lines.length * (size + 3) + 6;
    const rx = anchor === 'end' ? x - w + 6 : x - 6;
    const texts = lines.map((l, i) => `<text x="${x}" y="${y - hgt / 2 + 3 + (i + 1) * (size + 3) - 3}" text-anchor="${anchor}" font-size="${size}" font-weight="${l.b ? 700 : 500}" fill="var(--ink)">${esc(l.t)}</text>`).join('');
    return `<rect x="${rx}" y="${y - hgt / 2}" width="${w}" height="${hgt}" rx="7" fill="var(--card)" fill-opacity=".88"/>${texts}`;
  };
  let svg = '';
  let H;
  if (compact) {
    const gap = 6, minH = 16;
    H = Math.max(150, parts.length * (minH + gap));
    const k = (H - gap * (parts.length - 1)) / total;
    let y = 0;
    const x0 = 0, w0 = 16, x1 = W - 10;
    svg += `<rect x="${x0}" y="0" width="${w0}" height="${H}" rx="5" fill="${partColor('salaire')}"/>`;
    let ys = 0;
    for (const p of parts) {
      const ph = Math.max(minH, p.cents * k);
      const sh = (p.cents / total) * H;
      svg += `<path class="rib" d="${ribbon(x0 + w0, ys, ys + sh, x1, y, y + ph)}" fill="${partColor(p.id)}" fill-opacity=".38"/>`;
      svg += `<g data-node="${p.id}"><rect x="${x1}" y="${y}" width="10" height="${ph}" rx="4" fill="${partColor(p.id)}"/>${pill(x1 - 8, y + ph / 2, [{ t: `${p.label} · ${euro(p.cents)}` }], 'end', 11.5)}</g>`;
      ys += sh; y += ph + gap;
    }
    H = Math.max(H, y - gap);
  } else {
    const leaves = parts.flatMap((p) => p.children.map((c) => ({ ...c, part: p.id })));
    const gapL = 5, gapG = 12, minL = 20, minP = 34;
    const target = Math.max(380, leaves.length * (minL + gapL) + parts.length * gapG);
    const kL = (target - gapL * leaves.length - gapG * parts.length) / total;
    const x0 = 0, w0 = 24, x1 = 168, w1 = 10, x2 = W - 10;
    // postes
    let y = 0;
    const pos = {};
    for (const p of parts) {
      pos[p.id] = { l0: y };
      for (const c of p.children) {
        const lh = Math.max(minL, c.cents * kL);
        c.y0 = y; c.y1 = y + lh; y += lh + gapL;
      }
      pos[p.id].l1 = y - gapL; y += gapG;
    }
    H = y - gapG;
    // grandes parts : centrées sur leurs postes, sans se chevaucher
    const kP = (H - gapG * (parts.length - 1)) / total;
    let floor = 0;
    for (const p of parts) {
      const ph = Math.max(minP, p.cents * kP);
      const mid = (pos[p.id].l0 + pos[p.id].l1) / 2;
      p.y0 = Math.max(floor, mid - ph / 2); p.y1 = p.y0 + ph; floor = p.y1 + 8;
    }
    if (floor - 8 > H) H = floor - 8;
    // salaire → parts
    svg += `<rect x="${x0}" y="0" width="${w0}" height="${H}" rx="7" fill="${partColor('salaire')}"/>`;
    svg += `<g data-node="salaire"><rect x="${x0}" y="0" width="${w0}" height="${H}" fill="transparent"/><text transform="translate(${x0 + w0 / 2 + 4.5} ${H / 2}) rotate(-90)" text-anchor="middle" font-size="12.5" font-weight="700" fill="#fff">Salaire · ${esc(euro(tree.salary))}</text></g>`;
    let ys = 0;
    for (const p of parts) {
      const sh = (p.cents / total) * H;
      svg += `<path class="rib" d="${ribbon(x0 + w0, ys, ys + sh, x1, p.y0, p.y1)}" fill="${partColor(p.id)}" fill-opacity=".32"/>`;
      ys += sh;
      // parts → postes
      let yp = p.y0;
      for (const c of p.children) {
        const sh2 = p.cents ? (c.cents / p.cents) * (p.y1 - p.y0) : 0;
        svg += `<path class="rib" d="${ribbon(x1 + w1, yp, yp + sh2, x2, c.y0, c.y1)}" fill="${partColor(p.id)}" fill-opacity=".22"/>`;
        yp += sh2;
      }
    }
    for (const p of parts) {
      for (const c of p.children) {
        svg += `<g data-node="${esc(c.id)}" data-part="${p.id}"><rect x="${x2}" y="${c.y0}" width="10" height="${c.y1 - c.y0}" rx="4" fill="${partColor(p.id)}"/>${pill(x2 - 8, (c.y0 + c.y1) / 2, [{ t: `${shortName(c.label)} · ${euro(c.cents)}` }], 'end', 11)}</g>`;
      }
      svg += `<g data-node="${p.id}"><rect x="${x1}" y="${p.y0}" width="${w1}" height="${p.y1 - p.y0}" rx="4" fill="${partColor(p.id)}"/>${pill(x1 - 8, (p.y0 + p.y1) / 2, [{ t: p.label, b: true }, { t: euro(p.cents) }], 'end', 11)}</g>`;
    }
  }
  const box = h('div', { class: 'sankey' + (compact ? ' compact' : '') });
  box.innerHTML = `<svg viewBox="-2 -2 ${W + 4} ${H + 4}" width="100%" role="img" aria-label="Répartition de ton salaire" font-family="inherit">${svg}</svg>`;
  if (onNode) {
    box.addEventListener('click', (e) => {
      const g = e.target.closest('[data-node]');
      if (!g) return onNode(null);
      const id = g.getAttribute('data-node');
      const part = parts.find((p) => p.id === id);
      if (part) return onNode(part, part);
      const owner = parts.find((p) => p.id === g.getAttribute('data-part'));
      if (id === 'salaire') return onNode({ id: 'salaire', label: 'Salaire', cents: tree.salary }, null);
      return onNode(owner && owner.children.find((c) => c.id === id), owner);
    });
  }
  return box;
}
/** Explication d'une branche touchée, avec où aller pour la régler. */
function explainNode(node, part) {
  if (!node) return;
  const pid = part ? part.id : node.id;
  const info = C.PARTS[pid] || C.PARTS.marge;
  const tab = (t) => () => { closeOverlay(); nav.tab = t; nav.stack = []; render(); };
  const to = (name, params) => () => { closeOverlay(); go(name, params); };
  let act = null;
  if (node.cat) act = ['Voir cette catégorie', to('cat', { id: node.cat })];
  else if (node.annual) act = ['Voir cette dépense', to('annuelEdit', { id: node.annual })];
  else if (node.env === 'impots' || pid === 'impots') act = ['Voir mes impôts', to('impots')];
  else if (node.env) act = ['Voir cette enveloppe', to('env', { id: node.env })];
  else if (pid === 'epargne') act = ['Mon épargne', tab('epargne')];
  else if (pid === 'loisirs' || pid === 'oblig') act = ['Voir le budget', tab('budget')];
  else if (pid === 'salaire') act = ['Changer mon salaire', to('repartition')];
  const pct = treeNow().total ? Math.round((node.cents / treeNow().total) * 100) : 0;
  sheet([
    h('p', { class: 'kicker', style: `color:${partColor(pid)}` }, part && part.id !== node.id ? part.label : pid === 'salaire' ? 'Ce qui entre' : 'Une part de ton salaire'),
    h('h2', null, node.label),
    h('p', { class: 'big' }, euro(node.cents)),
    pid !== 'salaire' ? h('p', { class: 'muted' }, `${pct} % de ton salaire, chaque mois.`) : null,
    h('p', null, info.text),
    node.annual && node.cat ? h('p', { class: 'small' }, `Dont ${euro(node.annual)} pour tes dépenses annuelles rangées ici (${M.activeAnnuals(ST).filter((a) => a.repeat !== 'variable' && M.annualCat(ST, a) === node.cat).map((a) => a.name).join(', ') || 'réserve du mois'}).`) : null,
    act ? h('button', { onclick: act[1] }, act[0]) : null,
    h('button', { class: 'link', onclick: () => closeOverlay() }, 'Fermer'),
  ]);
}
S.arbre = () => {
  const tree = treeNow();
  const ready = tree.salary > 0 && tree.parts.length;
  return [
    backBar(prevLabel()),
    ...title('L’arbre de ton argent', 'Ce qui entre à gauche, où ça va à droite. Touche une branche pour savoir à quoi elle sert.'),
    ready ? h('section', { class: 'card tree-card' }, sankey(tree, { onNode: explainNode })) : h('section', { class: 'card' }, h('p', null, 'Indique ton salaire et valide ta répartition : ton arbre apparaîtra ici.'), h('button', { onclick: () => go('repartition') }, 'Ma répartition')),
    ready ? h('section', { class: 'legend' }, tree.parts.map((p) => h('button', { class: 'leg', onclick: () => explainNode(p, p) },
      h('span', { class: 'sw', style: `background:${partColor(p.id)}` }), h('span', null, p.label), h('span', { class: 'amt' }, euro(p.cents))))) : null,
    ready && tree.deficit > 0 ? h('section', { class: 'todo' }, h('p', { class: 't' }, `Ce qui est prévu dépasse ton salaire de ${euro(tree.deficit)}, et l’épargne du mois est à zéro.`), h('button', { class: 'strong inline', onclick: () => go('manque') }, 'Où le prendre ?')) : null,
    h('p', { class: 'small' }, 'Les montants sont ceux prévus pour le mois. Ce qui reste après les dépenses va dans l’épargne : pas de marge perdue.'),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('repartition') }, 'Changer ma répartition'),
      h('button', { class: 'link', onclick: () => go('ajout', { sens: 'in' }) }, '+ Ajouter une entrée d’argent')),
  ];
};

// =====================================================================
// Dépenses annuelles
// =====================================================================
const annualById = (id) => (ST.annuals || []).find((a) => a.id === id);
function dueText(a, ym = thisMonth()) {
  const n = M.monthsBetween(ym, a.due);
  const when = (a.repeat === 'mois' ? `Tous les ${M.periodOf(a)} mois · ` : '') + cap(M.monthName(a.due, a.due.slice(0, 4) !== ym.slice(0, 4)));
  if (n < 0) return `${when} · en retard`;
  if (n === 0) return `${when} · ce mois-ci`;
  return `${when} · dans ${plural(n, 'mois', 'mois')}`;
}
function levelBadge(level) {
  const L = C.LEVELS[level];
  return h('span', { class: 'badge ' + L.kind }, L.name);
}
/** Si un paiement de type dépense annuelle est reclassé ailleurs : la cagnotte et l'échéance reviennent. */
function releaseAnnual(op) {
  if (op.kind === 'epargne') return M.unpayFromEnvelope(M.env(ST, op.envId), op, ST);
  if (op.kind !== 'annuel') return;
  M.unpayAnnual(annualById(op.annualId), op);
}
/** Les enveloppes d'épargne dans lesquelles on peut piocher pour payer (pas les impôts). */
const spendableEnvs = () => ST.envelopes.filter((e) => e.kind !== 'impots');
S.potPick = ({ id }) => {
  const op = OPS.find((o) => o.id === id);
  if (!op) return [backBar(prevLabel()), h('p', null, 'Paiement introuvable.')];
  return [
    backBar(prevLabel()),
    ...title('Payé avec quelle épargne ?', `${euro(op.cents, true)} le ${longDate(op.date)}. Il sortira de ton épargne, pas de ton budget du mois.`),
    h('section', { class: 'card' }, h('ul', { class: 'list' }, spendableEnvs().map((e) => item(e.name, e.saved >= op.cents ? `${euro(e.saved)} de côté` : `seulement ${euro(e.saved || 0)} de côté`, null, async () => {
      const wasNew = !op.cat && !['annuel', 'epargne'].includes(op.kind);
      releaseAnnual(op);
      const short = Math.max(0, op.cents - (e.saved || 0));
      M.payFromEnvelope(e, op, ST);
      await saveOps([op]); await saveState();
      toast(short ? `Pris sur ${e.name}. Il manquait ${euro(short, true)} : pense à le remettre de côté.` : `Payé avec ${e.name}. Ton budget n’est pas touché.`);
      afterClassify(wasNew);
    })))),
    h('p', { class: 'small' }, 'Tu as fait le virement depuis ton livret ? C’est exactement ça : l’app retire le montant de cette enveloppe.'),
  ];
};
async function payAnnualOp(op, a) {
  releaseAnnual(op);
  const r = M.payAnnual(a, op);
  if (r.fromPot) M.holderMoved(ST, 'ann:' + a.id, -r.fromPot);
  await saveOps([op]); await saveState();
  toast(r.overflow === 0 ? `${a.name} payée par sa cagnotte. Rien ne bouge dans ton budget.`
    : r.fromPot > 0 ? `${a.name} payée : ${euro(r.fromPot, true)} pris sur sa cagnotte, ${euro(r.overflow, true)} sur ton mois.`
      : `${a.name} payée : sa cagnotte était vide, ${euro(r.overflow, true)} pris sur ton mois.`);
  afterClassify(true);
}
function monthStrip(ym) {
  const months = Array.from({ length: 12 }, (_, i) => M.addMonths(ym, i));
  const list = M.activeAnnuals(ST);
  const sched = list.flatMap((a) => M.schedule(a, ym, 12));
  const by = (m) => sched.filter((b) => b.ym === m);
  const max = Math.max(1, ...months.map((m) => by(m).reduce((s, a) => s + a.cents, 0)));
  return h('div', { class: 'strip', role: 'list', 'aria-label': 'Les 12 prochains mois' }, months.map((m) => {
    const items = by(m);
    const sum = items.reduce((s, a) => s + a.cents, 0);
    return h('div', { class: 'mo' + (m === ym ? ' now' : ''), role: 'listitem', 'aria-label': `${M.monthName(m)} : ${sum ? euro(sum) : 'rien'}` },
      h('span', { class: 'amtmini' }, sum ? String(Math.round(sum / 100)) : ''),
      h('span', { class: 'col' }, h('span', { class: 'fill', style: `height:${sum ? Math.max(10, (sum / max) * 100) : 0}%` })),
      h('span', { class: 'mname' }, M.monthName(m).slice(0, 3)));
  }));
}
S.annuel = () => {
  const ym = thisMonth();
  const p = M.annualPlan(ST, ym, ST.plan.annual === undefined ? Infinity : ST.plan.annual);
  const mo = ST.months[ym] || {};
  const cap100 = ST.plan.annual || 0;
  return [
    h('header', { class: 'top' }, h('div', null, h('p', { class: 'date' }, 'À prévoir'), h('h1', null, 'Dépenses annuelles'))),
    h('p', { class: 'lead' }, rich('Assurance et taxe une fois par an : l’app les prépare un peu chaque mois. Gaz et électricité : lissés, la moyenne de tes 12 derniers mois chaque mois.')),
    p.list.length ? [
      p.list.every((a) => a.repeat === 'variable') ? null : h('section', { class: 'card hero-soft' },
        h('p', { class: 'muted' }, mo.saved ? 'Ce mois-ci, tu as mis de côté pour elles' : 'Ce mois-ci, mets de côté pour elles'),
        h('p', { class: 'big' }, euro(mo.saved ? (mo.savedParts || []).filter((x) => x.annual).reduce((s, x) => s + x.cents, 0) : p.total)),
        p.parts.length && !mo.saved ? h('ul', { class: 'list' }, p.parts.map((x) => { const a = annualById(x.id); return item(a.name, dueText(a), euro(x.cents)); })) : null,
        p.short.length && cap100 < p.need ? h('p', { class: 'small' }, `Ta répartition prévoit ${euro(cap100)} ; il en faudrait ${euro(p.need)}. Les plus urgentes passent d’abord.`) : null,
        p.short.length && cap100 < p.need ? h('button', { class: 'secondary', onclick: () => go('repartition') }, 'Mettre à jour ma répartition') : null,
        p.dueNow.length ? h('div', { class: 'msg warn' }, `Ce mois-ci : ${p.dueNow.map((a) => a.name).join(', ')}. Il manque ${euro(p.dueNowMissing)} dans ${p.dueNow.length > 1 ? 'leurs cagnottes' : 'sa cagnotte'} : ${(mo.annualReserve || 0) >= p.dueNowMissing ? 'c’est prévu dans ta répartition du mois.' : 'ce sera pris sur ton mois.'}`) : null,
        h('p', { class: 'small' }, mo.saved ? 'C’est fait, bravo.' : 'Le virement se fait avec ton épargne du mois, dans l’onglet Épargne.')),
      h('section', { class: 'card' }, h('div', { class: 'between' }, h('h3', null, 'Les 12 prochains mois'), h('span', { class: 'small' }, `${euro(p.yearTotal)} par an`)), monthStrip(ym)),
      p.list.map((a) => h('button', { class: 'card annual', onclick: () => go('annuelEdit', { id: a.id }) },
        h('div', { class: 'between' }, h('strong', null, a.name), h('span', { class: 'amt' }, euro(a.cents))),
        h('div', { class: 'between' }, h('span', { class: 'small' }, dueText(a)), levelBadge(a.st.level)),
        a.repeat === 'variable' ? null : bar(Math.max(0, a.saved || 0), a.cents, a.st.level === 'pret' || a.st.level === 'tranquille' ? 'acc' : C.LEVELS[a.st.level].kind),
        h('span', { class: 'small' }, a.repeat === 'variable' ? `${a.st.nextBill && a.st.nextBill.known ? 'Prochaine facture' : 'Prévue'} : ${euro(a.st.next)} ${a.st.nextBill && a.st.nextBill.known ? 'le' : 'vers le'} ${frDate(a.st.nextBill ? a.st.nextBill.date : a.due + '-01')}. Lissée : ${euro(M.smoothAvg(a, thisMonth()))} par mois dans ${(M.catById(ST, M.billCat(ST, a)) || {}).name || 'Obligatoire'}, réserve ${euro(M.smoothReserve(a, thisMonth()))}.` : a.st.smooth ? `Lissée : ${euro(a.st.monthly)} par mois dans ${(M.catById(ST, M.annualCat(ST, a)) || {}).name || 'sa catégorie'} · cagnotte ${(a.saved || 0) < 0 ? `en avance de ${euro(-a.saved)} (remboursée chaque mois)` : euro(a.saved || 0)}${a.st.advance ? ` · le compte avancera ${euro(a.st.advance)} en ${M.monthName(a.due)}` : ''}` : a.st.level === 'pret' ? `${euro(a.saved)} prêts : la cagnotte est pleine.` : `${euro(a.saved || 0)} prêts · ${a.st.monthsLeft > 0 ? euro(a.st.monthly) + ' par mois jusqu’à l’échéance' : 'il manque ' + euro(a.st.missing)}`))),
    ] : h('section', { class: 'card center empty' },
      h('div', { class: 'emoji', 'aria-hidden': 'true' }, icon('annuel', 40)),
      h('h2', null, 'Aucune dépense annuelle pour l’instant'),
      h('p', { class: 'muted' }, 'Pense aux factures qui t’ont déjà surprise : assurance, taxe foncière, contrôle technique, abonnement payé à l’année.')),
    h('button', { onclick: () => go('annuelEdit', {}) }, '+ Ajouter une dépense annuelle'),
  ];
};
S.annuelEdit = ({ id, name: preset, variable }) => {
  const a = annualById(id) || { name: preset || '', cents: 0, due: M.addMonths(thisMonth(), 3), repeat: variable ? 'variable' : 'annuel', saved: 0, fixed: 0, bills: [] };
  let repeat = a.repeat || 'annuel';
  // ---- facture variable : part fixe par mois + les dernières factures (période, montant, date de prélèvement) ----
  const fixedIn = amountInput('af', a.fixed || 0);
  const rowsBox = h('div', { class: 'bills' });
  const billRow = (b = {}) => {
    const row = h('div', { class: 'bill' },
      h('div', { class: 'row' }, h('label', null, 'Du', h('input', { type: 'date', class: 'bf', value: b.from || '' })), h('label', null, 'Au', h('input', { type: 'date', class: 'bt', value: b.to || '' }))),
      h('div', { class: 'row' }, h('label', null, 'Montant (€)', h('input', { class: 'bc', inputmode: 'decimal', autocomplete: 'off', placeholder: '0', value: b.cents ? (b.cents / 100).toLocaleString('fr-FR') : '' })),
        h('label', null, 'Prélevée le', h('input', { type: 'date', class: 'bb', value: b.billed || '' }))),
      h('button', { class: 'link', onclick: () => { row.remove(); upd(); } }, 'Retirer cette facture'));
    for (const el of row.querySelectorAll('input')) { el.addEventListener('input', () => upd()); el.addEventListener('change', () => upd()); }
    return row;
  };
  const sortedIn = (a.bills || []).slice().sort((x, y) => x.from.localeCompare(y.from));
  rowsBox.append(...(sortedIn.length ? sortedIn : [{}]).map(billRow));
  const readBills = () => {
    const td = today();
    return [...rowsBox.querySelectorAll('.bill')].map((r) => {
      const from = r.querySelector('.bf').value, to = r.querySelector('.bt').value, billed = r.querySelector('.bb').value || null;
      const cents = parseAmount(r.querySelector('.bc').value || '') || 0;
      return { from, to, cents, billed, paid: billed ? billed <= td : true };
    }).filter((x) => x.from && x.to && x.to >= x.from && x.cents > 0);
  };
  const varDraft = () => M.refreshVariable({ repeat: 'variable', bills: readBills(), fixed: readAmount('af') || 0, saved: 0, due: thisMonth(), cents: 0 });
  // la sous-catégorie où son montant du mois apparaît (budget, arbre) : pour tous les types de dépense
  const billCatSel = catSelect('abc', a.cat ? M.annualCat(ST, a) : M.annualCat(ST, { repeat: a.repeat, cat: M.guessCat(ST, a.name || '') }));
  let catTouched = !!id;
  billCatSel.addEventListener('change', () => { catTouched = true; });
  const catHelp = h('p', { class: 'small' });
  const drawCatHelp = () => { catHelp.textContent = repeat === 'variable' ? 'Son montant lissé apparaît chaque mois dans cette sous-catégorie (budget et arbre).' : 'Ce que tu mets de côté chaque mois pour elle apparaît dans cette sous-catégorie de l’arbre, au lieu d’une branche à part.'; };
  fixedIn.addEventListener('input', () => upd());
  const varBox = h('div', { class: 'varbox', hidden: repeat !== 'variable' },
    h('label', null, 'Part fixe ajoutée chaque mois (€)', fixedIn),
    h('p', { class: 'small' }, 'Par exemple l’électricité à 35 € par mois facturée avec le gaz. Mets 0 s’il n’y en a pas.'),
    h('p', { class: 'muted' }, 'Tes dernières factures, sans la part fixe. Les dates peuvent être irrégulières : l’app apprend le rythme. « Prélevée le » : la date où l’argent est parti, ou partira.'),
    rowsBox,
    h('button', { class: 'secondary', onclick: () => {
      const bs = readBills().sort((x, y) => x.from.localeCompare(y.from));
      const lastB = bs[bs.length - 1];
      rowsBox.append(billRow(lastB ? { from: M.addDays(lastB.to, 1) } : {}));
    } }, '+ Ajouter une facture'));
  const name = h('input', { id: 'an', value: a.name, placeholder: 'Assurance auto, taxe foncière…', maxlength: '40', autocomplete: 'off' });
  const guessFromName = () => { if (catTouched) return; const g = M.guessCat(ST, name.value || ''); if (g) billCatSel.value = g; };
  name.addEventListener('input', guessFromName);
  const month = h('select', { id: 'am' }, Array.from({ length: 12 }, (_, i) => h('option', { value: String(i + 1) }, cap(M.monthName(`2000-${String(i + 1).padStart(2, '0')}`)))));
  month.value = String(Number(a.due.slice(5, 7)));
  const yearSel = h('select', { id: 'ay' }, [0, 1, 2].map((n) => { const y = Number(thisMonth().slice(0, 4)) + n; return h('option', { value: String(y) }, String(y)); }));
  yearSel.value = a.due.slice(0, 4);
  const yearBox = h('label', { hidden: repeat !== 'une-fois' && repeat !== 'mois' }, 'Quelle année ?', yearSel);
  const everySel = h('select', { id: 'ae' }, [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 18, 24].map((n) => h('option', { value: String(n) }, `Tous les ${n} mois`)));
  everySel.value = String(a.every || 3);
  const everyBox = h('label', { hidden: repeat !== 'mois' }, 'À quel rythme ?', everySel);
  const preview = h('p', { class: 'msg' });
  const seg = h('div', { class: 'seg seg4', role: 'group', 'aria-label': 'Fréquence' });
  const drawSeg = () => seg.replaceChildren(...[['annuel', 'Chaque année'], ['une-fois', 'Une fois'], ['variable', 'Variable'], ['mois', 'Tous les X mois']].map(([k, l]) => h('button', { class: k === repeat ? 'on' : '', 'aria-pressed': String(k === repeat), onclick: () => {
    repeat = k; drawSeg(); drawCatHelp(); smoothBox.hidden = k !== 'annuel' && k !== 'mois'; everyBox.hidden = k !== 'mois'; smoothLbl(); yearBox.hidden = k !== 'une-fois' && k !== 'mois'; varBox.hidden = k !== 'variable'; fixedBox.hidden = k === 'variable'; savedBox().hidden = k === 'variable'; segHelp.textContent = SEG_HELP[k]; upd();
  } }, l)));
  const savedBox = () => document.querySelector('.savedbox');
  const SEG_HELP = { annuel: 'Même montant, même mois, chaque année.', 'une-fois': 'Une grosse dépense prévue à une date, une seule fois.', variable: 'Une facture qui revient souvent mais change de montant et de date : gaz, électricité, eau. Comptée le mois où elle tombe.', mois: 'Le même montant qui revient tous les 2, 3, 6… mois. Choisis le rythme et le mois de la prochaine fois.' };
  const segHelp = h('p', { class: 'small' }, SEG_HELP[repeat]);
  const dueOf = () => (repeat === 'annuel' ? M.nextDue(Number(month.value), thisMonth()) : `${yearSel.value}-${String(month.value).padStart(2, '0')}`);
  const varPreview = h('div', { class: 'varprev' });
  const upd = () => {
    if (repeat === 'variable') {
      const v = varDraft();
      if (!v.bills.length) { preview.textContent = 'Entre au moins une facture (dates et montant) : l’app prévoit les suivantes.'; preview.className = 'msg'; varPreview.replaceChildren(); return; }
      const s = M.annualStatus(v, thisMonth());
      const L = C.LEVELS[s.level];
      const n = s.nextBill;
      const dd = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' });
      preview.className = 'msg ' + L.kind;
      preview.textContent = (n.known ? `Prochaine facture : ${euro(n.cents)}, prélevée le ${dd(n.date)}.` : `Prochaine facture : environ ${euro(n.cents)}, prélevée vers le ${dd(n.date)} (au plus tôt le ${dd(n.earliest)}).`)
        + ` Lissé : ${euro(M.smoothAvg(v, thisMonth()))} par mois comptés dans ton budget chaque mois (moyenne des 12 derniers mois). La vraie facture sera ajoutée seule ce jour-là et payée par cette réserve.`;
      const list = M.predictBills(v, 7);
      const max = Math.max(1, ...list.map((b) => b.cents));
      varPreview.replaceChildren(h('p', { class: 'small' }, 'Factures prévues : chacune à son montant, plus en hiver, moins en été'),
        h('div', { class: 'vbars' }, list.map((b) => h('div', { class: 'vb' + (b.known ? ' known' : '') },
          h('span', { class: 'vv' }, euro(b.cents)), h('span', { class: 'vc' }, h('span', { style: `height:${Math.max(8, (b.cents / max) * 100)}%` })), h('span', { class: 'vm' }, M.monthName(b.date.slice(0, 7)).slice(0, 4))))),
        h('ul', { class: 'list' }, list.slice(0, 4).map((b) => item(`${b.known ? '' : '≈ '}${euro(b.cents)}`, `Consommation du ${frDate(b.from)} au ${frDate(b.to)}`, b.known ? `le ${dd(b.date)}` : `vers le ${dd(b.date)}`))));
      return;
    }
    varPreview.replaceChildren();
    const c = readAmount('aa'); const saved = readAmount('as') || 0;
    if (!c) { preview.textContent = 'Indique le montant : l’app calcule combien mettre de côté chaque mois.'; preview.className = 'msg'; return; }
    const s = M.annualStatus({ cents: c, saved, due: dueOf(), repeat, every: Number(everySel.value), smooth: (repeat === 'annuel' || repeat === 'mois') && smoothCb.checked }, thisMonth());
    const L = C.LEVELS[s.level];
    preview.className = 'msg ' + L.kind;
    preview.textContent = s.smooth ? `Lissée : ${euro(s.monthly)} par mois, chaque mois, comptés dans sa sous-catégorie. ${s.advance ? `En ${M.monthName(dueOf())}, sa cagnotte aura ${euro(c - s.advance)} : ton compte avancera ${euro(s.advance)}, remboursés par les mois suivants.` : `Elle sera prête en ${M.monthName(dueOf())}.`}` : s.level === 'pret' ? 'Déjà prête : rien à mettre de côté.' : s.monthsLeft > 0 ? `${L.name} : ${euro(s.monthly)} par mois pendant ${plural(s.monthsLeft, 'mois', 'mois')}, et elle sera prête en ${M.monthName(dueOf())}.` : `Elle tombe ce mois-ci : il manquera ${euro(s.missing)}.`;
  };
  const amt = amountInput('aa', a.cents); const sv = amountInput('as', a.saved);
  const smoothCb = h('input', { type: 'checkbox', id: 'asm', checked: !!a.smooth });
  smoothCb.addEventListener('change', () => upd());
  const smoothTxt = h('strong', null, 'Lisser sur l’année');
  const smoothLbl = () => { smoothTxt.textContent = repeat === 'mois' ? `Lisser sur les ${everySel.value} mois` : 'Lisser sur l’année'; };
  everySel.addEventListener('change', () => { smoothLbl(); upd(); });
  const smoothBox = h('div', { class: 'smoothbox', hidden: repeat !== 'annuel' && repeat !== 'mois' },
    h('label', { class: 'check' }, smoothCb, h('span', null, smoothTxt)),
    h('p', { class: 'small' }, 'Le même montant chaque mois, même si la facture tombe bientôt. Le mois de la facture, sa cagnotte paie tout : si elle n’est pas encore pleine, ton compte avance la différence, et les mois suivants la remboursent.'));
  for (const el of [amt, sv, month, yearSel]) { el.addEventListener('input', upd); el.addEventListener('change', upd); }
  const fixedBox = h('div', { class: 'varbox', hidden: repeat === 'variable' }, h('label', null, 'Combien (€) ?', amt), h('label', null, 'Quel mois ?', month));
  drawSeg(); drawCatHelp(); smoothLbl();
  setTimeout(upd, 0);
  const ops = id ? OPS.filter((o) => o.kind === 'annuel' && o.annualId === id).sort((x, y) => y.date.localeCompare(x.date)) : [];
  return [
    backBar(prevLabel()),
    ...title(id ? a.name : 'Nouvelle dépense à prévoir', id ? null : 'Une facture qui revient chaque année, une facture variable comme le gaz, ou une grosse dépense prévue à une date.'),
    !id ? h('div', { class: 'chips' }, C.ANNUAL_SUGGESTIONS.map((s) => h('button', { class: 'chip', onclick: () => { name.value = s; guessFromName(); } }, s)),
      ['Gaz et électricité', 'Eau'].map((s) => h('button', { class: 'chip', onclick: () => { name.value = s; guessFromName(); if (repeat !== 'variable') seg.querySelectorAll('button')[2].click(); } }, s))) : null,
    h('label', null, 'C’est quoi ?', name),
    seg, segHelp,
    fixedBox,
    everyBox,
    yearBox,
    smoothBox,
    h('label', null, 'Rangée dans', billCatSel), catHelp,
    varBox,
    h('label', { class: 'savedbox', hidden: repeat === 'variable' }, h('span', null, rich('Déjà mis de côté pour elle (€), dans sa [cagnotte]')), sv),
    preview, varPreview,
    id && a.repeat !== 'variable' ? accountLine('ann:' + a.id, a.name) : null,
    h('button', { onclick: async () => {
      const isNew = !id;
      if (repeat === 'variable') {
        const v = varDraft();
        if (!name.value.trim() || !v.bills.length) return toast('Indique un nom et au moins une facture, avec ses dates.');
        Object.assign(a, v, { name: name.value.trim(), active: true, cat: billCatSel.value });
        if (a.saved) { M.env(ST, 'coussin').saved += a.saved; }
        a.saved = 0;
        a.autoFrom = a.autoFrom || thisMonth();
        M.startSmooth(a, thisMonth());
      } else {
        const c = readAmount('aa');
        if (!name.value.trim() || !c) return toast('Indique un nom et un montant.');
        Object.assign(a, { name: name.value.trim(), cents: c, due: dueOf(), repeat, saved: readAmount('as') || 0, active: true, cat: billCatSel.value, smooth: (repeat === 'annuel' || repeat === 'mois') && smoothCb.checked, every: repeat === 'mois' ? Number(everySel.value) : undefined });
      }
      if (isNew) { a.id = 'a-' + uid().slice(0, 8); ST.annuals.push(a); }
      ST.flags.annualIntro = true;
      await saveState();
      if (ST.profile.onboarded && ST.profile.salary && (ST.months[thisMonth()] || {}).validated) {
        const r = await ask(isNew ? 'Ajoutée' : 'Modifiée', 'Pour qu’elle soit prise en compte dès ce mois-ci, on met à jour ta répartition ?',
          [{ label: 'Oui, voir la répartition', value: true }, { label: 'Plus tard', value: false, kind: 'secondary' }]);
        if (r) return replace('repartition');
      } else toast(isNew ? 'Ajoutée.' : 'Modifiée.');
      back();
    } }, id ? 'Enregistrer' : 'Ajouter'),
    id && a.repeat !== 'variable' ? h('button', { class: 'secondary', onclick: async () => {
      const op = { id: uid(), date: today(), cents: a.cents, sens: 'out', origin: 'manuel', createdAt: new Date().toISOString() };
      const c = await askAmount('Combien as-tu payé ?', 'Le paiement sera noté aujourd’hui. Si elle arrive par Apple Pay, classe-la plutôt depuis « À classer ».', (a.cents / 100).toLocaleString('fr-FR'));
      if (!c) return;
      op.cents = c;
      const r = M.payAnnual(a, op);
      await saveOps([op]); await saveState();
      toast(r.overflow > 0 ? `Payée : ${euro(r.overflow, true)} pris sur ton mois.` : 'Payée par sa cagnotte.');
      render(true);
    } }, 'Je l’ai payée') : null,
    id ? h('button', { class: 'danger', onclick: async () => {
      const r = await ask('Je n’ai plus cette dépense', a.saved ? `Les ${euro(a.saved)} de sa cagnotte iront dans ton coussin pour imprévus.` : 'Elle ne sera plus préparée.',
        [{ label: 'La retirer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]);
      if (!r) return;
      M.env(ST, 'coussin').saved += a.saved || 0;
      ST.annuals = ST.annuals.filter((x) => x.id !== id);
      await saveState(); toast('Retirée.'); back();
    } }, 'Je n’ai plus cette dépense') : null,
    ops.length ? h('section', { class: 'card' }, h('h3', null, 'Déjà payée'), h('ul', { class: 'list' }, ops.map((o) => item(longDate(o.date), o.overflow ? `dont ${euro(o.overflow, true)} pris sur le mois` : 'payée par sa cagnotte', euro(o.cents, true), () => go('op', { id: o.id }))))) : null,
  ];
};
/** Choisir à quelle dépense annuelle correspond un paiement. */
S.annuelPick = ({ id }) => {
  const op = OPS.find((o) => o.id === id);
  if (!op) return S.classer({});
  const list = M.annualsByUrgency(ST, op.date.slice(0, 7)).filter((a) => a.repeat !== 'variable');
  return [
    backBar('Catégories'),
    ...title('Quelle dépense annuelle ?', 'Elle sera payée par sa cagnotte, sans toucher à ton budget du mois.'),
    h('section', { class: 'card center' }, h('p', { class: 'big' }, euro(Math.abs(op.cents), true)), h('p', { class: 'muted' }, longDate(op.date))),
    list.length ? h('section', { class: 'card' }, h('ul', { class: 'list' }, list.map((a) => item(a.name, `${dueText(a)} · ${euro(a.saved || 0)} prêts`, euro(a.cents), () => payAnnualOp(op, annualById(a.id))))))
      : h('p', { class: 'muted' }, 'Aucune dépense annuelle enregistrée.'),
    h('button', { class: 'secondary', onclick: () => go('annuelEdit', { name: '' }) }, '+ En créer une'),
  ];
};

boot();
