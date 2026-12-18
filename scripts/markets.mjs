// Publie chaque semaine un petit fichier public markets.json : variation sur une semaine
// des grandes bourses, taux du livret A, inflation en France. Aucune donnée personnelle.
// Lancé par .github/workflows/markets.yml (GitHub Actions, gratuit). Node 20+, sans dépendance.
import { readFile, writeFile } from 'node:fs/promises';

const OUT = new URL('../markets.json', import.meta.url);
const INDICES = [
  { id: 'world', name: 'Bourses mondiales (MSCI World)', yahoo: 'URTH', symbol: 'urth.us' },
  { id: 'cac', name: 'CAC 40 (Paris)', yahoo: '^FCHI', symbol: '^cac' },
  { id: 'sp500', name: 'S&P 500 (États-Unis)', yahoo: '^GSPC', symbol: '^spx' },
];
// Taux du livret A : fixé par l'État deux fois par an. À mettre à jour à la main (1er février, 1er août).
const LIVRET_A = 1.7; // depuis le 1er août 2026

const UA = { 'User-Agent': 'Mozilla/5.0 (compatible; financel-markets/1.0)' };
function change(closes, symbol) {
  if (closes.length < 6) throw new Error(`${symbol}: pas assez de données`);
  const last = closes[closes.length - 1];
  const t = Date.parse(last.date) - 7 * 86400000;
  const before = [...closes].reverse().find((x) => Date.parse(x.date) <= t) || closes[closes.length - 6];
  return { week: Math.round(((last.close / before.close) - 1) * 1000) / 10, asOf: last.date };
}
async function yahoo(symbol) {
  const r = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=1mo&interval=1d`, { headers: UA });
  if (!r.ok) throw new Error(`${symbol}: HTTP ${r.status}`);
  const res = (await r.json()).chart.result[0];
  const q = res.indicators.quote[0].close;
  const closes = res.timestamp.map((t, i) => ({ date: new Date(t * 1000).toISOString().slice(0, 10), close: q[i] })).filter((x) => Number.isFinite(x.close));
  return change(closes, symbol);
}
async function stooq(symbol) {
  const r = await fetch(`https://stooq.com/q/d/l/?s=${encodeURIComponent(symbol)}&i=d`, { headers: UA });
  if (!r.ok) throw new Error(`${symbol}: HTTP ${r.status}`);
  const rows = (await r.text()).trim().split('\n').slice(1).map((l) => l.split(','));
  const closes = rows.map((c) => ({ date: c[0], close: Number(c[4]) })).filter((x) => Number.isFinite(x.close));
  return change(closes, symbol);
}
async function inflationFR() {
  // Eurostat, indice des prix harmonisé, France, variation sur un an.
  const u = 'https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/prc_hicp_manr?geo=FR&coicop=CP00&lastTimePeriod=1&format=JSON';
  const r = await fetch(u);
  if (!r.ok) throw new Error('eurostat ' + r.status);
  const j = await r.json();
  const v = Object.values(j.value || {})[0];
  return typeof v === 'number' ? v : null;
}

const prev = JSON.parse(await readFile(OUT, 'utf8').catch(() => '{}'));
const indices = [];
for (const ix of INDICES) {
  try {
    let v;
    try { v = await yahoo(ix.yahoo); } catch (e) { console.warn(e.message); v = await stooq(ix.symbol); }
    indices.push({ id: ix.id, name: ix.name, ...v });
  } catch (e) {
    console.warn(e.message);
    const old = (prev.indices || []).find((x) => x.id === ix.id);
    if (old) indices.push(old);
  }
}
let inflation = prev.inflation ?? null;
try { inflation = (await inflationFR()) ?? inflation; } catch (e) { console.warn(e.message); }
const out = { updated: new Date().toISOString(), livretA: LIVRET_A, inflation, indices };
await writeFile(OUT, JSON.stringify(out, null, 2) + '\n');
console.log(JSON.stringify(out));
