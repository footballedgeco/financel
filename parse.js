// Lecture des lignes écrites par le raccourci « Transaction ».
// Une ligne = « date;montant ». Rien d'autre n'est lu ni gardé.

const MONTHS = {
  janv: 1, jan: 1, janvier: 1, fevr: 2, fev: 2, fevrier: 2, mars: 3, avr: 4, avril: 4,
  mai: 5, juin: 6, juil: 7, juillet: 7, aout: 8, sept: 9, sep: 9, septembre: 9,
  oct: 10, octobre: 10, nov: 11, novembre: 11, dec: 12, decembre: 12,
};

const pad = (n) => String(n).padStart(2, '0');
const strip = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

function validDate(y, m, d) {
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/** Date → « AAAA-MM-JJ » ou null. Accepte 2026-12-18, 18/12/2026, 18 déc. 2026 (heure ignorée). */
export function parseDate(raw) {
  const s = strip(raw.trim());
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{2,4})/);
  if (m) return validDate(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  m = s.match(/^(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})/);
  if (m && MONTHS[m[2]]) return validDate(+m[3], MONTHS[m[2]], +m[1]);
  return null;
}

/** Montant → centimes (entier, négatif pour un remboursement) ou null.
 *  Accepte « 12,50 € », « 12.5 », « 1 234,56 € » (espaces insécables), « -3,00 € », « −3,00 € », « €12.50 ». */
export function parseAmount(raw) {
  let s = raw.trim();
  if (!s) return null;
  const neg = /[-\u2212\u2013]/.test(s) || /^\(.*\)$/.test(s);
  s = s.replace(/[^\d.,]/g, '');
  if (!/\d/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let intPart, decPart = '';
  if (lastComma >= 0 && lastDot >= 0) {
    const dec = Math.max(lastComma, lastDot);
    intPart = s.slice(0, dec).replace(/[.,]/g, '');
    decPart = s.slice(dec + 1);
  } else if (lastComma >= 0 || lastDot >= 0) {
    const sep = lastComma >= 0 ? ',' : '.';
    const parts = s.split(sep);
    const tail = parts[parts.length - 1];
    // « 1.234 » ou « 1,234,567 » : séparateur de milliers ; sinon décimales.
    if (parts.length > 2 || tail.length === 3) {
      intPart = parts.join('');
    } else {
      intPart = parts.slice(0, -1).join('');
      decPart = tail;
    }
  } else {
    intPart = s;
  }
  if (decPart.length > 2) return null;
  const cents = parseInt(intPart || '0', 10) * 100 + parseInt((decPart + '00').slice(0, 2), 10);
  if (!Number.isFinite(cents)) return null;
  return neg ? -cents : cents;
}

/** Forme d'une ligne sans ses chiffres, pour le bilan : « 9999-99-99;99,99 € ». */
export const shape = (line) => line.replace(/\d/g, '9');

/** Lit un texte entier. Retourne { entries:[{date, cents, origin}], rejected:[ligne], shapes:Set }. */
export function parseFile(text) {
  const entries = [];
  const rejected = [];
  const shapes = new Set();
  for (const rawLine of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n|\u2028/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    shapes.add(shape(line));
    const parts = line.split(';');
    if (parts.length < 2) { rejected.push(line); continue; }
    const date = parseDate(parts[0]);
    const cents = parseAmount(parts[1]);
    if (!date || cents === null || cents === 0) { rejected.push(line); continue; }
    // 3e champ facultatif : « eclair » = saisi au bouton Action (achat en ligne).
    const origin = /^\s*e/i.test(parts[2] || '') ? 'eclair' : 'raccourci';
    entries.push({ date, cents, origin });
  }
  return { entries, rejected, shapes };
}

/** Doublons par comptage : pour chaque couple (date, montant), on n'ajoute que
 *  les lignes en plus de celles déjà reçues du raccourci. Deux cafés à 2,50 € le
 *  même jour restent deux. Le fichier peut être relu autant de fois qu'on veut. */
export function newEntries(entries, known) {
  const have = new Map();
  for (const k of known) {
    const key = `${k.origin}|${k.date}|${k.cents}`;
    have.set(key, (have.get(key) || 0) + 1);
  }
  const seen = new Map();
  const out = [];
  for (const e of entries) {
    const key = `${e.origin || 'raccourci'}|${e.date}|${e.cents}`;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    if (n > (have.get(key) || 0)) out.push(e);
  }
  return out;
}

/** Ajout manuel : paiement du même montant (même sens) à 3 jours près. */
export function findNear(ops, date, cents, days = 3) {
  const t = Date.parse(date + 'T00:00:00Z');
  return ops.find((o) => o.cents === cents && Math.abs(Date.parse(o.date + 'T00:00:00Z') - t) <= days * 86400000);
}
