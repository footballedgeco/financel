// Contenu fixe de l'app : catégories de départ, paramètres fiscaux, leçons, questionnaire, lexique.
// Rien ici n'est personnel. À mettre à jour une fois par an (impôts) ou quand les règles changent.

// ---------- catégories ----------
// Trois grandes familles. Les deux premières sont des catégories de dépenses (fam), chacune avec un montant par mois
// et un feu vert / orange / rouge. La troisième, l'épargne, ce sont les enveloppes (coussin, imprévus, voyage…).
export const FAMILIES = {
  oblig: { name: 'Obligatoire', help: 'Ce qu’il faut payer quoi qu’il arrive : loyer, énergie, téléphone, courses, transport.' },
  loisirs: { name: 'Loisirs', help: 'Ce que tu choisis de dépenser : shopping, restos, sorties, cadeaux.' },
};
export const EPARGNE = { name: 'Épargne', help: 'L’argent mis de côté, rangé par but : coussin de sécurité, imprévus, voyage, investir.' };

// w : poids de départ pour partager le budget (les deux premiers mois, avant de connaître tes habitudes).
export const DEFAULT_CATS = [
  { id: 'loyer', name: 'Loyer', fam: 'oblig', w: 0, color: 'lilac' },
  { id: 'gaz', name: 'Gaz', fam: 'oblig', w: 0, color: 'peach' },
  { id: 'elec', name: 'Électricité', fam: 'oblig', w: 0, color: 'sand' },
  { id: 'mobile', name: 'Forfait mobile', fam: 'oblig', w: 0, color: 'sky' },
  { id: 'wifi', name: 'Box internet', fam: 'oblig', w: 0, color: 'sky' },
  { id: 'abonnements', name: 'Abonnements mensuels', fam: 'oblig', w: 3, color: 'sand' },
  { id: 'factures', name: 'Assurances et factures', fam: 'oblig', w: 0, color: 'sky' },
  { id: 'courses', name: 'Courses', fam: 'oblig', w: 32, color: 'mint' },
  { id: 'transport', name: 'Transport', fam: 'oblig', w: 12, color: 'sky' },
  { id: 'sante', name: 'Santé', fam: 'oblig', w: 3, color: 'rose' },
  { id: 'shopping', name: 'Shopping', fam: 'loisirs', w: 10, color: 'rose' },
  { id: 'restos', name: 'Manger dehors', fam: 'loisirs', w: 10, color: 'peach' },
  { id: 'sorties', name: 'Sorties', fam: 'loisirs', w: 10, color: 'lilac' },
  { id: 'cadeaux', name: 'Cadeaux', fam: 'loisirs', w: 5, color: 'peach' },
  { id: 'maison', name: 'Maison', fam: 'loisirs', w: 6, color: 'lilac' },
  { id: 'autre', name: 'Autre', fam: 'loisirs', w: 4, color: 'grey' }, // « Autre » + quelques mots
];
// Enveloppes d'épargne de départ. kind : coussin (cible 3 mois d'obligatoire), impots, invest, projet (montant + date),
// pot (un montant fixe chaque mois, dépensé quand il faut : imprévus, voyage…).
export const DEFAULT_ENVELOPES = [
  { id: 'coussin', kind: 'coussin', name: 'Coussin de sécurité', saved: 0, target: 0 },
  { id: 'imprevus', kind: 'pot', name: 'Imprévus', saved: 0, monthly: 3000 },
  { id: 'voyage', kind: 'pot', name: 'Voyage', saved: 0, monthly: 0 },
  { id: 'impots', kind: 'impots', name: 'Impôts de septembre', saved: 0 },
  { id: 'invest', kind: 'invest', name: 'Investissement', saved: 0 },
];
// Catégorie créée seulement si un emprunt est en cours.
export const LOAN_CAT = { id: 'pret-remb', name: 'Remboursement d’emprunt', fam: 'oblig', w: 0, color: 'grey' };
// Les 5 grosses cases de « Classer » au départ (ensuite : les plus utilisées).
export const QUICK_CATS = ['courses', 'restos', 'transport', 'sorties', 'shopping'];
export const COLORS = ['mint', 'sky', 'peach', 'lilac', 'rose', 'sand', 'grey'];

// ---------- impôts (salarié, 1 part) ----------
// Barème de la loi de finances pour 2026 (revenus 2025), source service-public.gouv.fr.
// La loi de finances 2027 fixera celui des revenus 2026 : mettre à jour cette table quand il paraît.
export const TAX = {
  label: 'barème 2026 (revenus 2025)',
  brackets: [ // [jusqu'à (€), taux]
    [11600, 0], [29579, 0.11], [84577, 0.30], [181917, 0.41], [Infinity, 0.45],
  ],
  abattement: { rate: 0.10, min: 504, max: 14426 }, // frais professionnels forfaitaires
  decote: { seuil: 1982, forfait: 897, taux: 0.4525 }, // célibataire
  recouvrementMin: 61, // en dessous, l'impôt n'est pas réclamé
  etalementSeuil: 300, // au-delà, le solde est prélevé de septembre à décembre
};

// ---------- investissement ----------
export const SCENARIOS = [
  { id: 'defavorable', name: 'Défavorable', rate: 0.00, help: 'Les marchés ne montent pas du tout sur la période. C’est rare sur 10 ans, mais ça arrive.' },
  { id: 'prudent', name: 'Prudent', rate: 0.03, help: '3 % par an après frais : une hypothèse basse pour un placement diversifié.' },
  { id: 'moyen', name: 'Moyen', rate: 0.05, help: '5 % par an après frais : proche de la moyenne passée des actions mondiales sur longue durée, sans garantie.' },
];

export const PROFILES = {
  prudent: {
    name: 'Prudent',
    text: 'Tu préfères dormir tranquille. Une petite part en actions (environ 30 %), le reste sur des supports sans risque de perte : livrets, fonds en euros d’assurance-vie.',
    actions: 30,
  },
  equilibre: {
    name: 'Équilibré',
    text: 'Tu acceptes des hauts et des bas pour mieux gagner sur la durée. Environ 60 % en actions mondiales diversifiées, 40 % sans risque.',
    actions: 60,
  },
  dynamique: {
    name: 'Dynamique',
    text: 'Tu investis pour longtemps et une baisse ne te fait pas vendre. Environ 85 % en actions mondiales diversifiées, 15 % sans risque.',
    actions: 85,
  },
};

// 6 questions. Chaque réponse vaut 0, 1 ou 2 points.
export const QUIZ = [
  { q: 'Dans combien de temps penses-tu avoir besoin de cet argent ?', a: ['Moins de 3 ans', 'Entre 3 et 8 ans', 'Plus de 8 ans'] },
  { q: 'Ton placement de 1 000 € baisse à 800 € en quelques mois. Tu fais quoi ?', a: ['Je vends tout', 'J’attends sans rien faire', 'J’en rachète un peu'] },
  { q: 'Qu’est-ce qui compte le plus pour toi ?', a: ['Ne rien perdre', 'Un peu des deux', 'Faire grossir mon argent'] },
  { q: 'As-tu déjà placé de l’argent ailleurs que sur un livret ?', a: ['Jamais', 'Un peu', 'Oui, plusieurs fois'] },
  { q: 'Si tu perdais ton travail, ton coussin pour imprévus suffirait combien de temps ?', a: ['Moins d’un mois', '1 à 3 mois', 'Plus de 3 mois'] },
  { q: 'Pour quoi veux-tu investir ?', a: ['Un projet dans moins de 5 ans', 'Un projet lointain (achat, études…)', 'Ma retraite ou ma liberté plus tard'] },
];
export function profileFromAnswers(answers) {
  const score = answers.reduce((s, x) => s + x, 0);
  if (answers[0] === 0 || score <= 4) return 'prudent';
  if (score <= 8) return 'equilibre';
  return 'dynamique';
}

// ---------- leçons (une par semaine, 2 minutes) ----------
// {livretA} est remplacé par le taux du jour quand il est connu.
export const LESSONS = [
  {
    title: 'Les intérêts composés',
    q: 'Pourquoi commencer tôt change tout ?',
    body: [
      'Quand ton argent rapporte des intérêts, ces intérêts rapportent à leur tour des intérêts l’année suivante. C’est l’effet « boule de neige ».',
      'Exemple : 100 € par mois pendant 10 ans, c’est 12 000 € versés. À 5 % par an, tu aurais environ 15 500 €. Sur 30 ans, 36 000 € versés deviennent environ 83 000 € : plus de la moitié vient des intérêts.',
      'Le temps compte plus que le montant. Commencer petit, mais tôt, bat souvent commencer gros, mais tard.',
    ],
    keep: 'Le temps est ton meilleur allié. Un petit montant régulier suffit pour démarrer.',
  },
  {
    title: 'Risque et durée',
    q: 'Pourquoi certains placements montent et descendent ?',
    body: [
      'Un placement qui peut rapporter plus peut aussi baisser. Les actions (des parts d’entreprises) font les montagnes russes d’une année à l’autre.',
      'Mais plus tu gardes longtemps, plus ces secousses se lissent. Sur une année, les actions mondiales peuvent perdre 30 %. Sur 15 ans ou plus, elles ont presque toujours fini en hausse par le passé, sans que ce soit garanti.',
      'Règle simple : l’argent dont tu as besoin avant 5 ans ne va pas en actions. Il reste sur un livret.',
    ],
    keep: 'Court terme : livret. Long terme : tu peux accepter des hauts et des bas.',
  },
  {
    title: 'La diversification',
    q: 'Pourquoi ne pas mettre tous ses œufs dans le même panier ?',
    body: [
      'Si tu mets tout ton argent sur une seule entreprise et qu’elle fait faillite, tu perds tout. Si tu le répartis sur 1 500 entreprises de 20 pays, la faillite d’une seule ne se voit presque pas.',
      'C’est ça, diversifier : répartir entre beaucoup d’entreprises, de pays et de secteurs. Les pertes des uns sont compensées par les gains des autres.',
      'Bonne nouvelle : un seul fonds bien choisi (on en parle dans la leçon sur les ETF) peut te donner cette diversification d’un coup.',
    ],
    keep: 'Beaucoup de petites parts dans beaucoup d’entreprises, plutôt qu’un gros pari.',
  },
  {
    title: 'Les frais',
    q: 'Pourquoi 1 % de frais, c’est beaucoup ?',
    body: [
      'Les frais se prélèvent chaque année, que ton placement gagne ou perde. 2 % par an semblent peu, mais sur 20 ans ils peuvent manger près d’un tiers de tes gains.',
      'Regarde toujours : les frais d’entrée (sur chaque versement), les frais de gestion (chaque année), et les frais du fonds lui-même.',
      'Les banques en ligne et les fonds indiciels (ETF) ont en général des frais bien plus bas que les fonds vendus en agence.',
    ],
    keep: 'Des frais bas, c’est du rendement en plus, garanti.',
  },
  {
    title: 'Les livrets',
    q: 'À quoi sert un livret A ?',
    body: [
      'Le livret A et le LDDS sont des comptes d’épargne sans risque : tu ne peux pas perdre d’argent, tu peux le retirer quand tu veux, et les intérêts ne sont pas imposés.',
      'Leur taux est fixé par l’État ({livretA}). Il protège à peu près de la hausse des prix, sans plus.',
      'C’est l’endroit idéal pour ton coussin pour imprévus et tes projets proches. Plafonds : 22 950 € pour le livret A, 12 000 € pour le LDDS. Si tes revenus sont modestes, le LEP rapporte davantage.',
    ],
    keep: 'Livret = argent disponible et sans risque. Parfait pour le coussin et les projets proches.',
  },
  {
    title: 'L’assurance-vie',
    q: 'Une assurance-vie, c’est une assurance ?',
    body: [
      'Malgré son nom, c’est surtout une enveloppe pour épargner. Tu peux retirer ton argent quand tu veux.',
      'À l’intérieur, deux grandes familles : le fonds en euros (sans risque de perte, rendement modeste) et les unités de compte (actions, fonds… qui peuvent monter ou baisser).',
      'Son atout : après 8 ans, les gains retirés sont peu imposés. On peut l’ouvrir tôt avec un petit montant pour faire démarrer ce délai.',
    ],
    keep: 'Une enveloppe souple, avantageuse après 8 ans. Choisis-la avec des frais bas.',
  },
  {
    title: 'Le PEA',
    q: 'À quoi sert un PEA ?',
    body: [
      'Le Plan d’épargne en actions est une enveloppe pour placer en actions européennes, et dans certains fonds qui suivent les bourses mondiales.',
      'Après 5 ans, les gains ne paient plus d’impôt sur le revenu (seuls les prélèvements sociaux restent dus). Avant 5 ans, un retrait ferme le plan dans la plupart des cas.',
      'Il est fait pour l’argent placé longtemps. On peut l’ouvrir tôt, même avec quelques euros, pour faire courir le délai de 5 ans.',
    ],
    keep: 'Le PEA, c’est pour le long terme : 5 ans minimum.',
  },
  {
    title: 'Les ETF',
    q: 'Un ETF, c’est quoi ?',
    body: [
      'Un ETF (ou fonds indiciel) est un panier qui copie un indice : par exemple les 1 500 plus grandes entreprises du monde. Acheter une part, c’est posséder un petit bout de toutes.',
      'Ses avantages : très diversifié, frais très bas, simple à suivre. Personne n’essaie de « deviner » le marché à ta place.',
      'On en trouve dans un PEA, un compte-titres ou certaines assurances-vie. FinanceL ne te dira jamais lequel acheter : c’est le rôle d’un conseiller agréé. Elle t’aide à comprendre quoi regarder (indice suivi, frais, enveloppe).',
    ],
    keep: 'Un ETF monde = beaucoup de diversification pour très peu de frais.',
  },
  {
    title: 'L’investissement programmé',
    q: 'Faut-il attendre le bon moment ?',
    body: [
      'Personne ne sait prévoir le meilleur moment pour acheter. Même les professionnels se trompent souvent.',
      'La solution : investir le même montant chaque mois, automatiquement, quoi qu’il arrive. Quand les prix baissent, ton argent achète plus de parts ; quand ils montent, un peu moins. Sur la durée, ça lisse ton prix d’achat.',
      'Tu programmes un versement le lendemain de ta paie, et tu n’y penses plus.',
    ],
    keep: 'Un montant fixe chaque mois, automatique. Pas besoin de deviner le marché.',
  },
  {
    title: 'Garder son calme',
    q: 'Que faire quand la bourse baisse ?',
    body: [
      'Les baisses font partie du voyage. Les bourses mondiales ont perdu plus de 30 % en 2008 et en 2020, puis sont remontées au-dessus de leur niveau d’avant quelques années plus tard.',
      'Vendre pendant une baisse, c’est transformer une perte temporaire en perte définitive. Ceux qui gardent leurs placements, et continuent leurs versements, s’en sortent mieux en général.',
      'C’est pour ça qu’on garde un coussin pour imprévus sur un livret : pour ne jamais être obligé de vendre au mauvais moment.',
    ],
    keep: 'Pendant une baisse : ne rien vendre, continuer ses versements.',
  },
];

// ---------- lexique (toucher un mot pour l'explication) ----------
export const TERMS = {
  'livret A': 'Compte d’épargne de l’État, sans risque et sans impôt. Tu retires quand tu veux. Plafond : 22 950 €.',
  'LDDS': 'Livret de développement durable et solidaire : comme le livret A (même taux, sans impôt), plafond 12 000 €.',
  'LEP': 'Livret d’épargne populaire : mieux rémunéré, réservé aux revenus modestes. Demande à ta banque si tu y as droit.',
  'ETF': 'Fonds qui copie un indice boursier (par exemple les grandes entreprises du monde). Très diversifié et peu de frais.',
  'PEA': 'Plan d’épargne en actions : enveloppe pour placer en actions, sans impôt sur les gains après 5 ans.',
  'assurance-vie': 'Enveloppe d’épargne souple : fonds sans risque ou placements en bourse, avantageuse après 8 ans.',
  'taux neutre': 'Taux d’impôt que ton employeur applique tant que les impôts ne connaissent pas encore tes revenus. Il est souvent trop bas : le reste se paie l’année suivante.',
  'net imposable': 'Ligne de ta fiche de paie qui sert à calculer l’impôt. Elle est un peu plus haute que le net payé.',
  'prélèvement à la source': 'L’impôt retiré directement de ton salaire chaque mois par ton employeur.',
  'coussin pour imprévus': 'De l’argent mis de côté sur un livret pour payer une panne, un médecin ou un mois difficile sans t’endetter. Cible : 3 mois de dépenses obligatoires.',
  'dépense annuelle': 'Une facture qui tombe une fois par an (assurance, taxe, abonnement à l’année). L’app la prépare un peu chaque mois pour qu’elle ne te surprenne pas.',
  'cagnotte': 'L’argent déjà mis de côté pour une dépense précise. Il reste sur ton livret jusqu’au jour où la facture tombe.',
  'diversification': 'Répartir son argent sur beaucoup de placements différents pour que la chute d’un seul ne fasse pas trop mal.',
};

// ---------- dépenses annuelles ----------
export const ANNUAL_SUGGESTIONS = ['Assurance auto', 'Assurance habitation', 'Taxe foncière', 'Abonnement à l’année', 'Contrôle technique', 'Cotisation de sport', 'Frais de banque'];
// Niveaux d'urgence : nom court, phrase, classe de couleur.
export const LEVELS = {
  maintenant: { name: 'Ce mois-ci', kind: 'bad', text: 'Elle tombe ce mois-ci.' },
  urgent: { name: 'Urgent', kind: 'bad', text: 'Elle arrive bientôt : on met plus de côté pour elle.' },
  rattraper: { name: 'À rattraper', kind: 'warn', text: 'Un peu de retard : un peu plus chaque mois pour la rattraper.' },
  tranquille: { name: 'Tranquille', kind: 'ok', text: 'À ce rythme, elle sera prête à temps.' },
  facture: { name: 'Lissée', kind: 'ok', text: 'Sa moyenne mensuelle sur 12 mois est comptée chaque mois ; la vraie facture est payée par cette réserve.' },
  lisse: { name: 'Lissée', kind: 'ok', text: '1/12 du montant est mis de côté chaque mois ; la cagnotte paie la facture entière, même si elle n’est pas encore pleine.' },
  pret: { name: 'Prête', kind: 'ok', text: 'La cagnotte est pleine. Plus rien à mettre de côté.' },
};

// ---------- arbre de l'argent : ce que veut dire chaque branche ----------
export const PARTS = {
  salaire: { color: 'accent', text: 'Ton salaire net du mois, le point de départ de toute la répartition.' },
  oblig: { color: 'lilac', text: 'Ce qu’il faut payer quoi qu’il arrive : loyer, énergie, téléphone, courses, transport. Les paiements fixes sont comptés d’office.' },
  impots: { color: 'sand', text: 'Ce qui manque à l’impôt prélevé sur ta paie. On le met de côté jusqu’en août pour le solde de septembre.' },
  annuel: { color: 'peach', text: 'Les factures qui tombent une fois par an. Un peu chaque mois, la plus proche d’abord, pour ne jamais être surprise.' },
  epargne: { color: 'sky', text: 'L’argent mis de côté, rangé par but : imprévus, voyage, coussin de sécurité, puis investir. À virer sur ton livret.' },
  loisirs: { color: 'rose', text: 'Ce que tu choisis de dépenser : shopping, restos, sorties, cadeaux. Avec l’obligatoire, c’est le « Il te reste » de l’accueil.' },
  marge: { color: 'grey', text: 'Ce qui n’est attribué nulle part : il reste sur ton compte, en marge de sécurité.' },
};
