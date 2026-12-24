// FinanceL : écrans et parcours. La logique de calcul est dans model.js, le coffre chiffré dans vault.js.
import * as V from './vault.js';
import * as M from './model.js';
import * as C from './content.js';
import { parseFile, newEntries, parseAmount } from './parse.js';

const APP_VERSION = '2.6.1';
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
/** Texte avec mots du lexique entre crochets : « un [livret A] ». */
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
  M.setBaseMonth(thisMonth());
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
  return { home: 'Aujourd’hui', budget: 'Budget', annuel: 'Annuel', annuelEdit: 'Retour', arbre: 'Mon arbre', repartition: 'Répartition', epargne: 'Épargne', investir: 'Investir', reglages: 'Réglages', paiements: 'Mes paiements', attente: 'En attente', classer: 'Catégories', cat: 'Catégorie', historique: 'Mes paiements', recurrents: 'Récurrents', lecons: 'Leçons', cats: 'Catégories' }[p.name] || 'Retour';
};

// ---------- calculs du moment ----------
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
  // le mois dernier, les virements n'ont pas été notés : sans le dire, les projets datés rattraperaient en silence
  const prev = M.addMonths(ym, -1), pm = ST.months[prev] || {};
  const prevPlan = !mo.saved && !pm.saved && !pm.saveSkipped && ST.profile.onboarded && OPS.some((o) => o.date.startsWith(prev)) ? M.savingsPlan(ST, OPS, prev) : null;
  if (prevPlan && prevPlan.total > 0) {
    t.push({ text: `Les virements d’épargne de ${M.monthName(prev)} (${euro(prevPlan.total)}) n’ont pas été notés. Tu les as faits ?`,
      btn: 'Oui, je les ai faits', act: async () => { markSaved(prev, prevPlan); await saveState(); toast('Noté : ton épargne est à jour.'); render(true); },
      alt: 'Non, pas ce mois-là', altAct: async () => { ST.months[prev] = { ...pm, saveSkipped: true }; await saveState(); toast('D’accord. Tes projets datés rattrapent doucement sur les mois qui restent.'); render(true); } });
  }
  const pend = M.unclassified(OPS);
  if (pend.length) t.push({ text: `${plural(pend.length, 'paiement attend', 'paiements attendent')} d’être classé${pend.length > 1 ? 's' : ''}.`, btn: pend.length > 1 ? 'Les classer' : 'Le classer', act: () => go('classer') });
  if (ST.profile.onboarded && !ST.flags.annualIntro && !(ST.annuals || []).length && !snoozed('annIntro')) {
    t.push({ text: 'Nouveau : tes dépenses annuelles. Assurance, taxe, abonnement à l’année : ajoute-les, l’app les prépare chaque mois.',
      btn: 'Les ajouter', act: () => { nav.tab = 'annuel'; nav.stack = []; render(); }, alt: 'Plus tard', altAct: () => snooze('annIntro', 7) });
  }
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
  const plan = M.savingsPlan(ST, OPS, ym);
  if (ST.profile.onboarded && plan.total > 0 && !mo.saved && !snoozed('save')) {
    t.push({ text: `Ce mois-ci, mets ${euro(plan.total)} de côté pour tes projets et tes dépenses à venir.`, btn: 'Voir les virements', act: monthlySavingSheet, alt: 'Plus tard', altAct: () => snooze('save', 3) });
  }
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
  for (const m of M.tightMonths(ST, OPS, td)) {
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
        btn: 'Choisir où la prendre', act: () => openOverspend(c.id) });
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
  const bal = M.budgetBalance(ST, ym);
  if (bal.deficit > 0 && sum.freeQuota > 0) out.push({ key: 'deficit:' + ym, level: 'bad', title: `Ce qui est prévu dépasse ton salaire de ${euro(bal.deficit)}`, text: 'Choisis d’où prendre la différence, en une ou plusieurs parts.', btn: 'Choisir', act: openDeficit });
  for (const x of M.raisedBack(ST, OPS, ym, td)) out.push({ key: 'back:' + x.id + x.cents, level: 'info', title: `${x.name} : ${euro(x.cents)} ne servent plus`, text: `Tu avais monté ce budget à ${euro(x.quota)} pour un dépassement. Avec ${euro(x.spent)} dépensés, il peut revenir à ${euro(x.back)}.`, btn: 'Revenir et répartir', act: () => openGiveBack(x) });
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
function flowNow(ym = thisMonth()) { return M.monthFlow(ST, OPS, ym, today()); }
/** Mettre de côté ce qui reste d'un mois (le mois se termine à zéro). */
async function saveLeftover(ym, cents) {
  const envs = ST.envelopes;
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
      h('p', { class: 'muted' }, 'Indique ton salaire et ta répartition par défaut : l’app saura ce qu’il te reste chaque jour.'),
      h('button', { onclick: () => go(ST.profile.onboarded ? 'repartition' : 'onb') }, 'Préparer mon budget'));
  }
  const light = f.free < 0 ? 'bad' : f.perDay < 500 && f.daysLeft > 3 ? 'warn' : 'ok';
  const dd = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  // le mois dernier s'est terminé avec un reste ? on le met de côté pour repartir de zéro
  const prev = M.addMonths(ym, -1);
  const pm = ST.months[prev] || {};
  const pf = OPS.some((o) => o.date.startsWith(prev)) && !pm.closed ? M.monthFlow(ST, OPS, prev, today()) : null;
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
/** Couleur d'un livret dans l'onglet Épargne (pas le rose du bandeau). */
const accCol = (i) => sliceCol(i + 1);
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
  await offerGiveBack();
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
      back();
      if (r) await applySalary(cents);
      return;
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
      if (c) { o.cents = o.cents < 0 ? -c : c; await saveOps([o]); render(); await offerGiveBack(); }
    } }, 'Corriger le montant') : null,
    h('button', { class: 'danger', onclick: () => removeOp(o) }, 'Supprimer'),
  ];
};

/** Liste des sous-catégories rangées par famille. */
function catSelect(id, value, { allowNew = false, placeholder = null } = {}) {
  const opts = () => [placeholder ? h('option', { value: '', disabled: true }, placeholder) : null, ...M.families(ST).map((f) => h('optgroup', { label: f.name }, ST.cats.filter((c) => c.fam === f.id).map((c) => h('option', { value: c.id }, c.name)))),
    allowNew ? h('option', { value: '__new' }, '+ Nouvelle sous-catégorie…') : null];
  const sel = h('select', { id }, opts().filter(Boolean));
  sel.value = value || '';
  let prev = sel.value;
  if (allowNew) sel.addEventListener('change', async () => {
    if (sel.value !== '__new') { prev = sel.value; return; }
    sel.value = prev;
    const name = await askText('Nom de la sous-catégorie');
    if (!name) return;
    const fam = await ask(`« ${cap(name)} »`, 'Dans quelle catégorie ?', M.families(ST).map((f, i) => ({ value: f.id, label: f.name, kind: i ? 'secondary' : undefined })));
    if (!fam) return;
    const c = { id: 'c-' + uid().slice(0, 8), name: cap(name.slice(0, 30)), fam, quota: 0, w: 0, color: C.COLORS[ST.cats.length % C.COLORS.length] };
    ST.cats.push(c);
    await saveState();
    sel.replaceChildren(...opts().filter(Boolean));
    sel.value = prev = c.id;
    sel.dispatchEvent(new Event('change'));
    toast(`Sous-catégorie « ${c.name} » créée.`);
  });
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
      byCat.map((c) => [h('p', { class: 'kicker grp' }, `${c.name} · ${(M.famById(ST, c.fam) || { name: '' }).name}`), h('ul', { class: 'list' }, ST.recurrents.filter((r) => r.cat === c.id).map(recItem))]),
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
  const maxYm = M.addMonths(thisMonth(), 12);
  const ym = budgetYm && budgetYm <= maxYm ? budgetYm : thisMonth();
  const sum = summary(ym);
  const isNow = ym === thisMonth();
  const future = ym > thisMonth();
  const past = ym < thisMonth();
  const setYm = (n) => { budgetYm = M.addMonths(ym, n); render(true); };
  const fix = isNow ? M.overspendFix(sum) : null;
  const statusTxt = (c) => c.quota === 0 && c.spent > 0 ? `Pas de budget prévu · ${euro(c.spent)}` : c.light === 'ok' ? `Il reste ${euro(c.left)}` : c.light === 'warn' ? `Attention : ${c.pct}\u00a0%` : `Dépassé de ${euro(-c.left)}`;
  return [
    h('header', { class: 'top' },
      h('div', null, h('p', { class: 'date' }, cap(M.monthName(ym, ym.slice(0, 4) !== today().slice(0, 4)))), h('h1', null, future ? 'Budget prévu' : 'Budget du mois')),
      h('div', { class: 'row', style: 'flex:0 0 auto' },
        h('button', { class: 'icon', 'aria-label': 'Mois précédent', onclick: () => setYm(-1) }, '‹'),
        h('button', { class: 'icon', 'aria-label': 'Mois suivant', disabled: ym >= maxYm, onclick: () => setYm(1) }, '›'))),
    future ? h('section', { class: 'todo' },
      h('p', { class: 't' }, `${cap(M.monthName(ym))} n’est pas encore arrivé : prépare son budget à l’avance.`),
      h('p', null, 'Touche une sous-catégorie pour changer son montant pour ce mois-là seulement (ou pour tous les mois). Tu choisis d’où prendre la différence, comme d’habitude.'),
      h('div', { class: 'row' }, h('button', { class: 'strong inline', onclick: () => { budgetYm = null; render(true); } }, 'Revenir à ce mois-ci'))) : null,
    h('p', { class: 'lead' }, future ? 'Ce qui est prévu pour ce mois-là, avec les montants par défaut, les dépenses annuelles et tes changements.' : 'Chaque catégorie, avec ses sous-catégories. Touche une ligne pour la détailler ou changer son budget.'),
    h('button', { class: 'card treelink', onclick: () => go('arbre') }, h('span', { class: 'ti' }, icon('tree', 22)), h('span', null, h('strong', null, 'L’arbre de ton argent'), h('span', { class: 'sub' }, 'Où va chaque euro de ton salaire')), icon('chev', 18)),
    sum.annualPaid ? h('p', { class: 'small' }, `Dépenses annuelles payées ce mois-ci : ${euro(sum.annualPaid)}, dont ${euro(sum.annualOverflow)} hors cagnotte.`) : null,
    sum.freeQuota === 0 ? h('section', { class: 'card' }, h('p', null, 'Aucun montant prévu pour l’instant.'), h('button', { onclick: () => go('repartition') }, 'Régler ma répartition par défaut')) : null,
    future && M.monthPlan(ST, ym).deficit > 0 ? h('section', { class: 'todo' },
      h('p', { class: 't' }, `En ${M.monthName(ym)}, ce qui est prévu dépassera ton salaire de ${euro(M.monthPlan(ST, ym).deficit)}.`),
      h('div', { class: 'row' }, h('button', { class: 'strong inline', onclick: () => openDeficit(ym) }, 'Où le prendre ?'))) : null,
    !past && M.monthPlan(ST, ym).free > 0 ? h('section', { class: 'todo' },
      h('p', { class: 't' }, `${euro(M.monthPlan(ST, ym).free)} de ton salaire ne sont attribués nulle part${isNow ? ' ce mois-ci' : ''}.`),
      h('div', { class: 'row' }, h('button', { class: 'strong inline', onclick: () => openFree(null, M.monthPlan(ST, ym).free, ym) }, 'Répartir'))) : null,
    sum.fams.map((f) => famCard(f.id, f.list, f.tot, ym, isNow, statusTxt)),
    h('button', { class: 'secondary', onclick: () => go('famEdit', {}) }, '+ Nouvelle catégorie'),
    !future && sum.pending ? h('button', { class: 'secondary', onclick: () => go('classer') }, `À classer : ${euro(sum.pending, true)}`) : null,
    isNow ? M.raisedBack(ST, OPS, ym, today()).map((x) => h('section', { class: 'todo' },
      h('p', { class: 't' }, `${x.name} : ${euro(x.cents)} ajoutés pour un dépassement ne servent plus. Revenir à ${euro(x.back)} ?`),
      h('div', { class: 'row' }, h('button', { class: 'strong inline', onclick: () => openGiveBack(x) }, 'Revenir et répartir')))) : null,
    fix ? h('section', { class: 'todo' },
      h('p', { class: 't' }, `${fix.over.name} : budget dépassé de ${euro(fix.need)}. Prendre la différence sur quoi ?`),
      h('div', { class: 'row' }, h('button', { class: 'strong inline', onclick: () => openOverspend(fix.over.id) }, 'Choisir'))) : null,
    h('section', { class: 'card famcard' },
      h('button', { class: 'plain', onclick: () => { nav.tab = 'epargne'; nav.stack = []; render(); } },
        h('div', { class: 'between' }, h('span', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor('epargne')}` }), C.EPARGNE.name), icon('chev', 18)),
        h('span', { class: 'small' }, ST.envelopes.map((e) => e.name).join(' · '))),
      h('div', { class: 'between' }, h('span', null, isNow ? 'Ce mois-ci, pour tes projets' : future ? `En ${M.monthName(ym)}, pour tes projets` : 'Ce mois-là, pour tes projets'), h('span', { class: 'amt' }, euro(M.monthPlan(ST, ym).savings))),
      h('span', { class: 'small' }, 'Chaque projet : (objectif − déjà de côté) ÷ mois restants. Change un objectif ou une date dans l’onglet Épargne.'),
      sum.savingsUsed ? h('span', { class: 'small' }, `Payé avec ton épargne ce mois-ci : ${euro(sum.savingsUsed)} (hors budget)`) : null),
    future ? null : h('section', { class: 'card' }, h('div', { class: 'between' }, h('h3', null, 'Entrées d’argent du mois'), h('span', { class: 'amt in' }, euro(sum.income))),
      h('button', { class: 'link', onclick: () => go('ajout', { sens: 'in' }) }, '+ Ajouter une entrée d’argent')),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('repartition') }, 'Ma répartition par défaut'),
      future ? null : h('button', { class: 'link', onclick: () => go('historique', { ym }) }, 'Tous les paiements du mois'),
      h('button', { class: 'link', onclick: () => go('cats') }, 'Mes catégories')),
  ];
};
/** Une famille du budget : son total, puis chaque sous-catégorie avec sa barre. */
function famCard(fam, list, tot, ym, isNow, statusTxt) {
  const F = M.famById(ST, fam) || { name: fam };
  const mp = M.monthPlan(ST, ym);
  const annIn = {};
  for (const a of M.activeAnnuals(ST).filter((x) => x.repeat !== 'variable')) {
    const k = M.annualCat(ST, a);
    if (!mp.annByCat[k]) continue;
    annIn[k] = { cents: mp.annByCat[k], names: [...(annIn[k] ? [annIn[k].names] : []), a.name].join(', ') };
  }
  const rows = list.filter((c) => c.quota || c.spent || annIn[c.id]);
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
      const txt0 = rt ? rt.t : paid && c.spent === c.quota ? 'Payé ✓' : isNow && c.spent < c.quota && fixed > c.spent ? 'Paiement fixe pas encore passé' : statusTxt(c);
      const ann = annIn[c.id];
      const txt = ann ? (!c.quota && !c.spent ? `${euro(ann.cents)} mis de côté ${isNow ? 'ce mois-ci' : 'ce mois-là'} pour ${ann.names}` : `${txt0} · + ${euro(ann.cents)} mis de côté pour ${ann.names}`) : txt0;
      return h('button', { class: 'budrow', onclick: () => go('cat', { id: c.id, ym }) },
        h('div', { class: 'between' }, h('span', null, c.name), h('span', { class: 'amt' }, `${euro(c.spent)} / ${euro(c.quota)}`)),
        bar(c.spent, c.quota, lt === 'ok' ? '' : lt),
        h('span', { class: 'status ' + lt, style: 'font-weight:500;font-size:13.5px' }, txt));
    }),
    !rows.length
      ? h('p', { class: 'small' }, 'Aucun montant prévu.') : null,
    h('button', { class: 'link', onclick: () => go('catEdit', { fam }) }, `+ Ajouter une sous-catégorie à ${F.name}`));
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
    ...title(c.name, [(M.famById(ST, c.fam) || { name: '' }).name, (M.famById(ST, c.fam) || {}).help].filter(Boolean).join(' · ')),
    h('section', { class: 'card' },
      h('div', { class: 'between' }, h('span', { class: 'muted' }, cap(M.monthName(ym))), h('span', { class: 'amt' }, `${euro(s.spent)} / ${euro(s.quota)}`)),
      bar(s.spent, s.quota, s.light === 'ok' ? '' : s.light),
      ym < thisMonth() ? h('p', { class: 'small' }, 'Ce mois est passé : son budget ne se change plus.') : h('button', { class: 'secondary', onclick: async () => {
        const now = ym === thisMonth();
        const mn = M.monthName(ym);
        const scope = await ask('Changer le budget', now ? 'Pour ce mois-ci seulement, ou pour tous les mois (ta répartition par défaut) ?' : `Pour ${mn} seulement, ou pour tous les mois (ta répartition par défaut, dès maintenant) ?`, [{ value: 'month', label: now ? 'Ce mois-ci seulement' : `${cap(mn)} seulement`, kind: 'secondary' }, { value: 'default', label: 'Tous les mois (par défaut)' }]);
        if (!scope) return;
        const cur = s.quota - M.smoothQuota(ST, c.id, ym);
        const v = await askAmount(scope === 'month' ? (now ? 'Budget de ce mois' : `Budget de ${mn}`) : 'Budget par défaut', scope === 'month' ? `${now ? 'Le mois prochain' : 'Le mois d’après'}, il revient à ${euro(c.quota || 0)}. Ensuite tu choisis où prendre ou remettre la différence.` : 'Il s’appliquera à tous les mois. Ensuite tu choisis où prendre ou remettre la différence.', (cur / 100 || '').toLocaleString('fr-FR'), { zero: true });
        if (typeof v !== 'number') return;
        changeLine('cat:' + c.id, c.name, scope, cur, v, { fromShown: true, ym });
      } }, 'Changer le budget')),
    list.length ? h('section', { class: 'card' }, h('ul', { class: 'list' }, list.map((o) => item(longDate(o.date), o.note || null, euro(o.cents, true), () => go('op', { id: o.id })))))
      : h('p', { class: 'muted' }, ym > thisMonth() ? 'Ce mois n’est pas encore arrivé.' : 'Aucune dépense ce mois-ci.'),
    c.fam === 'oblig' || ST.recurrents.some((r) => r.cat === id) ? recCard(id) : null,
    h('button', { class: 'link', onclick: () => go('catEdit', { id }) }, 'Renommer ou supprimer la catégorie'),
  ];
};
S.cats = () => [
  backBar(prevLabel()),
  ...title('Mes catégories', 'Tes grandes catégories et leurs sous-catégories. Ajoute, renomme, déplace ou supprime ce que tu veux : le budget, l’arbre et les cases pour classer suivent.'),
  h('button', { onclick: () => go('famEdit', {}) }, '+ Nouvelle catégorie'),
  M.families(ST).map((f) => h('section', { class: 'card' },
    h('div', { class: 'between' }, h('h3', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor(f.id)}` }), f.name),
      h('button', { class: 'link', onclick: () => go('famEdit', { id: f.id }) }, 'Modifier')),
    f.help ? h('p', { class: 'small' }, f.help) : null,
    h('ul', { class: 'list' }, ST.cats.filter((c) => c.fam === f.id).map((c) => item(c.name, recNames(c.id), euro(c.quota || 0) + '/mois', () => go('catEdit', { id: c.id })))),
    h('button', { class: 'link', onclick: () => go('catEdit', { fam: f.id }) }, '+ Ajouter une sous-catégorie'))),
  h('section', { class: 'card' },
    h('h3', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor('epargne')}` }), C.EPARGNE.name), h('p', { class: 'small' }, C.EPARGNE.help),
    h('ul', { class: 'list' }, ST.envelopes.map((e) => item(e.name, envKindTxt(e), euro(e.saved || 0), () => go('env', { id: e.id })))),
    h('button', { class: 'link', onclick: () => go('projetNew') }, '+ Nouveau projet d’épargne')),
  h('button', { class: 'secondary', onclick: () => go('famEdit', {}) }, '+ Nouvelle catégorie'),
];
/** Créer ou modifier une grande catégorie (Obligatoire, Loisirs, ou une catégorie ajoutée). */
S.famEdit = ({ id }) => {
  const f = M.famById(ST, id) || { name: '', help: '', color: C.FAM_COLORS[(M.families(ST).length - 2 + C.FAM_COLORS.length) % C.FAM_COLORS.length] };
  const name = h('input', { id: 'fn', value: f.name, maxlength: '24', placeholder: 'Animaux, Études, Enfants…', autocomplete: 'off' });
  const help = h('input', { id: 'fh', value: f.help || '', maxlength: '120', placeholder: 'À quoi elle sert (facultatif)', autocomplete: 'off' });
  let color = f.color;
  const sw = h('div', { class: 'swpick', role: 'group', 'aria-label': 'Couleur' });
  const drawSw = () => sw.replaceChildren(...['lilac', 'rose', ...C.FAM_COLORS, 'sky'].map((col) => h('button', { class: 'swb' + (col === color ? ' on' : ''), style: `background:var(--f-${col})`, 'aria-label': col, 'aria-pressed': String(col === color), onclick: () => { color = col; drawSw(); } })));
  drawSw();
  const subs = id ? ST.cats.filter((c) => c.fam === id) : [];
  const fixed = id === 'oblig' || id === 'loisirs';
  return [
    backBar(prevLabel()),
    ...title(id ? `Modifier « ${f.name} »` : 'Nouvelle catégorie', id ? null : 'À côté d’Obligatoire, Épargne et Loisirs. Elle aura sa branche dans l’arbre et sa carte dans le budget. Tu y ajoutes ensuite des sous-catégories.'),
    h('label', null, 'Nom', name),
    h('label', null, 'Description', help),
    h('p', { class: 'muted', style: 'margin:0' }, 'Couleur'), sw,
    h('button', { onclick: async () => {
      const n = name.value.trim();
      if (!n) return toast('Donne un nom.');
      if (M.families(ST).some((x) => x.id !== id && x.name.toLowerCase() === n.toLowerCase())) return toast('Cette catégorie existe déjà.');
      if (!Array.isArray(ST.families)) ST.families = M.families(ST).map((x) => ({ ...x }));
      if (id) Object.assign(M.famById(ST, id), { name: n, help: help.value.trim(), color });
      else { const nf = { id: 'f-' + uid().slice(0, 8), name: n, help: help.value.trim(), color }; ST.families.push(nf); await saveState(); toast(`Catégorie « ${n} » créée. Ajoute ses sous-catégories.`); return replace('catEdit', { fam: nf.id }); }
      await saveState(); toast('Enregistré.'); back();
    } }, id ? 'Enregistrer' : 'Créer'),
    id && !fixed ? h('button', { class: 'danger', onclick: async () => {
      const others = M.families(ST).filter((x) => x.id !== id);
      let to = null;
      if (subs.length) {
        to = await ask(`Supprimer « ${f.name} » ?`, `Ses ${plural(subs.length, 'sous-catégorie', 'sous-catégories')} (${subs.map((c) => c.name).join(', ')}) iront dans :`, [...others.map((x) => ({ label: x.name, value: x.id, kind: 'secondary' })), { label: 'Annuler', value: null, kind: 'link' }]);
        if (!to) return;
      } else if (!(await ask(`Supprimer « ${f.name} » ?`, null, [{ label: 'Supprimer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
      for (const c of subs) c.fam = to;
      ST.families = ST.families.filter((x) => x.id !== id);
      await saveState(); toast('Supprimée.'); back();
    } }, 'Supprimer cette catégorie') : null,
    fixed ? h('p', { class: 'small' }, id === 'oblig' ? 'Obligatoire passe toujours en premier dans l’arbre : elle ne se supprime pas.' : 'Loisirs ne se supprime pas : c’est là que vont les nouvelles sous-catégories par défaut. Ses sous-catégories, elles, se suppriment.') : null,
  ];
};
/** Les paiements récurrents reliés à une sous-catégorie, en une ligne. */
const recNames = (catId) => {
  const n = [...ST.recurrents.filter((r) => r.cat === catId && r.active).map((r) => r.label), ...M.activeAnnuals(ST).filter((a) => a.repeat === 'variable' && M.billCat(ST, a) === catId).map((a) => a.name + ' (variable)')];
  return n.length ? '↻ ' + n.join(', ') : null;
};
const envKindTxt = (e) => (e.target && e.end ? `objectif ${euro(e.target)} · ${euro(M.potMonthly(ST, e, thisMonth()))} par mois jusqu’en ${M.monthName(e.end, true)}` : e.monthly ? `${euro(e.monthly)} par mois` : 'pas d’objectif daté');
S.catEdit = ({ id, fam: famPreset }) => {
  const c = M.catById(ST, id) || { name: '', fam: famPreset || 'loisirs', quota: 0, w: 0, color: C.COLORS[ST.cats.length % C.COLORS.length] };
  const name = h('input', { id: 'cn', value: c.name, maxlength: '30' });
  const fam = h('select', { id: 'cf' }, M.families(ST).map((f) => h('option', { value: f.id }, f.name)));
  fam.value = c.fam;
  const used = id ? OPS.filter((o) => o.cat === id).length : 0;
  return [
    backBar(prevLabel()),
    ...title(id ? 'Modifier la sous-catégorie' : 'Nouvelle sous-catégorie', id ? null : 'Elle apparaîtra dans le budget, l’arbre et les cases pour classer. Si tu lui donnes un montant, tu choisis ensuite d’où il vient.'),
    h('label', null, 'Nom', name),
    h('label', null, 'Dans la catégorie', fam),
    h('label', null, 'Montant par mois, par défaut (€)', amountInput('cq', c.quota)),
    h('button', { onclick: async () => {
      if (!name.value.trim()) return toast('Donne un nom.');
      const q = readAmount('cq') || 0;
      const before = id ? c.quota || 0 : 0;
      Object.assign(c, { name: name.value.trim(), fam: fam.value });
      if (!id) { c.id = 'c-' + uid().slice(0, 8); c.quota = 0; ST.cats.push(c); }
      await saveState(); back();
      if (q !== before) changeLine('cat:' + c.id, c.name, 'default', before, q);
      else toast('Enregistré.');
    } }, 'Enregistrer'),
    id && M.isSpendCat(c) ? recCard(id) : null,
    id && id !== 'autre' ? h('button', { class: 'danger', onclick: async () => {
      const anns = M.activeAnnuals(ST).filter((a) => a.cat === id);
      const what = [used ? plural(used, 'paiement', 'paiements') : null, ST.recurrents.some((r) => r.cat === id) ? 'ses paiements récurrents' : null, anns.length ? `ses dépenses à venir (${anns.map((a) => a.name).join(', ')})` : null].filter(Boolean);
      if (!(await ask(`Supprimer « ${c.name} » ?`, (what.length ? `${cap(what.join(', '))} passeront dans « Autre ». ` : '') + (c.quota ? `Ses ${euro(c.quota)} par mois iront où tu le diras.` : ''), [{ label: 'Supprimer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
      const moved = OPS.filter((o) => o.cat === id).map((o) => ({ ...o, cat: 'autre' }));
      if (moved.length) await saveOps(moved);
      const q = c.quota || 0;
      ST.cats = ST.cats.filter((x) => x.id !== id);
      for (const r of ST.recurrents) if (r.cat === id) r.cat = 'autre';
      for (const a of ST.annuals || []) if (a.cat === id) a.cat = 'autre';
      await saveState(); nav.stack = nav.stack.filter((s) => !(s.name === 'cat' && s.params.id === id)); back();
      if (q > 0) redistribute({ dir: 'give', scope: 'default', amount: q, title: `${euro(q)} libérés chaque mois`, text: `« ${c.name} » est supprimée. Où mettre son montant, chaque mois ? Répartis-le en une ou plusieurs parts.`, apply: (picks) => M.applyMoves(ST, thisMonth(), 'default', 'give', picks) });
    } }, 'Supprimer') : null,
  ];
};

// ---------- redistribuer : d'où prendre, où remettre ----------
/**
 * Écran commun : un montant à prendre (dir 'take') ou à remettre (dir 'give'), réparti librement en plusieurs
 * parts sur les sous-catégories, les projets d'épargne (et l'épargne déjà faite pour un dépassement).
 * Tout le montant va sur les lignes choisies. opts.apply(picks) enregistre.
 */
const MOVES = {};
function redistribute(opts) {
  const k = uid().slice(0, 8);
  MOVES[k] = { scope: 'month', exclude: [], ...opts };
  go('redistribuer', { k });
}
S.redistribuer = ({ k }) => {
  const o = MOVES[k];
  if (!o) return [backBar(prevLabel()), h('p', null, 'Rien à répartir.')];
  const ym = o.ym || thisMonth();
  const take = o.dir === 'take';
  const rows = M.moveSources(ST, OPS, ym, { scope: o.scope, dir: o.dir, exclude: o.exclude, withSaved: o.withSaved, today: today() });
  const others = rows;
  const val = o.val = o.val || {};
  const famName = (f) => (f === 'epargne' ? 'Épargne : projets' : f === 'saved' ? 'Épargne déjà mise de côté' : f === 'income' ? 'De l’argent en plus ce mois-ci' : (M.famById(ST, f) || { name: f }).name);
  const colOf = (f) => (f === 'saved' ? 'var(--f-grey)' : f === 'income' ? 'var(--ok, #2e9e6b)' : partColor(f));
  const groups = [...new Set(others.map((r) => r.fam))];
  const restEl = h('p', { class: 'msg' });
  const barEl = h('div', { class: 'mvbar' });
  const inputs = {};
  const sumVal = () => Object.values(val).reduce((t, v) => t + (v || 0), 0);
  const upd = () => {
    const tot = sumVal();
    const rest = o.amount - tot;
    restEl.className = 'msg ' + (rest < 0 ? 'bad' : rest > 0 ? 'warn' : 'ok');
    restEl.textContent = rest < 0 ? `C’est ${euro(-rest)} de trop : baisse un montant.`
      : rest > 0 ? `Encore ${euro(rest)} à répartir.` : 'Tout est réparti ✓';
    barEl.replaceChildren(...others.filter((r) => val[r.key] > 0).map((r) => h('span', { style: `width:${(val[r.key] / o.amount) * 100}%;background:${colOf(r.fam)}`, title: r.label })));
  };
  const row = (r) => {
    const inp = h('input', { class: 'mvin', inputmode: 'decimal', placeholder: '0', value: val[r.key] ? String(val[r.key] / 100).replace('.', ',') : '', 'aria-label': `Montant pour ${r.label}` });
    inputs[r.key] = inp;
    const warn = h('span', { class: 'sub mvwarn', style: 'color:var(--bad)' });
    const chk = () => { warn.textContent = take && r.left !== undefined && (val[r.key] || 0) > r.left ? `${r.label} sera dépassé de ${euro(val[r.key] - r.left)}` : ''; };
    inp.addEventListener('input', () => { const c = parseAmount(inp.value) || 0; val[r.key] = Math.min(c, r.max); if (c > r.max) toast(`Pas plus de ${euro(r.max)} pour ${r.label}.`); chk(); upd(); });
    const fill = () => { const rest = o.amount - sumVal() + (val[r.key] || 0); const cap = take && r.left ? r.left : r.max; const c = Math.max(0, Math.min(cap, rest)); val[r.key] = c; inp.value = c ? String(c / 100).replace('.', ',') : ''; chk(); upd(); };
    if (take && !(r.max > 0)) inp.disabled = true;
    setTimeout(chk, 0);
    const sub = r.type === 'income' ? (r.cur ? `${euro(r.cur)} reçus ce mois-ci, pas encore placés` : 'prime, remboursement, cadeau… : il s’ajoute à ton budget du mois')
      : take ? (r.type === 'saved' ? `${euro(r.max)} de côté` : r.type === 'cat' ? (r.cur ? `budget ${euro(r.cur)} · il y reste ${euro(r.left)}` : 'budget 0 € : rien à prendre') : `budget ${euro(r.cur)} · il y reste ${euro(r.max)}`) : `budget ${euro(r.cur)}`;
    return h('div', { class: 'mvrow' },
      h('span', { class: 'mvname' }, h('span', null, r.label), h('span', { class: 'sub' }, sub), warn),
      h('button', { class: 'chip mvall', onclick: fill }, take ? 'Le reste' : 'Le reste'),
      h('span', { class: 'mvbox' }, inp, h('span', { class: 'eur' }, '€')));
  };
  setTimeout(upd, 0);
  return [
    backBar(prevLabel()),
    ...title(o.title, o.text || (take ? 'D’où prendre cet argent ? Répartis-le en une ou plusieurs parts.' : 'Où mettre cet argent ? Répartis-le en une ou plusieurs parts.')),
    h('section', { class: 'card mvhead' },
      h('div', { class: 'between' }, h('span', { class: 'muted' }, take ? (o.scope === 'month' ? `À prendre ${ym === thisMonth() ? 'ce mois-ci' : 'en ' + M.monthName(ym)}` : 'À prendre chaque mois') : (o.scope === 'month' ? `À remettre ${ym === thisMonth() ? 'ce mois-ci' : 'en ' + M.monthName(ym)}` : 'À remettre chaque mois')), h('span', { class: 'big' }, euro(o.amount))),
      barEl, restEl),
    groups.map((f) => h('section', { class: 'card' },
      h('h3', { class: 'famname' }, h('span', { class: 'sw', style: `background:${colOf(f)}` }), famName(f)),
      others.filter((r) => r.fam === f).map(row))),
    !others.length ? h('p', { class: 'muted' }, 'Rien où le prendre pour l’instant.') : null,
    h('button', { onclick: async () => {
      const tot = sumVal();
      if (tot > o.amount) return toast('C’est trop : baisse un montant.');
      const picks = others.filter((r) => val[r.key] > 0).map((r) => ({ key: r.key, cents: val[r.key] }));
      if (!take && tot < o.amount) return toast(`Encore ${euro(o.amount - tot)} à répartir : choisis où les mettre.`);
      const placed = picks.reduce((t, p) => t + p.cents, 0);
      if (take && placed < o.amount && !(await ask(placed ? `Seulement ${euro(placed)} sur ${euro(o.amount)}` : 'Rien n’est choisi', `Il manquera ${euro(o.amount - placed)} : ce qui est prévu dépassera ton salaire${o.scope === 'month' ? ' ce mois-ci' : ''}. Continuer quand même ?`, [{ label: 'Choisir encore', value: false }, { label: 'Continuer quand même', value: true, kind: 'secondary' }]))) return;
      await o.apply(picks);
      delete MOVES[k];
      await saveState();
      toast(take && placed < o.amount ? `${euro(placed)} pris. Il manque encore ${euro(o.amount - placed)}.` : o.done || 'C’est réparti.');
      back();
    } }, 'Valider'),
    h('button', { class: 'link', onclick: () => { delete MOVES[k]; back(); } }, 'Annuler'),
  ];
};
/**
 * Changer le budget d'une ligne (sous-catégorie 'cat:id' ou projet 'env:id'), pour ce mois-ci ou par défaut :
 * la différence est prise ailleurs (ou remise ailleurs), là où on le dit.
 */
function changeLine(key, label, scope, cur, next, { fromShown = false, ym = thisMonth() } = {}) {
  const d = next - cur;
  if (!d) return;
  const when = ym === thisMonth() ? 'ce mois-ci' : 'en ' + M.monthName(ym);
  redistribute({
    dir: d > 0 ? 'take' : 'give', scope, ym, amount: Math.abs(d), exclude: [key],
    title: d > 0 ? `${label} : ${euro(d)} de plus` : `${label} : ${euro(-d)} de moins`,
    text: (d > 0 ? 'D’où prendre cet argent' : 'Où remettre cet argent') + (scope === 'month' ? `, ${when} seulement ?` : ', chaque mois ?') + ' Tu peux le répartir en plusieurs parts.',
    apply: (picks) => { M.applyMoves(ST, ym, scope, d > 0 ? 'take' : 'give', picks); if (fromShown) M.setLine(ST, ym, scope, key, next); else M.shiftLine(ST, ym, scope, key, d); },
    done: `${label} : ${euro(next)}${scope === 'month' ? ' ' + when : ' par mois'}.`,
  });
}
/** De l'argent attribué nulle part : où le mettre (ce mois-ci ou chaque mois). */
async function openFree(scope, amount, ym = thisMonth()) {
  if (!(amount > 0)) return;
  if (!scope && ym !== thisMonth()) scope = 'month'; // un mois à venir : ce qui s'y libère ne vaut que pour lui
  if (!scope) scope = await ask(`${euro(amount)} pas encore attribués`, 'Les répartir pour ce mois-ci seulement, ou chaque mois (ta répartition par défaut) ?', [{ value: 'month', label: 'Ce mois-ci seulement', kind: 'secondary' }, { value: 'default', label: 'Chaque mois' }, { value: null, label: 'Annuler', kind: 'link' }]);
  if (!scope) return;
  redistribute({ dir: 'give', scope, ym, amount, title: `${euro(amount)} à attribuer`, text: `Ce qui reste de ton salaire${scope === 'month' ? ' ce mois-ci' : ' chaque mois'}. Où le mettre ? Répartis-le en une ou plusieurs parts.`, apply: (picks) => M.applyMoves(ST, ym, scope, 'give', picks), done: 'C’est attribué.' });
}
/** Une sous-catégorie dépassée : d'où prendre la différence (ce mois-ci). */
function openOverspend(id) {
  const ym = thisMonth();
  const c = summary(ym).cats.find((x) => x.id === id);
  if (!c) return;
  const need = Math.max(0, c.spent - c.quota);
  if (!need) return toast('Pas de dépassement : rien à équilibrer.');
  redistribute({ dir: 'take', scope: 'month', amount: need, exclude: ['cat:' + id], withSaved: true,
    title: `${c.name} : ${euro(need)} de plus que prévu`, text: `${euro(c.spent)} dépensés pour ${euro(c.quota)} prévus. D’où prendre la différence ? Ce mois-ci seulement : le mois prochain, ${c.name} revient à son montant par défaut.`,
    apply: (picks) => M.coverOverspend(ST, ym, id, picks), done: 'Équilibré.' });
}
/** Ce qui est prévu dépasse le salaire : d'où prendre le manque (ce mois-ci). */
function openDeficit(ym = thisMonth()) {
  if (typeof ym !== 'string') ym = thisMonth();
  const now = ym === thisMonth();
  const d = M.monthPlan(ST, ym).deficit;
  if (!d) return toast('Ton salaire couvre tout ce qui est prévu.');
  redistribute({ dir: 'take', scope: 'month', ym, amount: d, withSaved: now, title: `Il manque ${euro(d)} ${now ? 'ce mois-ci' : 'en ' + M.monthName(ym)}`, text: 'Ce qui est prévu dépasse ton salaire. Choisis d’où prendre la différence, en une ou plusieurs parts.', apply: (picks) => M.applyMoves(ST, ym, 'month', 'take', picks) });
}
/** Un dépassement qui n'en est plus un : revenir au montant d'avant et dire où remettre l'argent. */
function openGiveBack(x) {
  const ym = thisMonth();
  redistribute({ dir: 'give', scope: 'month', amount: x.cents, exclude: ['cat:' + x.id],
    title: `${x.name} : revenir à ${euro(x.back)}`, text: `Tu avais ajouté de l’argent à ${x.name} pour un dépassement qui n’existe plus (${euro(x.spent)} dépensés). Où remettre les ${euro(x.cents)} ?`,
    apply: (picks) => M.giveBack(ST, ym, x.id, x.cents, picks), done: `${x.name} : ${euro(x.back)} ce mois-ci.` });
}
/** Après une suppression ou une correction de paiement : proposer de rendre ce qui ne sert plus. */
async function offerGiveBack() {
  const x = M.raisedBack(ST, OPS, thisMonth(), today())[0];
  if (!x) return;
  const r = await ask(`${x.name} : revenir à ${euro(x.back)} ?`, `Tu avais monté ce budget à ${euro(x.quota)} pour un dépassement. Avec ${euro(x.spent)} dépensés, ${euro(x.cents)} ne servent plus.`,
    [{ label: `Oui, et choisir où remettre ${euro(x.cents)}`, value: true }, { label: 'Garder tel quel', value: false, kind: 'secondary' }]);
  if (r) openGiveBack(x);
}

// ---------- répartition ----------
/** L'arbre tel qu'il serait avec cette répartition (sans rien enregistrer). */
function previewTree(split, ym) {
  const st = structuredClone(ST);
  M.applySplit(st, split, ym);
  return M.moneyTree(st, OPS, ym);
}
/** Changer le montant par défaut d'une sous-catégorie (tous les mois) : la différence est redistribuée. */
async function editDefault(c) {
  const v = await askAmount(`${c.name} : montant par défaut`, 'Le même chaque mois. Un dépassement un mois ne le change pas. Ensuite tu choisis où prendre ou remettre la différence.', c.quota ? (c.quota / 100).toLocaleString('fr-FR') : '', { zero: true });
  if (typeof v !== 'number') return;
  changeLine('cat:' + c.id, c.name, 'default', c.quota || 0, v);
}
/** Changer le salaire : la différence est remise (ou prise) là où on le dit, par défaut. */
async function editSalary() {
  const old = ST.profile.salary || 0;
  const v = await askAmount('Ton salaire net par mois', 'Le montant qui arrive sur ton compte chaque mois.', old ? (old / 100).toLocaleString('fr-FR') : '');
  if (v) await applySalary(v);
}
async function applySalary(v) {
  const old = ST.profile.salary || 0;
  if (v === old) return;
  ST.profile.salary = v;
  await saveState();
  if (!old || !ST.profile.onboarded) return render(true);
  const d = v - old;
  if (d > 0) redistribute({ dir: 'give', scope: 'default', amount: d, title: `${euro(d)} de plus chaque mois`, text: 'Où mettre cet argent, chaque mois ? Répartis-le en une ou plusieurs parts.', apply: (picks) => M.applyMoves(ST, thisMonth(), 'default', 'give', picks), done: 'Salaire mis à jour.' });
  else redistribute({ dir: 'take', scope: 'default', amount: -d, title: `${euro(-d)} de moins chaque mois`, text: 'D’où prendre cet argent, chaque mois ? Répartis-le en une ou plusieurs parts.', apply: (picks) => M.applyMoves(ST, thisMonth(), 'default', 'take', picks), done: 'Salaire mis à jour.' });
}
S.repartition = () => {
  const ym = thisMonth();
  // la répartition par défaut : sans les changements de ce mois-ci seulement
  const dst = structuredClone(ST);
  if (dst.months[ym]) for (const k of ['adjust', 'saveCut', 'saveAdj', 'cover', 'raised']) delete dst.months[ym][k];
  const mp = M.monthPlan(dst, ym);
  const tree = M.moneyTree(dst, OPS, ym);
  const cats = (fam) => ST.cats.filter((c) => c.fam === fam && M.isSpendCat(c));
  const envName = (id) => (M.env(ST, id) || {}).name || id;
  const fams = M.families(ST);
  const catLine = (c) => item(c.name, [M.recMonthly(ST, c.id) ? 'paiement fixe' : null, M.smoothQuota(ST, c.id, ym) ? `+ ${euro(M.smoothQuota(ST, c.id, ym))} lissés` : null, mp.annByCat[c.id] ? `+ ${euro(mp.annByCat[c.id])} de dépenses à venir` : null].filter(Boolean).join(' · ') || null, euro(c.quota || 0), () => editDefault(c));
  const famSec = (f, n) => h('section', { class: 'card' },
    h('div', { class: 'between' }, h('h3', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor(f.id)}` }), `${n}. ${f.name}`), h('span', { class: 'amt' }, euro(mp.famTot[f.id] || 0))),
    h('ul', { class: 'list' }, cats(f.id).map(catLine)),
    h('button', { class: 'link', onclick: () => go('catEdit', { fam: f.id }) }, '+ Ajouter une sous-catégorie'));
  return [
    backBar(prevLabel()),
    ...title('Ma répartition par défaut', 'La même chaque mois. Touche une ligne pour changer son montant : tu choisis ensuite où prendre ou remettre la différence. Un dépassement un mois ne change rien ici.'),
    h('section', { class: 'card' },
      h('div', { class: 'between' }, h('span', { class: 'muted' }, 'Ton salaire net par mois'), h('button', { class: 'link', onclick: editSalary }, mp.salary ? euro(mp.salary) : 'Indiquer'))),
    mp.salary ? h('section', { class: 'card tree-card' }, sankey(tree, { onNode: explainNode })) : null,
    famSec(fams.find((f) => f.id === 'oblig') || fams[0], 1),
    h('section', { class: 'card' },
      h('div', { class: 'between' }, h('h3', { class: 'famname' }, h('span', { class: 'sw', style: `background:${partColor('epargne')}` }), '2. Épargne'), h('span', { class: 'amt' }, euro(mp.savings))),
      h('p', { class: 'small' }, 'Un projet avec un objectif et une date : (objectif − déjà de côté) ÷ mois restants. Sans date : son montant fixe.'),
      mp.projects.length ? h('ul', { class: 'list' }, mp.projects.map((p) => item(envName(p.id), (M.env(ST, p.id) || {}).end ? 'calculé depuis son objectif' : 'montant fixe', euro(p.cents), () => go('env', { id: p.id })))) : h('p', { class: 'small' }, 'Aucun projet pour l’instant.'),
      h('button', { class: 'link', onclick: () => go('projetNew') }, '+ Nouveau projet d’épargne')),
    fams.filter((f) => f.id !== 'oblig').map((f, i) => famSec(f, i + 3)),
    mp.free ? h('section', { class: 'todo' }, h('p', { class: 't' }, `${euro(mp.free)} de ton salaire ne sont attribués nulle part chaque mois.`), h('button', { class: 'strong inline', onclick: () => openFree('default', mp.free) }, 'Répartir')) : null,
    mp.deficit ? h('section', { class: 'todo' }, h('p', { class: 't' }, `Il manque ${euro(mp.deficit)} chaque mois : ce qui est prévu dépasse ton salaire.`), h('button', { class: 'strong inline', onclick: () => redistribute({ dir: 'take', scope: 'default', amount: mp.deficit, title: `Il manque ${euro(mp.deficit)} chaque mois`, apply: (picks) => M.applyMoves(ST, ym, 'default', 'take', picks) }) }, 'Où le prendre ?')) : null,
    h('button', { class: 'secondary', onclick: () => go('famEdit', {}) }, '+ Nouvelle catégorie'),
    h('button', { class: 'link', onclick: () => go('cats') }, 'Gérer mes catégories'),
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
/** Anneau de progression (0–100 %). */
function ring(pct, size = 56, col = 'var(--accent)') {
  const r = 15.9155, p = Math.max(0, Math.min(100, pct));
  const box = h('span', { class: 'ring', style: `width:${size}px;height:${size}px`, 'aria-hidden': 'true' });
  box.innerHTML = `<svg viewBox="0 0 42 42" width="${size}" height="${size}"><circle r="${r}" cx="21" cy="21" fill="none" stroke="var(--soft)" stroke-width="5"/><circle r="${r}" cx="21" cy="21" fill="none" stroke="${col}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${p} ${100 - p}" stroke-dashoffset="25"/><text x="21" y="24.5" text-anchor="middle" font-size="9" font-weight="700" fill="currentColor">${Math.round(p)}%</text></svg>`;
  return box;
}
/** D'où vient l'argent d'une enveloppe : un petit badge par livret, et ce qui n'est placé nulle part. */
function whereChips(key, saved) {
  const accs = (ST.accounts || []).filter((a) => ((a.alloc || {})[key] || 0) > 0);
  const free = (saved || 0) - M.placedOf(ST, key);
  if (!accs.length && free <= 0) return null;
  return h('span', { class: 'wchips' },
    accs.map((a) => h('span', { class: 'wchip', style: `--c:${accCol((ST.accounts || []).indexOf(a))}` }, `${a.name} ${euro(a.alloc[key])}`)),
    free > 0 ? h('span', { class: 'wchip none' }, `pas placé ${euro(free)}`) : null);
}
/** L'épargne du mois à virer, par livret, avec « C'est fait ». */
/** « C'est fait, j'ai fait les virements » : chaque projet et chaque cagnotte reçoit sa part du mois. */
function markSaved(ym, plan = M.savingsPlan(ST, OPS, ym)) {
  for (const p of plan.parts) {
    if (p.annual) { const a = annualById(p.annual); if (a) { a.saved = (a.saved || 0) + p.cents; M.holderMoved(ST, 'ann:' + a.id, p.cents); } }
    else { const e = M.env(ST, p.id); if (e) { e.saved = (e.saved || 0) + p.cents; M.holderMoved(ST, 'env:' + p.id, p.cents); } }
  }
  ST.months[ym] = { ...(ST.months[ym] || {}), saved: true, savedTotal: plan.total, savedParts: plan.parts };
}
function monthlySavingSheet() {
  const ym = thisMonth();
  const plan = M.savingsPlan(ST, OPS, ym);
  const mo = ST.months[ym] || {};
  const nameOf = (p) => (p.annual ? (annualById(p.annual) || {}).name : (M.env(ST, p.id) || {}).name) || '?';
  const by = new Map();
  for (const p of plan.parts) {
    const x = M.holderByKey(ST, p.annual ? 'ann:' + p.annual : 'env:' + p.id);
    const a = x && accById(x.h.account);
    const k = a ? `Vers ${a.name}` : 'Livret pas encore choisi';
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(p);
  }
  sheet([
    h('h2', null, mo.saved ? `Fait : ${euro(mo.savedTotal || 0)} mis de côté` : `Ce mois-ci : ${euro(plan.total)} à mettre de côté`),
    [...by].map(([k, list]) => [h('p', { class: 'kicker', style: 'margin-top:10px' }, `${k} · ${euro(list.reduce((t, p) => t + p.cents, 0))}`),
      h('ul', { class: 'list' }, list.map((p) => item(nameOf(p), p.annual ? 'dépense à venir' : 'projet', euro(p.cents))))]),
    mo.saved ? null : h('button', { onclick: async () => {
      markSaved(ym, plan);
      await saveState(); closeOverlay(); toast('Bravo ! Ton épargne avance.'); render(true);
    } }, 'C’est fait, j’ai fait les virements'),
    h('button', { class: 'link', onclick: () => closeOverlay() }, 'Fermer'),
  ]);
}
/** Une carte « projet » de l'onglet Épargne. */
function projectCard(e, ym) {
  const target = e.kind === 'coussin' ? (e.target || M.cushionTarget(ST)) : e.target || 0;
  const monthly = M.potMonthly(ST, e, ym);
  const pct = target ? (M.progressOf(e) / target) * 100 : 0;
  const late = M.goalLate(e, ym);
  const sub = late ? `Date passée : il manque ${euro(late)}` : target && M.progressOf(e) >= target && e.kind !== 'coussin' ? 'Objectif atteint 🎉' : e.end ? `${euro(monthly)} par mois · jusqu’en ${M.monthName(e.end, true)}` : monthly ? `${euro(monthly)} par mois` : target ? 'Pas de date : fixe-en une pour le lisser' : 'Rien chaque mois pour l’instant';
  return h('button', { class: 'card proj', onclick: () => go('env', { id: e.id }) },
    target ? ring(pct) : h('span', { class: 'ring empty' }, icon('epargne', 24)),
    h('span', { class: 'proj-txt' },
      h('strong', null, e.name),
      h('span', { class: 'amt' }, target ? `${euro(e.saved || 0)} / ${euro(target)}` : euro(e.saved || 0)),
      h('span', { class: 'small' }, sub),
      whereChips('env:' + e.id, e.saved)));
}
/** Une carte « dépense à venir » : cagnotte d'une dépense annuelle, ou réserve lissée du gaz. */
function annualCard(a, ym) {
  const isVar = a.repeat === 'variable';
  const next = isVar ? M.predictBills(a, 1)[0] : null;
  const have = isVar ? Math.max(0, M.smoothReserve(a, ym)) : Math.max(0, a.saved || 0);
  const goal = isVar ? (next ? next.cents : 0) : a.cents;
  const monthly = isVar ? M.smoothAvg(a, ym) : a.st.monthly;
  return h('button', { class: 'card proj', onclick: () => go('annuelEdit', { id: a.id }) },
    ring(goal ? (have / goal) * 100 : 100, 56, 'var(--f-peach)'),
    h('span', { class: 'proj-txt' },
      h('strong', null, a.name),
      h('span', { class: 'amt' }, `${euro(have)} / ${euro(goal)}`),
      h('span', { class: 'small' }, isVar ? `Réserve lissée · ${euro(monthly)} par mois · prochaine facture ${next ? (next.known ? 'le ' : 'vers le ') + frDate(next.date) : ''}` : `${euro(monthly)} par mois · ${dueText(a, ym)}`),
      h('span', { class: 'small' }, `Rangée dans ${(M.catById(ST, M.annualCat(ST, a)) || { name: '?' }).name}`),
      isVar ? h('span', { class: 'wchips' }, h('span', { class: 'wchip none' }, 'sur ton compte courant')) : whereChips('ann:' + a.id, a.saved)));
}
S.epargne = () => {
  const ym = thisMonth();
  const envs = ST.envelopes;
  const anns = M.annualsByUrgency(ST, ym);
  const tot = M.debtTotals(ST);
  const accs = ST.accounts || [];
  const totalSaved = envs.reduce((t, e) => t + (e.saved || 0), 0) + anns.filter((a) => a.repeat !== 'variable').reduce((t, a) => t + Math.max(0, a.saved || 0), 0);
  const placed = accs.map((a, i) => ({ a, i, c: Object.values(a.alloc || {}).reduce((t, x) => t + x, 0) })).filter((x) => x.c > 0);
  const unplaced = Math.max(0, totalSaved - placed.reduce((t, x) => t + x.c, 0));
  const scale = Math.max(1, placed.reduce((t, x) => t + x.c, 0) + unplaced);
  const plan = M.savingsPlan(ST, OPS, ym);
  return [
    h('header', { class: 'top' }, h('div', null, h('h1', null, 'Épargne'))),
    h('section', { class: 'hero sav' },
      h('p', { class: 'hk' }, 'Tout ce que tu as mis de côté'),
      h('p', { class: 'huge' }, euro(totalSaved)),
      h('div', { class: 'stack' }, placed.map((x) => h('span', { style: `width:${(x.c / scale) * 100}%;background:${accCol(x.i)}` })), unplaced ? h('span', { class: 'un', style: `width:${(unplaced / scale) * 100}%` }) : null),
      h('div', { class: 'stack-leg' }, placed.map((x) => h('button', { class: 'sl', onclick: () => go('livret', { id: x.a.id }) }, h('i', { style: `background:${accCol(x.i)}` }), `${x.a.name} ${euro(x.c)}`)),
        unplaced ? h('span', { class: 'sl' }, h('i', { class: 'un' }), `pas placé ${euro(unplaced)}`) : null),
      plan.total ? h('button', { class: 'hbtn', onclick: monthlySavingSheet }, (ST.months[ym] || {}).saved ? `Ce mois-ci : ${euro((ST.months[ym] || {}).savedTotal || 0)} mis de côté ✓` : `Prévu ce mois-ci : ${euro(plan.total)} · voir les virements`) : null),
    h('div', { class: 'between sec' }, h('h2', null, 'Mes projets'), h('button', { class: 'link', onclick: () => go('projetNew') }, '+ Nouveau')),
    h('div', { class: 'projs' }, envs.map((e) => projectCard(e, ym))),
    anns.length ? [h('div', { class: 'between sec' }, h('h2', null, 'Mes dépenses à venir'), h('button', { class: 'link', onclick: () => go('annuelEdit', {}) }, '+ Nouvelle')),
      h('div', { class: 'projs' }, anns.map((a) => annualCard(a, ym)))] : null,
    h('div', { class: 'between sec' }, h('h2', null, 'Mes livrets'), h('button', { class: 'link', onclick: () => go('livretNew') }, '+ Ajouter')),
    accs.length ? h('section', { class: 'card' }, h('ul', { class: 'list' }, accs.map((a) => { const v = accView(a); return item(a.name, v.status === 'ok' ? 'Tout colle ✓' : v.status === 'libre' ? `${euro(v.gap)} sans but` : `il manque ${euro(-v.gap)}`, euro(v.balance), () => go('livret', { id: a.id })); })))
      : h('p', { class: 'small' }, 'Ajoute tes livrets (Livret A, LDDS…) et ton compte courant : tu verras d’où vient chaque euro de tes projets.'),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('cats') }, 'Gérer mes catégories'),
      h('button', { class: 'link', onclick: () => go('attente') }, `Avances et prêts${tot.open.length ? ` · on me doit ${euro(tot.owed)}, je dois ${euro(tot.owe)}` : ''}`)),
  ];
};
/**
 * Objectif ou date d'un projet changés : le montant par mois des mois restants est recalculé. S'il monte,
 * la différence est prise (ou remise) là où on le dit.
 */
async function changeGoal(e, patch) {
  const ym = thisMonth();
  const before = M.potMonthly(ST, e, ym);
  if (typeof patch === 'function') patch(); else Object.assign(e, patch);
  const after = M.potMonthly(ST, e, ym);
  const diff = after - before;
  await saveState();
  if (!diff) { toast('C’est noté.'); return render(true); }
  redistribute({ dir: diff > 0 ? 'take' : 'give', scope: 'default', amount: Math.abs(diff), exclude: ['env:' + e.id],
    title: `${e.name} : ${euro(after)} par mois au lieu de ${euro(before)}`,
    text: diff > 0 ? `D’où prendre les ${euro(diff)} de plus chaque mois${e.end ? ` jusqu’en ${M.monthName(e.end, true)}` : ''} ? Répartis-les en une ou plusieurs parts.` : `Où remettre les ${euro(-diff)} libérés chaque mois ? Répartis-les en une ou plusieurs parts.`,
    apply: (picks) => M.applyMoves(ST, ym, 'default', diff > 0 ? 'take' : 'give', picks), done: `${e.name} : ${euro(after)} par mois.` });
}
async function askEnd(e) {
  const inp = h('input', { type: 'month', min: thisMonth(), value: e.end || M.addMonths(thisMonth(), 11) });
  const r = await new Promise((resolve) => {
    sheet([h('h2', null, 'Pour quand ?'), h('p', null, 'Le mois où tu veux avoir atteint l’objectif.'), inp,
      h('button', { onclick: () => closeOverlay(inp.value || null) }, 'Valider'),
      h('button', { class: 'link', onclick: () => closeOverlay(null) }, 'Annuler')]);
    overlayResolve = resolve;
  });
  if (!r) return;
  await changeGoal(e, { end: r === '-' ? undefined : r });
}
/** Passer un projet en « montant fixe par mois » : on part du montant actuel, la différence est redistribuée. */
async function toFixed(e) {
  const cur = M.potMonthly(ST, e, thisMonth());
  const c = await askAmount('Combien chaque mois ?', 'Un montant fixe, sans date de fin. Le montant visé reste là comme plafond (facultatif).', cur ? (cur / 100).toLocaleString('fr-FR') : '', { zero: true });
  if (typeof c !== 'number') return;
  await changeGoal(e, { end: undefined, monthly: c || 0 });
}
/** Passer un projet en « objectif + date » : l'app recalcule le montant par mois. */
async function toGoal(e) {
  let target = e.target;
  if (!target) {
    target = await askAmount('Montant visé', 'Combien veux-tu avoir mis de côté au total ?', '');
    if (!target) return;
  }
  const inp = h('input', { type: 'month', min: thisMonth(), value: M.addMonths(thisMonth(), 11) });
  const r = await new Promise((resolve) => {
    sheet([h('h2', null, 'Pour quand ?'), h('p', null, 'Le mois où tu veux avoir atteint l’objectif.'), inp,
      h('button', { onclick: () => closeOverlay(inp.value || null) }, 'Valider'),
      h('button', { class: 'link', onclick: () => closeOverlay(null) }, 'Annuler')]);
    overlayResolve = resolve;
  });
  if (!r) return;
  await changeGoal(e, { target, end: r, monthly: 0 });
}
S.env = ({ id }) => {
  const e = M.env(ST, id);
  if (!e) return [backBar(prevLabel()), h('p', null, 'Projet supprimé.')];
  const ym = thisMonth();
  const target = e.kind === 'coussin' ? (e.target || M.cushionTarget(ST)) : e.target || 0;
  const monthly = M.potMonthly(ST, e, ym);
  const mo = ST.months[ym] || {};
  const thisPart = (M.monthPlan(ST, ym).projects.find((p) => p.id === e.id) || { cents: 0 }).cents;
  const goalMode = !!(e.target && e.end);
  const late = M.goalLate(e, ym);
  const adv = M.envelopeAdvice(e, ym);
  const move = async (sign) => {
    const c = await askAmount(sign > 0 ? 'Combien as-tu ajouté ?' : 'Combien as-tu retiré ?', sign > 0 ? 'Un virement en plus vers ton livret pour ce projet.' : goalMode ? 'Pour une dépense de ce projet, classe plutôt le paiement « Payé avec mon épargne » : l’objectif suit. Un retrait, lui, devra être remis d’ici la date.' : null);
    if (!c) return;
    // un projet daté recalcule son montant par mois : la différence est prise (ou remise) là où on le dit
    await changeGoal(e, () => { const before = e.saved || 0; e.saved = Math.max(0, before + sign * c); M.holderMoved(ST, 'env:' + e.id, e.saved - before); });
  };
  return [
    backBar(prevLabel()),
    ...title(e.name),
    h('section', { class: 'card center' },
      target ? ring((M.progressOf(e) / target) * 100, 120) : null,
      h('p', { class: 'big' }, euro(e.saved || 0)),
      target ? h('p', { class: 'muted' }, `sur ${euro(target)}`) : null,
      M.isGoal(e) && e.spent ? h('p', { class: 'small' }, `+ ${euro(e.spent)} déjà dépensés pour ce projet (payés avec cette épargne) : ils comptent dans l’objectif.`) : null),
    h('section', { class: 'card' },
      h('h3', null, 'Comment je mets de côté'),
      e.kind === 'coussin' ? null : h('div', { class: 'seg', role: 'group', 'aria-label': 'Façon de mettre de côté' },
        h('button', { class: goalMode ? 'on' : '', 'aria-pressed': String(goalMode), onclick: () => !goalMode && toGoal(e) }, 'Objectif + date'),
        h('button', { class: !goalMode ? 'on' : '', 'aria-pressed': String(!goalMode), onclick: () => goalMode && toFixed(e) }, 'Montant par mois')),
      h('ul', { class: 'list' },
        goalMode || e.kind === 'coussin' ? item('Montant visé', e.kind === 'coussin' && !e.target ? `proposé : 3 mois d’obligatoire` : goalMode ? null : 'facultatif : l’app s’arrête quand il est atteint', target ? euro(target) : goalMode ? 'à fixer' : '—', async () => {
          const c = await askAmount('Montant visé', e.kind === 'coussin' ? `Proposé : ${euro(M.cushionTarget(ST))} (3 mois d’obligatoire).` : null, target ? (target / 100).toLocaleString('fr-FR') : '');
          if (c) await changeGoal(e, { target: c });
        }) : null,
        goalMode ? item('Pour quand ?', null, cap(M.monthName(e.end, true)), () => askEnd(e)) : null,
        !goalMode ? item('Chaque mois', 'sans date de fin', e.monthly ? euro(e.monthly) : '—', async () => {
          const c = await askAmount('Combien chaque mois ?', 'Mets 0 pour ne rien y ajouter chaque mois.', e.monthly ? (e.monthly / 100).toLocaleString('fr-FR') : '', { zero: true });
          if (typeof c === 'number') await changeGoal(e, { monthly: c || 0 });
        }) : null,
        e.kind === 'coussin' && !e.end ? item('Ou une date', 'pour calculer le montant par mois', 'à fixer', () => askEnd(e)) : null),
      late ? h('section', { class: 'todo' }, h('p', { class: 't' }, `La date (${M.monthName(e.end, true)}) est passée : il manque ${euro(late)} pour l’objectif.`),
        h('p', null, 'Rien n’est plus mis de côté pour ce projet. Choisis une nouvelle date, passe en montant par mois, ou baisse l’objectif.'),
        h('div', { class: 'row' }, h('button', { class: 'strong inline', onclick: () => askEnd(e) }, 'Nouvelle date'))) : null,
      !late && target && M.progressOf(e) >= target && e.kind !== 'coussin' ? h('p', { class: 'msg ok' }, `Objectif atteint 🎉${e.saved ? ` ${euro(e.saved)} de côté.` : ''}`) : h('p', { class: 'msg ' + (monthly ? 'ok' : '') }, goalMode && target ? (monthly ? `${euro(monthly)} par mois pendant ${plural(M.monthsBetween(ym, e.end) + 1, 'mois', 'mois')} : c’est ce qui apparaît dans l’arbre, branche Épargne.` : 'Objectif atteint 🎉') : monthly ? `${euro(monthly)} par mois, dans l’arbre.` : 'Rien chaque mois pour l’instant. Ajoute un montant par mois, ou mets-y de l’argent quand tu veux avec « J’ai ajouté ».')),
    !mo.saved ? h('section', { class: 'card' },
      h('h3', null, 'Ce mois-ci'),
      h('ul', { class: 'list' }, item('Mettre plus (ou moins) ce mois-ci', thisPart !== monthly ? `au lieu de ${euro(monthly)} prévus` : 'sans changer le montant habituel', euro(thisPart), async () => {
        const v = await askAmount(`${e.name} : ce mois-ci`, 'Combien mettre de côté ce mois-ci ? Si c’est plus, tu choisis d’où prendre la différence (une rentrée d’argent en plus, une catégorie…). Le mois prochain, ça revient au montant habituel.', (thisPart / 100).toLocaleString('fr-FR'), { zero: true });
        if (typeof v === 'number') changeLine('env:' + e.id, e.name, 'month', thisPart, v, { fromShown: true });
      }))) : null,
    accountLine('env:' + e.id, e.name),
    h('div', { class: 'row' }, h('button', { class: 'secondary', onclick: () => move(1) }, 'J’ai ajouté'), h('button', { class: 'secondary', onclick: () => move(-1) }, 'J’ai retiré')),
    h('section', { class: 'card' }, h('h3', null, adv.where), h('p', null, rich(adv.text))),
    h('button', { class: 'link', onclick: async () => {
      const n = await askText('Nom du projet', e.name);
      if (n) { e.name = n.slice(0, 30); await saveState(); render(true); }
    } }, 'Renommer'),
    e.kind === 'invest' ? h('button', { class: 'link', onclick: () => { nav.tab = 'investir'; nav.stack = []; render(); } }, 'Aller dans Investir') : null,
    h('button', { class: 'danger', onclick: async () => {
      const freed = M.potMonthly(ST, e, ym);
      if (!(await ask(`Supprimer « ${e.name} » ?`, [e.kind === 'coussin' ? 'C’est ton coussin de sécurité : l’argent pour les imprévus. Tu pourras recréer un projet plus tard.' : null, freed ? `Ses ${euro(freed)} par mois iront où tu le diras.` : null].filter(Boolean).join(' ') || null, [{ label: 'Supprimer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]))) return;
      let to = null;
      if (e.saved > 0) {
        const others = ST.envelopes.filter((x) => x.id !== id);
        to = await ask(`Et les ${euro(e.saved)} déjà mis de côté ?`, 'Ils peuvent rejoindre un autre projet. Sinon, ils ne sont plus comptés dans ton épargne (sur ton livret, ils deviennent de l’argent sans but).',
          [...others.map((x) => ({ label: `Dans « ${x.name} »`, value: x.id, kind: 'secondary' })), { label: 'Plus dans mon épargne', value: '-', kind: 'secondary' }, { label: 'Annuler', value: null, kind: 'link' }]);
        if (!to) return;
      }
      M.removeEnvelope(ST, id, to && to !== '-' ? to : null);
      await saveState(); back();
      if (freed > 0) redistribute({ dir: 'give', scope: 'default', amount: freed, exclude: ['env:' + id], title: `${euro(freed)} libérés chaque mois`, text: `« ${e.name} » est supprimé. Où mettre ce qu’il recevait chaque mois ? Répartis-le en une ou plusieurs parts.`, apply: (picks) => M.applyMoves(ST, thisMonth(), 'default', 'give', picks), done: 'C’est réparti.' });
    } }, 'Supprimer ce projet'),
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
/**
 * Une nouvelle enveloppe directement depuis un livret : un nom, et (facultatif) le montant qui est déjà dessus
 * pour elle. Elle apparaît dans Épargne, sans rien demander chaque mois.
 */
async function newEnvelopeOn(acc, preset = null) {
  const name = h('input', { id: 'nen', maxlength: '30', placeholder: 'Vacances, cadeau de Noël, déménagement…', autocomplete: 'off' });
  const amt = amountInput('nea', preset || 0);
  const r = await new Promise((resolve) => {
    sheet([h('h2', null, `Nouvelle enveloppe sur ${acc.name}`),
      h('p', null, 'Donne-lui un nom. Elle apparaîtra dans Épargne, sans montant à mettre chaque mois : tu pourras en ajouter un plus tard si tu veux.'),
      h('label', null, 'Pour quoi ?', name),
      preset ? h('p', { class: 'small' }, `Les ${euro(preset)} sans but de ce livret iront dedans.`) : h('label', null, 'Montant déjà sur ce livret pour elle (€, facultatif)', amt),
      h('button', { onclick: () => closeOverlay({ n: name.value.trim(), c: preset || readAmount('nea') || 0 }) }, 'Créer'),
      h('button', { class: 'link', onclick: () => closeOverlay(null) }, 'Annuler')]);
    overlayResolve = resolve;
    setTimeout(() => name.focus(), 50);
  });
  if (!r) return null;
  if (!r.n) { toast('Donne un nom à l’enveloppe.'); return null; }
  if (ST.envelopes.some((x) => x.name.toLowerCase() === r.n.toLowerCase())) { toast(`« ${r.n} » existe déjà : choisis-la dans la liste.`); return null; }
  const e = { id: 'e-' + uid().slice(0, 8), kind: 'pot', name: cap(r.n), saved: 0, monthly: 0 };
  ST.envelopes.push(e);
  const key = 'env:' + e.id;
  if (acc.kind !== 'courant') M.placeHolder(ST, key, acc.id);
  if (r.c > 0) { if (preset) M.adjustInAccount(ST, acc, key, r.c); else M.allocate(ST, acc, key, r.c); }
  await saveState();
  toast(`Enveloppe « ${e.name} » créée${r.c ? ` avec ${euro(r.c)}` : ''}. Elle est aussi dans Épargne.`);
  render(true);
  return e;
}
async function editAlloc(acc, key) {
  const x = M.holderByKey(ST, key);
  if (!x) return;
  const cur = (acc.alloc || {})[key] || 0;
  const free = (x.h.saved || 0) - M.placedOf(ST, key);
  const v = await askAmount(`${x.label} sur ${acc.name}`, `Combien de « ${x.label} » est sur ce compte ? L’onglet Épargne se met à jour avec ce montant${free > 0 ? ` (${euro(free)} pas encore placés seront utilisés d’abord)` : ''}. Mets 0 pour l’enlever.`, cur ? (cur / 100).toLocaleString('fr-FR') : '', { zero: true });
  if (typeof v !== 'number') return;
  M.allocate(ST, acc, key, v);
  if (!x.h.account && acc.kind !== 'courant' && v > 0) M.placeHolder(ST, key, acc.id);
  await saveState();
  toast(`« ${x.label} » : ${euro(x.h.saved || 0)} en tout.`);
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
  const pickHolder = (title, text, list) => ask(title, text, [...list.map((x) => ({ label: `${x.label} · ${euro(x.h.saved || 0)}`, value: x.key, kind: 'secondary' })), { label: '+ Nouvelle enveloppe', value: '+', kind: 'link' }, { label: 'Annuler', value: null, kind: 'link' }]);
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
        const r = await pickHolder('Attribuer un montant', 'Choisis l’enveloppe, puis le montant qui est sur ce compte : librement, même si elle en demande plus. Ou crée une nouvelle enveloppe.', choices);
        if (r === '+') return newEnvelopeOn(acc);
        if (r) await editAlloc(acc, r);
      } }, '+ Attribuer un montant d’une enveloppe'),
      h('button', { class: 'link', onclick: () => newEnvelopeOn(acc) }, '+ Nouvelle enveloppe sur ce livret')),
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
            if (r === '+') return newEnvelopeOn(acc, v.gap);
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
S.potNew = () => S.projetNew();
S.projetNew = ({ mode = 'fixed' } = {}) => {
  const fixed = mode !== 'goal';
  const name = h('input', { id: 'pn', placeholder: 'Voyage, permis, voiture, imprévus…', maxlength: '30', autocomplete: 'off' });
  const date = h('input', { id: 'pd', type: 'month', min: thisMonth(), value: M.addMonths(thisMonth(), 11) });
  const hint = h('p', { class: 'msg ok' });
  const upd = () => {
    if (fixed) { const m = readAmount('pm'); hint.textContent = m ? `${euro(m)} mis de côté chaque mois, sans date de fin. Tu peux le changer quand tu veux.` : 'Rien chaque mois pour l’instant : le projet est créé, tu y mettras de l’argent quand tu voudras.'; return; }
    const c = readAmount('pt'), d = date.value;
    hint.textContent = c && d ? `Soit ${euro(M.potMonthly(ST, { target: c, end: d, saved: 0 }, thisMonth()))} par mois pendant ${plural(M.monthsBetween(thisMonth(), d) + 1, 'mois', 'mois')}. C’est ce montant qui apparaîtra dans l’arbre, branche Épargne.` : 'Indique le montant et la date : l’app calcule le montant par mois.';
  };
  const tgt = amountInput('pt', 0);
  const per = amountInput('pm', 0);
  for (const el of [tgt, date, per]) { el.addEventListener('input', upd); el.addEventListener('change', upd); }
  setTimeout(upd, 0);
  const keepName = () => { const v = name.value; replace('projetNew', { mode: fixed ? 'goal' : 'fixed' }); setTimeout(() => { const n = document.getElementById('pn'); if (n) n.value = v; }, 0); };
  return [
    backBar(prevLabel()),
    ...title('Nouveau projet d’épargne', fixed ? 'Un nom, et si tu veux un montant chaque mois, sans date butoir. Tu peux aussi ne rien y mettre pour l’instant.' : 'Un montant à atteindre et une date : l’app calcule combien mettre de côté chaque mois.'),
    h('label', null, 'Pour quoi ?', name),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Façon de mettre de côté' },
      h('button', { class: !fixed ? 'on' : '', 'aria-pressed': String(!fixed), onclick: () => fixed && keepName() }, 'Objectif + date'),
      h('button', { class: fixed ? 'on' : '', 'aria-pressed': String(fixed), onclick: () => !fixed && keepName() }, 'Montant par mois')),
    fixed ? h('label', null, 'Combien chaque mois ? (€, facultatif)', per) : null,
    fixed ? null : h('label', null, 'Montant visé (€)', tgt),
    fixed ? null : h('label', null, 'Pour quand ?', date),
    hint,
    h('button', { onclick: async () => {
      const nm = name.value.trim();
      const e = { id: 'e-' + uid().slice(0, 8), kind: 'pot', name: cap(nm), saved: 0 };
      if (fixed) {
        if (!nm) return toast('Donne un nom au projet.');
        e.monthly = readAmount('pm') || 0;
      } else {
        const c = readAmount('pt');
        if (!nm || !c || !date.value) return toast('Indique un nom, un montant et une date.');
        Object.assign(e, { target: c, end: date.value });
      }
      // un projet du même nom : s'il est encore vide (comme « Voyage » au départ), on le complète ; sinon on le dit
      const same = ST.envelopes.find((x) => x.name.toLowerCase() === e.name.toLowerCase());
      if (same && ((same.saved || 0) > 0 || same.target || same.monthly)) return toast(`« ${same.name} » existe déjà : ouvre-le dans Épargne pour le changer.`);
      if (same) { Object.assign(same, { target: e.target, end: e.end, monthly: e.monthly || 0 }); e.id = same.id; Object.assign(e, same); }
      else ST.envelopes.push(e);
      await saveState(); back();
      const m = M.potMonthly(ST, M.env(ST, e.id), thisMonth());
      if (m > 0) redistribute({ dir: 'take', scope: 'default', amount: m, exclude: ['env:' + e.id], title: `${e.name} : ${euro(m)} par mois`, text: `D’où prendre ces ${euro(m)} chaque mois${e.end ? ` jusqu’en ${M.monthName(e.end, true)}` : ''} ? Répartis-les en une ou plusieurs parts.`, apply: (picks) => M.applyMoves(ST, thisMonth(), 'default', 'take', picks), done: 'Projet ajouté : il apparaît dans l’arbre.' });
      else toast('Projet ajouté.');
    } }, 'Créer'),
  ];
};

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
  const tips = M.coach(ST, OPS, ym);
  const plan = M.savingsPlan(ST, OPS, ym);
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
  const putIn = ST.envelopes.filter((e) => e.kind === 'invest').reduce((t, e) => t + (e.saved || 0), 0);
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
    return [prog, ...title('Depuis quel mois travailles-tu ?', 'Ça aide l’app à comprendre tes premiers mois.'), m,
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
  const split = M.proposeSplit(ST, OPS, thisMonth());
  const pst = structuredClone(ST); M.applySplit(pst, split, thisMonth());
  const pp = M.monthPlan(pst, thisMonth());
  return [prog, ...title('Ta répartition', 'Voici comment l’app propose de partager ton salaire chaque mois. Touche une branche pour savoir à quoi elle sert.'),
    h('section', { class: 'card tree-card' }, sankey(previewTree(split, thisMonth()), { onNode: explainNode })),
    h('section', { class: 'card' }, h('ul', { class: 'list' },
      item('Obligatoire', 'loyer, énergie, courses, dépenses annuelles…', euro(pp.oblig)),
      item('Épargne', 'ton coussin de sécurité, puis tes projets', euro(pp.savings)),
      item('Loisirs', 'shopping, restos, sorties, plaisirs…', euro(pp.loisirs)))),
    h('p', { class: 'small' }, 'Point de départ : la règle 50/30/20. Tu pourras tout changer dans Réglages › Ma répartition par défaut.'),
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
  h('p', { class: 'kicker grp' }, 'Mon budget'),
  h('section', { class: 'card', style: 'padding-top:6px;padding-bottom:6px' }, h('ul', { class: 'list' },
    item('Mon salaire et ma répartition par défaut', ST.profile.salary ? euro(ST.profile.salary) + ' par mois' : null, null, () => go('repartition')),
    item('Mes catégories et sous-catégories', `${M.families(ST).length + 1} catégories · ${ST.cats.length} sous-catégories`, null, () => go('cats')),
    item('Mes paiements récurrents', ST.recurrents.filter((r) => r.active).length ? `${ST.recurrents.filter((r) => r.active).length} actifs` : null, null, () => go('recurrents')),
    item('Mes dépenses annuelles', null, null, () => { nav.tab = 'annuel'; nav.stack = []; render(); }),
    item('Mes projets d’épargne et mes livrets', null, null, () => { nav.tab = 'epargne'; nav.stack = []; render(); }),
    item('Avances et prêts', null, null, () => go('attente')))),
  h('p', { class: 'kicker grp' }, 'Voir'),
  h('section', { class: 'card', style: 'padding-top:6px;padding-bottom:6px' }, h('ul', { class: 'list' },
    item('L’arbre de mon argent', null, null, () => go('arbre')),
    item('Mes paiements', null, null, () => go('paiements')),
    item('Virements entre mes comptes', null, null, () => go('comptes')),
    item('Ordre des blocs de l’accueil', 'ou appui long sur un bloc', null, () => { nav.tab = 'home'; nav.stack = []; homeEdit = true; render(); }))),
  h('p', { class: 'kicker grp' }, 'L’app'),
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
  ...title('Virements entre mes comptes', 'Ton budget est commun à tous tes comptes.'),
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
    `Catégories : ${ST.cats.length} · récurrents : ${ST.recurrents.length} · enveloppes : ${ST.envelopes.length}`,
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
const partColor = (id) => { const f = ST && M.famById(ST, id); return `var(--f-${f ? f.color || 'grey' : (C.PARTS[id] || C.PARTS.marge).color})`; };
function treeNow() { return M.moneyTree(ST, OPS, thisMonth()); }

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
    svg += `<g data-node="salaire"><rect x="${x0}" y="0" width="${w0}" height="${H}" fill="transparent"/><text transform="translate(${x0 + w0 / 2 + 4.5} ${H / 2}) rotate(-90)" text-anchor="middle" font-size="12.5" font-weight="700" fill="#fff">${tree.extra ? 'Salaire + rentrée' : 'Salaire'} · ${esc(euro(tree.salary))}</text></g>`;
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
      if (id === 'salaire') return onNode({ id: 'salaire', label: tree.extra ? `Salaire ${euro(tree.base)} + rentrée en plus ${euro(tree.extra)}` : 'Salaire', cents: tree.salary }, null);
      return onNode(owner && owner.children.find((c) => c.id === id), owner);
    });
  }
  return box;
}
/** Explication d'une branche touchée, avec où aller pour la régler. */
function explainNode(node, part) {
  if (!node) return;
  const pid = part ? part.id : node.id;
  const fam = M.famById(ST, pid);
  const info = fam ? { text: fam.help || `Ta catégorie « ${fam.name} ».` } : C.PARTS[pid] || C.PARTS.marge;
  const tab = (t) => () => { closeOverlay(); nav.tab = t; nav.stack = []; render(); };
  const to = (name, params) => () => { closeOverlay(); go(name, params); };
  let act = null;
  if (node.cat) act = ['Voir cette catégorie', to('cat', { id: node.cat })];
  else if (node.annual) act = ['Voir cette dépense', to('annuelEdit', { id: node.annual })];
  else if (node.env) act = ['Voir cette enveloppe', to('env', { id: node.env })];
  else if (pid === 'epargne') act = ['Mon épargne', tab('epargne')];
  else if (fam) act = ['Voir le budget', tab('budget')];
  else if (pid === 'salaire') act = ['Changer mon salaire', to('repartition')];
  sheet([
    h('p', { class: 'kicker', style: `color:${partColor(pid)}` }, part && part.id !== node.id ? part.label : pid === 'salaire' ? 'Ce qui entre' : 'Une part de ton salaire'),
    h('h2', null, node.label),
    h('p', { class: 'big' }, euro(node.cents)),
    node.free ? h('p', { class: 'muted' }, 'Ce qui reste du salaire une fois tout le reste prévu : donne-lui une place.') : node.cat ? h('p', { class: 'muted' }, 'Son montant par défaut se règle dans Réglages › Ma répartition par défaut.') : null,
    h('p', null, info.text),
    node.annual && node.cat ? (() => {
      const anns = M.activeAnnuals(ST).filter((a) => a.repeat !== 'variable' && M.annualCat(ST, a) === node.cat);
      return h('div', { class: 'annin' }, h('p', { class: 'small' }, `Dont ${euro(node.annual)} pour des dépenses à venir rangées ici :`),
        h('ul', { class: 'list' }, anns.map((a) => item(a.name, 'touche pour la ranger ailleurs', euro(a.st ? a.st.monthly : M.annualStatus(a, thisMonth()).monthly), () => { closeOverlay(); go('annuelEdit', { id: a.id }); }))));
    })() : null,
    node.free || pid === 'marge' ? h('button', { onclick: () => { closeOverlay(); openFree('month', node.cents); } }, 'Répartir') : act ? h('button', { onclick: act[1] }, act[0]) : null,
    h('button', { class: 'link', onclick: () => closeOverlay() }, 'Fermer'),
  ]);
}
S.arbre = () => {
  const tree = treeNow();
  const ready = tree.salary > 0 && tree.parts.length;
  return [
    backBar(prevLabel()),
    ...title('L’arbre de ton argent', 'Ce qui entre à gauche, où ça va à droite. Touche une branche pour savoir à quoi elle sert.'),
    ready ? h('section', { class: 'card tree-card' }, sankey(tree, { onNode: explainNode })) : h('section', { class: 'card' }, h('p', null, 'Indique ton salaire et ta répartition par défaut : ton arbre apparaîtra ici.'), h('button', { onclick: () => go('repartition') }, 'Ma répartition')),
    ready ? h('section', { class: 'legend' }, tree.parts.map((p) => h('button', { class: 'leg', onclick: () => explainNode(p, p) },
      h('span', { class: 'sw', style: `background:${partColor(p.id)}` }), h('span', null, p.label), h('span', { class: 'amt' }, euro(p.cents))))) : null,
    ready && tree.deficit > 0 ? h('section', { class: 'todo' }, h('p', { class: 't' }, `Ce qui est prévu dépasse ton salaire de ${euro(tree.deficit)}.`), h('button', { class: 'strong inline', onclick: openDeficit }, 'Où le prendre ?')) : null,
    h('p', { class: 'small' }, 'Les montants sont ceux prévus ce mois-ci, changements du mois compris. Ce qui n’est prévu nulle part apparaît en « Pas encore attribué » : touche-le pour le répartir.'),
    h('div', { class: 'links' },
      h('button', { class: 'link', onclick: () => go('repartition') }, 'Ma répartition par défaut'),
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
/** Les enveloppes d'épargne dans lesquelles on peut piocher pour payer. */
const spendableEnvs = () => ST.envelopes;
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
      if (!(e.saved > 0)) return toast(`Rien n’est encore de côté dans « ${e.name} ».`);
      let rest = null;
      if (short) {
        // pas assez de côté : la partie couverte sort de l'épargne, le reste reste une dépense du mois, à classer
        const ok = await ask(`Seulement ${euro(e.saved, true)} dans « ${e.name} »`, `${euro(op.cents - short, true)} sortiront de cette épargne. Les ${euro(short, true)} restants sont venus de ton compte : ils restent une dépense du mois, à classer.`, [{ label: 'D’accord', value: true }, { label: 'Annuler', value: false, kind: 'link' }]);
        if (!ok) return;
        rest = { id: uid(), date: op.date, cents: short, sens: 'out', origin: 'manuel', createdAt: new Date().toISOString(), note: `Reste de ${euro(op.cents, true)} (${e.name})` };
        op.cents -= short;
      }
      M.payFromEnvelope(e, op, ST);
      await saveOps(rest ? [op, rest] : [op]); await saveState();
      toast(short ? `${euro(op.cents, true)} pris sur ${e.name}. Classe les ${euro(short, true)} restants.` : `Payé avec ${e.name}. Ton budget n’est pas touché.`);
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
  const p = M.annualPlan(ST, ym, Infinity);
  const mo = ST.months[ym] || {};
  return [
    h('header', { class: 'top' }, h('div', null, h('p', { class: 'date' }, 'À prévoir'), h('h1', null, 'Dépenses annuelles'))),
    h('p', { class: 'lead' }, rich('Assurance et taxe une fois par an : l’app les prépare un peu chaque mois. Gaz et électricité : lissés, la moyenne de tes 12 derniers mois chaque mois.')),
    p.list.length ? [
      p.list.every((a) => a.repeat === 'variable') ? null : h('section', { class: 'card hero-soft' },
        h('p', { class: 'muted' }, mo.saved ? 'Ce mois-ci, tu as mis de côté pour elles' : 'Leur part de ce mois-ci'),
        h('p', { class: 'big' }, euro(mo.saved ? (mo.savedParts || []).filter((x) => x.annual).reduce((s, x) => s + x.cents, 0) : p.total)),
        p.parts.length && !mo.saved ? h('ul', { class: 'list' }, p.parts.map((x) => { const a = annualById(x.id); return item(a.name, dueText(a), euro(x.cents)); })) : null,
        p.dueNow.length ? h('div', { class: 'msg warn' }, `Ce mois-ci : ${p.dueNow.map((a) => a.name).join(', ')}. Il manque ${euro(p.dueNowMissing)} dans ${p.dueNow.length > 1 ? 'leurs cagnottes' : 'sa cagnotte'} : c’est compté dans le budget de ce mois.`) : null,
        h('p', { class: 'small' }, mo.saved ? 'C’est fait, bravo.' : 'Chaque part est comptée dans sa sous-catégorie (budget et arbre). Le virement se fait avec ton épargne du mois, dans l’onglet Épargne.')),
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
  const billCatSel = catSelect('abc', a.cat ? M.annualCat(ST, a) : a.repeat === 'variable' ? M.annualCat(ST, a) : M.guessCat(ST, a.name || '') || '', { allowNew: true, placeholder: 'Choisis une sous-catégorie…' });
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
    h('label', null, 'Rangée dans quelle sous-catégorie ?', billCatSel), catHelp,
    varBox,
    h('label', { class: 'savedbox', hidden: repeat === 'variable' }, h('span', null, rich('Déjà mis de côté pour elle (€), dans sa [cagnotte]')), sv),
    preview, varPreview,
    id && a.repeat !== 'variable' ? accountLine('ann:' + a.id, a.name) : null,
    h('button', { onclick: async () => {
      const isNew = !id;
      if (!billCatSel.value) { billCatSel.focus(); return toast('Choisis la sous-catégorie où la ranger (ou crée-en une).'); }
      const defBefore = M.monthPlan(ST, thisMonth()).deficit;
      if (repeat === 'variable') {
        const v = varDraft();
        if (!name.value.trim() || !v.bills.length) return toast('Indique un nom et au moins une facture, avec ses dates.');
        Object.assign(a, v, { name: name.value.trim(), active: true, cat: billCatSel.value });
        if (a.saved && M.fallbackEnvelope(ST)) { M.fallbackEnvelope(ST).saved += a.saved; }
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
      back();
      const extra = M.monthPlan(ST, thisMonth()).deficit - defBefore;
      if (extra > 0 && ST.profile.onboarded) redistribute({ dir: 'take', scope: 'default', amount: extra, exclude: ['cat:' + a.cat],
        title: `${a.name} : ${euro(extra)} par mois à trouver`, text: `Sa part de chaque mois ne rentre plus dans ton salaire. D’où prendre ces ${euro(extra)}, chaque mois ? Tu peux les répartir en plusieurs parts.`,
        apply: (picks) => M.applyMoves(ST, thisMonth(), 'default', 'take', picks), done: isNew ? 'Ajoutée. Sa part du mois est dans ton arbre.' : 'Modifiée.' });
      else toast(isNew ? 'Ajoutée. Sa part du mois est dans ton arbre.' : 'Modifiée.');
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
      const r = await ask('Je n’ai plus cette dépense', a.saved && M.fallbackEnvelope(ST) ? `Les ${euro(a.saved)} de sa cagnotte iront dans « ${M.fallbackEnvelope(ST).name} ».` : 'Elle ne sera plus préparée.',
        [{ label: 'La retirer', value: true, kind: 'danger' }, { label: 'Annuler', value: false, kind: 'link' }]);
      if (!r) return;
      if (M.fallbackEnvelope(ST)) M.fallbackEnvelope(ST).saved += a.saved || 0;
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
