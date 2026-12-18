import * as V from './vault.js';
import { parseFile, newEntries, parseAmount, findNear } from './parse.js';

const APP_VERSION = '0.2.0';
const AUTO_LOCK_MS = 60 * 1000;

const $ = (id) => document.getElementById(id);
const SCREENS = ['install', 'setup', 'recovery', 'restore', 'lock', 'app'];
function show(id) { for (const s of SCREENS) $(s).hidden = s !== id; window.scrollTo(0, 0); }
function msg(id, text, kind = '') {
  const el = $(id);
  el.hidden = !text;
  el.className = 'msg' + (kind ? ' ' + kind : '');
  el.textContent = text || '';
}
const euro = (c) => (c / 100).toLocaleString('fr-FR', { style: 'currency', currency: 'EUR' });
const frDate = (d) => d.split('-').reverse().join('/');
const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const daysSince = (iso) => Math.floor((Date.now() - Date.parse(iso)) / 86400000);
const isStandalone = () => window.navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const iosVersion = () => { const m = navigator.userAgent.match(/OS (\d+)[._](\d+)/); return m ? `${m[1]}.${m[2]}` : null; };

$('version').textContent = 'prototype ' + APP_VERSION;

// ---------- statistiques non sensibles (en clair) ----------
async function stats() { return (await V.getMeta('stats')) || {}; }
async function bumpStats(patch) { const s = { ...(await stats()), ...patch }; await V.setMeta('stats', s); return s; }

// ---------- état en mémoire (seulement déverrouillé) ----------
let OPS = [];
let showAll = false;
let pendingWords = null;
let pendingPasskey = null;
let restoreMode = false;

// ---------- démarrage ----------
async function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  const s = await stats();
  const now = new Date().toISOString();
  await bumpStats({
    firstOpen: s.firstOpen || now,
    opens: (s.opens || 0) + 1,
    lastOpen: now,
    standaloneSeen: s.standaloneSeen || isStandalone(),
  });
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
  // Proposer Face ID tout de suite, sans attendre un toucher, ne marche pas sur iOS : il faut un geste.
}

$('install-skip').onclick = () => { sessionStorage.setItem('skipInstall', '1'); route(); };

// ---------- première ouverture ----------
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
  const ol = $('recovery-words');
  ol.replaceChildren(...pendingWords.map((w) => Object.assign(document.createElement('li'), { textContent: w })));
  show('recovery');
};
$('recovery-done').onclick = async () => {
  if (!confirm('Tu as bien noté les 6 mots sur papier ?')) return;
  await V.createVault(pendingPasskey, pendingWords);
  await V.writeCanary();
  pendingWords = null;
  pendingPasskey = null;
  enterApp();
};

// ---------- restauration ----------
let restoreData = null;
$('setup-restore').onclick = () => { msg('restore-msg', ''); show('restore'); };
$('restore-cancel').onclick = () => { restoreMode = false; show('setup'); };
$('restore-go').onclick = async () => {
  const f = $('restore-file').files[0];
  const code = $('restore-code').value;
  if (!f || !code.trim()) return msg('restore-msg', 'Choisis le fichier et écris les 6 mots.', 'warn');
  try {
    const file = JSON.parse(await f.text());
    restoreData = await V.openBackup(file, code);
  } catch (e) {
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
  await V.writeCanary(restoreData.data.canary && restoreData.data.canary.at);
  await bumpStats({ restoredAt: new Date().toISOString() });
  restoreMode = false; restoreData = null; pendingWords = null; pendingPasskey = null;
  enterApp();
}

// ---------- verrou ----------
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
    enterApp();
  } catch {
    msg('lock-msg', 'Code incorrect.', 'bad');
  }
};
$('do-lock').onclick = () => { doLock(); };
function doLock() {
  V.lock();
  OPS = [];
  $('ops-list').replaceChildren();
  route();
}
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) hiddenAt = Date.now();
  else if (hiddenAt && Date.now() - hiddenAt > AUTO_LOCK_MS && V.isUnlocked()) doLock();
});

// ---------- app ----------
async function enterApp() {
  show('app');
  $('man-date').value = today();
  await reloadOps();
  await renderStorage();
  await renderDiag();
}
async function reloadOps() {
  const { ops, broken } = await V.allOps();
  OPS = ops.sort((a, b) => (b.date + b.createdAt).localeCompare(a.date + a.createdAt));
  if (broken) await bumpStats({ brokenRecords: broken });
  renderOps();
}
const ORIGIN = { raccourci: 'En magasin', eclair: 'Ajout éclair', manuel: 'À la main' };
const visible = () => OPS.filter((o) => !o.ignored);
function renderOps() {
  const OPS = visible();
  $('ops-count').textContent = OPS.length === 0 ? 'Aucun' : `${OPS.length} paiement${OPS.length > 1 ? 's' : ''}`;
  const list = showAll ? OPS : OPS.slice(0, 15);
  $('ops-list').replaceChildren(...list.map((o) => {
    const li = document.createElement('li');
    const left = document.createElement('span');
    left.textContent = `${frDate(o.date)} · ${ORIGIN[o.origin] || o.origin}`;
    const right = document.createElement('span');
    right.className = 'amt' + (o.sens === 'in' ? ' in' : '');
    right.textContent = (o.sens === 'in' ? '+ ' : '') + euro(Math.abs(o.cents)) + (o.cents < 0 && o.sens !== 'in' ? ' (remb.)' : '');
    li.append(left, right);
    return li;
  }));
  $('ops-more').hidden = showAll || OPS.length <= 15;
}
$('ops-more').onclick = () => { showAll = true; renderOps(); };

// ---------- récupération des paiements ----------
async function importText(text, source) {
  const { entries, rejected, shapes } = parseFile(text);
  const known = OPS.filter((o) => o.origin === 'raccourci' || o.origin === 'eclair');
  const fresh = newEntries(entries, known);
  const now = new Date().toISOString();
  const toSave = [];
  for (const e of fresh) {
    const op = { date: e.date, cents: e.cents, sens: 'out', origin: e.origin, createdAt: now };
    // Un ajout éclair peut doubler un paiement déjà noté : on demande.
    if (e.origin === 'eclair') {
      const near = findNear(visible().concat(toSave.filter((x) => !x.ignored)).filter((o) => (o.sens || 'out') === 'out'), e.date, e.cents);
      if (near && !confirm(`Ajout éclair de ${euro(e.cents)} le ${frDate(e.date)} : un paiement du même montant existe déjà le ${frDate(near.date)}. C’est un autre paiement ?`)) {
        op.ignored = true; // gardé caché pour ne pas reposer la question
      }
    }
    toSave.push(op);
  }
  await V.putOps(toSave);
  const info = {
    at: now, source, lines: entries.length + rejected.length, valid: entries.length,
    added: fresh.length, known: entries.length - fresh.length, rejected: rejected.length,
    shapes: [...shapes].slice(0, 5).map((s) => s.slice(0, 40)),
    negatives: entries.filter((e) => e.cents < 0).length,
  };
  await V.setSecret('lastImport', info);
  const imports = ((await stats()).imports || 0) + 1;
  await bumpStats({ imports });
  await reloadOps();
  await renderDiag();
  const added = toSave.filter((o) => !o.ignored).length;
  let t = `${info.lines} ligne${info.lines > 1 ? 's' : ''} lue${info.lines > 1 ? 's' : ''}. ${added} nouveau${added > 1 ? 'x' : ''} paiement${added > 1 ? 's' : ''}, ${info.known} déjà reçu${info.known > 1 ? 's' : ''}.`;
  if (toSave.length > added) t += ` ${toSave.length - added} doublon${toSave.length - added > 1 ? 's' : ''} écarté${toSave.length - added > 1 ? 's' : ''}.`;
  if (rejected.length) t += ` ${rejected.length} ligne${rejected.length > 1 ? 's' : ''} non comprise${rejected.length > 1 ? 's' : ''} : ${rejected.slice(0, 3).join(' | ')}`;
  msg('import-msg', t, rejected.length ? 'warn' : 'ok');
}
$('import-file').onchange = async (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  try { await importText(await f.text(), 'fichier'); } catch (e) { msg('import-msg', 'Lecture impossible : ' + (e.message || e), 'bad'); }
  ev.target.value = '';
};
$('import-clip').onclick = async () => {
  msg('import-msg', '');
  let text = '';
  try {
    text = await navigator.clipboard.readText(); // iOS affiche une bulle « Coller » : un toucher
  } catch (e) {
    return msg('import-msg', 'Touche « Coller » quand l’iPhone le propose. Sinon, ouvre « Ça ne marche pas ? » ci-dessous.', 'warn');
  }
  const { entries } = parseFile(text || '');
  if (!entries.length) {
    return msg('import-msg', 'Aucun paiement trouvé. Ton raccourci n’a peut-être pas encore tourné depuis ta dernière copie. Ouvre « Ça ne marche pas ? » ci-dessous.', 'warn');
  }
  await importText(text, 'presse-papiers');
  navigator.clipboard.writeText('').catch(() => {}); // on vide le presse-papiers si iOS le permet
};

// ---------- ajout manuel ----------
$('man-go').onclick = async () => {
  const cents = parseAmount($('man-amount').value);
  const date = $('man-date').value;
  const sens = $('man-sens').value;
  if (!cents || cents <= 0 || !date) return msg('man-msg', 'Indique un montant et une date.', 'warn');
  const near = findNear(visible().filter((o) => (o.sens || 'out') === sens), date, cents);
  if (near && !confirm(`Déjà enregistré le ${frDate(near.date)} (${euro(cents)}). C’est un autre ${sens === 'in' ? 'versement' : 'paiement'} ?`)) {
    return msg('man-msg', 'Rien ajouté : c’était le même.', '');
  }
  await V.putOps([{ date, cents, sens, origin: 'manuel', createdAt: new Date().toISOString() }]);
  $('man-amount').value = '';
  msg('man-msg', `${sens === 'in' ? 'Entrée' : 'Dépense'} de ${euro(cents)} ajoutée.`, 'ok');
  await reloadOps();
};

// ---------- stockage ----------
async function renderStorage() {
  const s = await stats();
  const v = await V.getMeta('vault');
  const canary = await V.readCanary();
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
  let est = null;
  try { est = navigator.storage && navigator.storage.estimate ? await navigator.storage.estimate() : null; } catch {}
  const age = v ? daysSince(v.createdAt) : 0;
  $('st-days').textContent = `Données gardées depuis ${age} jour${age > 1 ? 's' : ''}`;
  const items = [
    [canary && !canary.broken ? 'ok' : 'bad', canary && !canary.broken
      ? `Témoin chiffré relu sans erreur (écrit le ${new Date(canary.at).toLocaleDateString('fr-FR')}).`
      : 'Témoin chiffré introuvable ou illisible.'],
    [persisted ? 'ok' : persisted === false ? 'warn' : 'wait', persisted ? 'Stockage persistant accordé par iOS.' : persisted === false ? 'Stockage persistant pas encore accordé.' : 'Stockage persistant : information indisponible.'],
    [isStandalone() ? 'ok' : 'warn', isStandalone() ? 'Ouverte depuis l’écran d’accueil.' : 'Ouverte dans le navigateur, pas depuis l’icône.'],
    ['wait', `${s.opens || 0} ouverture${(s.opens || 0) > 1 ? 's' : ''}, dernière le ${new Date(s.lastOpen).toLocaleDateString('fr-FR')}.` + (est ? ` Place utilisée : ${Math.ceil((est.usage || 0) / 1024)} Ko.` : '')],
  ];
  $('st-checks').replaceChildren(...items.map(checkItem));
  $('st-persist').hidden = !!persisted || !(navigator.storage && navigator.storage.persist);
  $('bk-last').textContent = s.lastBackup ? `Dernière sauvegarde : ${new Date(s.lastBackup).toLocaleDateString('fr-FR')}.` : 'Jamais sauvegardé.';
}
$('st-persist').onclick = async () => {
  const r = await navigator.storage.persist();
  await bumpStats({ persistAsked: new Date().toISOString(), persistResult: r });
  await renderStorage();
  await renderDiag();
};
function checkItem([kind, text]) {
  const li = document.createElement('li');
  const dot = document.createElement('span');
  dot.className = 'dot ' + kind;
  dot.setAttribute('aria-hidden', 'true');
  dot.textContent = kind === 'ok' ? '✓' : kind === 'bad' ? '✕' : kind === 'warn' ? '!' : '·';
  const t = document.createElement('span');
  t.textContent = text;
  li.append(dot, t);
  return li;
}

// ---------- sauvegarde ----------
$('bk-go').onclick = async () => {
  msg('bk-msg', '');
  try {
    const data = await V.makeBackup();
    const name = `FinanceL-sauvegarde-${today()}.json`;
    const file = new File([JSON.stringify(data)], name, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
    } else {
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: name });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    }
    await bumpStats({ lastBackup: new Date().toISOString() });
    msg('bk-msg', 'Sauvegarde prête. Choisis « Enregistrer dans Fichiers ».', 'ok');
    renderStorage();
  } catch (e) {
    if (e.name !== 'AbortError') msg('bk-msg', 'Sauvegarde impossible : ' + (e.message || e), 'bad');
  }
};

// ---------- bilan ----------
async function diagData() {
  const s = await stats();
  const v = await V.getMeta('vault');
  const li = await V.getSecret('lastImport');
  const canary = await V.readCanary();
  const persisted = navigator.storage && navigator.storage.persisted ? await navigator.storage.persisted() : null;
  return { s, v, li, canary, persisted };
}
async function renderDiag() {
  const { s, v, li, canary, persisted } = await diagData();
  const items = [
    [isStandalone() ? 'ok' : 'warn', 'Installée sur l’écran d’accueil'],
    [v && v.wrapPrf ? 'ok' : 'bad', v && v.wrapPrf ? 'Face ID déverrouille la clé de chiffrement (passkey + PRF)' : 'Face ID non disponible pour le chiffrement' + (s.passkeyError ? ` (${s.passkeyError})` : '')],
    [s.faceIdUnlocks ? 'ok' : 'wait', s.faceIdUnlocks ? `Déverrouillé ${s.faceIdUnlocks} fois avec Face ID` : 'Pas encore déverrouillé avec Face ID (verrouille puis rouvre)'],
    [li && li.added + li.known > 0 ? 'ok' : 'wait', li ? `Dernière récupération : ${li.valid} ligne(s) valides, ${li.rejected} refusée(s)` : 'Aucun paiement récupéré pour l’instant'],
    [li && s.imports > 1 && li.known > 0 ? 'ok' : 'wait', 'Fichier relu sans doublon' + (li && s.imports > 1 ? ` (${li.known} déjà connus ignorés)` : ' (récupère deux fois pour vérifier)')],
    [canary && !canary.broken ? 'ok' : 'bad', `Données intactes depuis ${v ? daysSince(v.createdAt) : 0} jour(s)`],
    [persisted ? 'ok' : 'warn', persisted ? 'Stockage persistant accordé' : 'Stockage persistant non accordé'],
  ];
  $('diag').replaceChildren(...items.map(checkItem));
}
$('diag-copy').onclick = async () => {
  const { s, v, li, canary, persisted } = await diagData();
  const lines = [
    `FinanceL prototype ${APP_VERSION} · bilan du ${new Date().toLocaleString('fr-FR')}`,
    `iOS : ${iosVersion() || 'inconnu'} · écran d’accueil : ${isStandalone() ? 'oui' : 'non'}`,
    `Passkey créée : ${s.passkeyCreated ? 'oui' : 'non'} · PRF (chiffrement Face ID) : ${v && v.wrapPrf ? 'oui' : 'non'}${s.passkeyError ? ' · erreur : ' + s.passkeyError : ''}`,
    `Déverrouillages Face ID : ${s.faceIdUnlocks || 0}${s.faceIdError ? ' · dernière erreur : ' + s.faceIdError : ''}`,
    `Stockage persistant : ${persisted === null ? 'inconnu' : persisted ? 'oui' : 'non'} · données gardées depuis ${v ? daysSince(v.createdAt) : 0} j · témoin : ${canary && !canary.broken ? 'OK' : 'KO'} · ouvertures : ${s.opens || 0}`,
    `Récupérations : ${s.imports || 0}` + (li ? ` · dernière : ${li.lines} lignes, ${li.added} nouvelles, ${li.known} déjà connues, ${li.rejected} refusées, ${li.negatives} négatives (${li.source})` : ''),
    li ? `Formats de ligne vus : ${li.shapes.join('  |  ')}` : 'Formats de ligne vus : aucun',
    `Paiements : ${visible().length} (magasin : ${visible().filter((o) => o.origin === 'raccourci').length}, éclair : ${visible().filter((o) => o.origin === 'eclair').length}, à la main : ${visible().filter((o) => o.origin === 'manuel').length}, doublons écartés : ${OPS.filter((o) => o.ignored).length})`,
    s.brokenRecords ? `Enregistrements illisibles : ${s.brokenRecords}` : '',
  ].filter(Boolean).join('\n');
  try {
    await navigator.clipboard.writeText(lines);
    alert('Bilan copié. Colle-le dans ton message.');
  } catch {
    prompt('Copie ce bilan :', lines);
  }
};

// ---------- tout effacer ----------
$('do-wipe').onclick = async () => {
  if (!confirm('Tout effacer ? Les paiements et la clé de chiffrement seront supprimés de cet iPhone.')) return;
  if (!confirm('Vraiment ? Sans sauvegarde, rien ne pourra être récupéré.')) return;
  V.lock();
  OPS = [];
  await V.wipeAll();
  location.reload();
};

boot();
