// Coffre local : IndexedDB + chiffrement AES-GCM 256 bits.
// Une clé de données (DEK) aléatoire chiffre chaque enregistrement.
// Elle est stockée deux fois, enveloppée :
//   - par une clé tirée de Face ID (passkey, extension WebAuthn PRF) ;
//   - par une clé tirée du code de secours de 6 mots (PBKDF2, 600 000 tours).
// Rien n'est envoyé nulle part : la passkey n'est vérifiée par aucun serveur,
// c'est le secret PRF (que seul Face ID libère) qui protège les données.

import { WORDS } from './words.js';

const DB_NAME = 'financel';
const DB_VERSION = 1;
export const DATA_FORMAT = 2; // 1 : prototype (opérations seules) · 2 : version finale (opérations + état)
const PBKDF2_ITER = 600000;
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------- utilitaires ----------
export const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
export const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const rnd = (n) => crypto.getRandomValues(new Uint8Array(n));

// ---------- IndexedDB ----------
let dbp;
function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const r = indexedDB.open(DB_NAME, DB_VERSION);
      r.onupgradeneeded = () => {
        const d = r.result;
        if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta');
        if (!d.objectStoreNames.contains('ops')) d.createObjectStore('ops', { keyPath: 'id' });
      };
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  return dbp;
}
function tx(store, mode, fn) {
  return db().then((d) => new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const getMeta = (k) => tx('meta', 'readonly', (s) => req(s.get(k)));
export const setMeta = (k, v) => tx('meta', 'readwrite', (s) => { s.put(v, k); });

export async function wipeAll() {
  const d = await db();
  d.close();
  dbp = null;
  await new Promise((res) => {
    const r = indexedDB.deleteDatabase(DB_NAME);
    r.onsuccess = r.onerror = r.onblocked = () => res();
  });
}

// ---------- clés ----------
async function aesKey(raw, usages) {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);
}
async function seal(key, bytes) {
  const iv = rnd(12);
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes);
  return { iv: b64(iv), ct: b64(ct) };
}
async function open(key, box) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(box.iv) }, key, unb64(box.ct)));
}
async function kekFromPrf(prfBytes, salt) {
  const base = await crypto.subtle.importKey('raw', prfBytes, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: enc.encode('FinanceL kek v1') },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export function normalizeCode(s) {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/).filter(Boolean).join(' ');
}
async function kekFromCode(code, salt, iter = PBKDF2_ITER) {
  const base = await crypto.subtle.importKey('raw', enc.encode(normalizeCode(code)), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
export function newRecoveryCode() {
  const v = crypto.getRandomValues(new Uint16Array(6)); // 65536 % 2048 = 0 : tirage uniforme
  return Array.from(v, (x) => WORDS[x % 2048]);
}

// ---------- WebAuthn / Face ID ----------
export function webauthnAvailable() {
  return !!(window.PublicKeyCredential && navigator.credentials);
}
async function prfGet(credId, prfSalt) {
  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: rnd(32),
      rpId: location.hostname,
      allowCredentials: [{ type: 'public-key', id: credId }],
      userVerification: 'required',
      timeout: 60000,
      extensions: { prf: { eval: { first: prfSalt } } },
    },
  });
  const r = cred.getClientExtensionResults().prf;
  if (!r || !r.results || !r.results.first) throw new Error('PRF_NO_RESULT');
  return new Uint8Array(r.results.first);
}

/** Crée la passkey. Retourne { credId, prfSalt, prf } ; prf = null si l'appareil ne le gère pas. */
export async function createPasskey() {
  const prfSalt = rnd(32);
  const cred = await navigator.credentials.create({
    publicKey: {
      rp: { name: 'FinanceL', id: location.hostname },
      user: { id: rnd(16), name: 'FinanceL', displayName: 'FinanceL' },
      challenge: rnd(32),
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', residentKey: 'required', userVerification: 'required' },
      attestation: 'none',
      timeout: 60000,
      extensions: { prf: { eval: { first: prfSalt } } },
    },
  });
  const credId = new Uint8Array(cred.rawId);
  const ext = cred.getClientExtensionResults().prf || {};
  let prf = ext.results && ext.results.first ? new Uint8Array(ext.results.first) : null;
  let prfEnabled = ext.enabled === true || !!prf;
  if (!prf) {
    // Safari ne donne le secret qu'à la connexion : on redemande Face ID une fois.
    try { prf = await prfGet(credId, prfSalt); prfEnabled = true; } catch (e) { prf = null; }
  }
  return { credId, prfSalt, prf, prfEnabled };
}

// ---------- coffre ----------
let DEK = null; // clé en mémoire seulement quand l'app est déverrouillée
let dekRaw = null; // gardée pour ré-envelopper lors d'une sauvegarde (jamais écrite en clair)

export const isUnlocked = () => !!DEK;
export function lock() { DEK = null; if (dekRaw) dekRaw.fill(0); dekRaw = null; }

/** Première installation (ou restauration avec une DEK donnée). */
export async function createVault({ credId, prfSalt, prf }, words, existingDek) {
  const raw = existingDek || rnd(32);
  const kdfSalt = rnd(16);
  const codeSalt = rnd(16);
  const vault = {
    format: DATA_FORMAT,
    createdAt: new Date().toISOString(),
    credId: credId ? b64(credId) : null,
    prfSalt: prfSalt ? b64(prfSalt) : null,
    hkdfSalt: b64(kdfSalt),
    wrapPrf: prf ? await seal(await kekFromPrf(prf, kdfSalt), raw) : null,
    wrapCode: { salt: b64(codeSalt), iter: PBKDF2_ITER, ...(await seal(await kekFromCode(words.join(' '), codeSalt), raw)) },
  };
  await setMeta('vault', vault);
  await useDek(raw);
  return vault;
}
async function useDek(raw) {
  dekRaw = new Uint8Array(raw);
  DEK = await aesKey(dekRaw, ['encrypt', 'decrypt']);
}
export async function unlockWithFaceId() {
  const v = await getMeta('vault');
  if (!v || !v.wrapPrf) throw new Error('NO_PRF_WRAP');
  const prf = await prfGet(unb64(v.credId), unb64(v.prfSalt));
  const kek = await kekFromPrf(prf, unb64(v.hkdfSalt));
  await useDek(await open(kek, v.wrapPrf));
}
export async function unlockWithCode(code) {
  const v = await getMeta('vault');
  const kek = await kekFromCode(code, unb64(v.wrapCode.salt), v.wrapCode.iter);
  await useDek(await open(kek, v.wrapCode)); // lève une erreur si le code est faux
}

// ---------- opérations chiffrées ----------
export async function putOps(list) {
  const boxes = [];
  for (const o of list) {
    const id = o.id || crypto.randomUUID();
    boxes.push({ id, ...(await seal(DEK, enc.encode(JSON.stringify({ ...o, id })))) });
  }
  await tx('ops', 'readwrite', (s) => { for (const b of boxes) s.put(b); });
}
export async function allOps() {
  const boxes = await tx('ops', 'readonly', (s) => req(s.getAll()));
  const out = [];
  let broken = 0;
  for (const b of boxes) {
    try { out.push(JSON.parse(dec.decode(await open(DEK, b)))); } catch { broken++; }
  }
  return { ops: out, broken };
}

/** Témoin : un enregistrement chiffré écrit à l'installation, relu à chaque ouverture. */
export async function writeCanary(at = new Date().toISOString()) {
  await setMeta('canary', await seal(DEK, enc.encode(JSON.stringify({ at }))));
}
export async function readCanary() {
  const c = await getMeta('canary');
  if (!c) return null;
  try { return JSON.parse(dec.decode(await open(DEK, c))); } catch { return { broken: true }; }
}

export async function deleteOps(ids) {
  await tx('ops', 'readwrite', (s) => { for (const id of ids) s.delete(id); });
}
export async function clearOps() {
  await tx('ops', 'readwrite', (s) => { s.clear(); });
}

// ---------- sauvegarde ----------
/** Contenu chiffré avec la clé de données ; la clé est jointe, enveloppée par le code de secours.
 *  Le fichier est donc illisible sans les 6 mots. */
export async function makeBackup() {
  const v = await getMeta('vault');
  const { ops } = await allOps();
  const state = await getSecret('state');
  const payload = await seal(DEK, enc.encode(JSON.stringify({ format: state ? DATA_FORMAT : 1, ops, state, canary: await readCanary() })));
  return {
    app: 'FinanceL', kind: 'backup', format: state ? DATA_FORMAT : 1, createdAt: new Date().toISOString(),
    wrapCode: v.wrapCode, payload,
  };
}
/** Ouvre une sauvegarde avec le code de secours. Retourne { dek, data }. */
export async function openBackup(file, code) {
  if (file.app !== 'FinanceL' || file.kind !== 'backup') throw new Error('NOT_BACKUP');
  const kek = await kekFromCode(code, unb64(file.wrapCode.salt), file.wrapCode.iter);
  const dek = await open(kek, file.wrapCode);
  const key = await aesKey(dek, ['decrypt']);
  const data = JSON.parse(dec.decode(await open(key, file.payload)));
  return { dek, data };
}
/** Relit une sauvegarde faite sur cet iPhone (même clé de données), sans le code. */
export async function openOwnBackup(file) {
  return JSON.parse(dec.decode(await open(DEK, file.payload)));
}

/** Nouveau code de secours : la même clé de données, enveloppée par 6 nouveaux mots. */
export async function rewrapCode(words) {
  const v = await getMeta('vault');
  const codeSalt = rnd(16);
  v.wrapCode = { salt: b64(codeSalt), iter: PBKDF2_ITER, ...(await seal(await kekFromCode(words.join(' '), codeSalt), dekRaw)) };
  await setMeta('vault', v);
}
/** Nouvelle clé Face ID (si la première n'a pas marché). */
export async function rewrapPasskey({ credId, prfSalt, prf }) {
  if (!prf) throw new Error('PRF_NO_RESULT');
  const v = await getMeta('vault');
  const kdfSalt = rnd(16);
  v.credId = b64(credId); v.prfSalt = b64(prfSalt); v.hkdfSalt = b64(kdfSalt);
  v.wrapPrf = await seal(await kekFromPrf(prf, kdfSalt), dekRaw);
  await setMeta('vault', v);
}

// ---------- réglages chiffrés ----------
export async function setSecret(k, v) {
  await setMeta('s:' + k, await seal(DEK, enc.encode(JSON.stringify(v))));
}
export async function getSecret(k) {
  const box = await getMeta('s:' + k);
  if (!box) return null;
  try { return JSON.parse(dec.decode(await open(DEK, box))); } catch { return null; }
}

// ---------- état de l'app (catégories, budget, épargne…) : un seul document chiffré ----------
export const getState = () => getSecret('state');
export const setState = (st) => setSecret('state', st);
