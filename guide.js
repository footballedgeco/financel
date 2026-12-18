// Crée un fichier paiements.txt vide (une ligne d'explication) à ranger dans Fichiers.
document.getElementById('make-file').onclick = async () => {
  const m = document.getElementById('make-msg');
  const file = new File(['# FinanceL : une ligne par paiement, date;montant\n'], 'paiements.txt', { type: 'text/plain' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file] });
    } else {
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: 'paiements.txt' });
      document.body.append(a); a.click(); a.remove();
    }
    m.hidden = false; m.className = 'msg ok';
    m.textContent = 'Range-le dans Sur mon iPhone › FinanceL.';
  } catch (e) {
    if (e.name !== 'AbortError') { m.hidden = false; m.className = 'msg bad'; m.textContent = 'Impossible : ' + e.message; }
  }
};
