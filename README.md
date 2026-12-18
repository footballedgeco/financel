# FinanceL

App web installable (PWA) de budget, d’épargne, d’impôts et d’initiation à l’investissement, pour un salarié en France sur iPhone. Sans serveur, sans statistiques : les données restent sur l’iPhone, chiffrées.

Adresse (ne doit jamais changer, les données y sont liées) : https://footballedgeco.github.io/financel/

## Fichiers
- `index.html` : coquille et styles · `app.js` : écrans et parcours · `model.js` : calculs (budget, répartition, épargne, impôts, coach), sans DOM
- `content.js` : catégories, barème d’impôt, leçons, questionnaire, lexique (à mettre à jour chaque année)
- `vault.js` : IndexedDB + AES-GCM 256, clé déverrouillée par Face ID (passkey PRF) ou le code de secours de 6 mots ; sauvegardes
- `parse.js` : lecture de `paiements.txt` (lignes `date;montant[;eclair]`) et doublons
- `sw.js` : hors ligne · `guide.html` : pas-à-pas des raccourcis
- `markets.json` : données publiques des marchés, mises à jour chaque samedi par `.github/workflows/markets.yml` (`scripts/markets.mjs`)

## Mises à jour sans perte
Format des données versionné (`STATE_VERSION` dans `model.js`). À l’ouverture d’une nouvelle version, l’app fait une sauvegarde chiffrée des données, puis les migre ; si la migration échoue, elle remet la sauvegarde.

## Tests
`npm test` (Node 20+, aucune dépendance).
