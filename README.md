# FinanceL · prototype (étape 1)

App web installable (PWA), sans serveur, sans statistiques. Vérifie :
1. le raccourci « Transaction » (Apple Pay) → fichier `paiements.txt` (date;montant) → l'app, sans doublon ;
2. Face ID (passkey + extension WebAuthn PRF) qui déverrouille la clé AES-GCM 256 des données ;
3. la persistance du stockage IndexedDB sur plusieurs semaines.

Fichiers : `index.html` (écrans), `app.js` (logique), `vault.js` (IndexedDB + chiffrement), `parse.js` (lecture des lignes, doublons), `words.js` (liste BIP39 française pour le code de secours), `sw.js` (hors ligne), `guide.html` (pas-à-pas de test).

Hébergement : GitHub Pages, à la racine du dépôt. Aucune étape de build.
