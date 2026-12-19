// Fabrique un aperçu de la version en cours dans le dossier apercu/ : même code, mais
// une base de données, un cache et une clé Face ID à part. L'app en ligne et ses données ne sont pas touchées.
// Usage : node scripts/apercu.mjs   (puis publier le dossier apercu/ ; adresse : …/financel/apercu/)
import { mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const root = new URL('..', import.meta.url).pathname;
const out = join(root, 'apercu');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'icons'), { recursive: true });
const version = readFileSync(join(root, 'app.js'), 'utf8').match(/APP_VERSION = '([^']+)'/)[1];
const edits = {
  'vault.js': (s) => s.replace("const DB_NAME = 'financel';", "const DB_NAME = 'financel-apercu';")
    .replace("rp: { name: 'FinanceL',", "rp: { name: 'FinanceL aperçu',")
    .replace("name: 'FinanceL', displayName: 'FinanceL'", "name: 'FinanceL aperçu', displayName: 'FinanceL aperçu'"),
  'sw.js': (s) => s.replace(/const VERSION = 'financel-([^']+)';/, "const VERSION = 'apercu-financel-$1';"),
  'manifest.webmanifest': (s) => s.replace('"name": "FinanceL"', '"name": "FinanceL aperçu"').replace('"short_name": "FinanceL"', '"short_name": "Aperçu"'),
  'index.html': (s) => s.replace('<title>FinanceL</title>', '<title>FinanceL aperçu</title>')
    .replace('content="FinanceL">', 'content="Aperçu">')
    .replace('<body>', `<body>\n<div style="position:fixed;top:calc(env(safe-area-inset-top) + 4px);left:50%;transform:translateX(-50%);z-index:40;background:#2E1A24;color:#fff;font:600 12px/1 -apple-system,sans-serif;padding:6px 12px;border-radius:999px;opacity:.85;pointer-events:none">Aperçu ${version} · données à part</div>`)
    .replace('</style>', 'main{padding-top:52px}\n</style>'),
};
const files = ['index.html', 'app.js', 'vault.js', 'model.js', 'content.js', 'parse.js', 'words.js', 'manifest.webmanifest', 'guide.html', 'guide.js', 'markets.json', 'sw.js', '.nojekyll',
  'icons/rose-180.png', 'icons/rose-192.png', 'icons/rose-512.png'];
for (const f of files) {
  if (edits[f]) {
    const before = readFileSync(join(root, f), 'utf8');
    const after = edits[f](before);
    if (after === before) throw new Error(`aperçu : rien n'a changé dans ${f}`);
    writeFileSync(join(out, f), after);
  } else copyFileSync(join(root, f), join(out, f));
}
console.log(`Aperçu ${version} prêt dans apercu/`);
