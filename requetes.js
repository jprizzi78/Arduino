// =====================================================
// Description de la base + requêtes SQL d'exemple
// affichées dans l'onglet "Base de données" du site.
// Les visiteurs ne peuvent lancer QUE ces requêtes-là
// (pas de SQL libre : sinon n'importe qui pourrait
// effacer la base).
// =====================================================

const { FUSEAU } = require("./db");
const TZ = `'${FUSEAU}'`;

const SCHEMA = [
  {
    nom: "feux",
    role: "Les feux tricolores de la maquette",
    colonnes: [
      { nom: "id", type: "SERIAL", cle: true, desc: "Numéro unique du feu" },
      { nom: "code", type: "VARCHAR(30)", desc: "Identifiant : 'passage_niveau' ou 'passage_pieton'" },
      { nom: "nom", type: "VARCHAR(60)", desc: "Nom affiché sur le site" },
      { nom: "description", type: "VARCHAR(160)", desc: "Ce qui commande ce feu" },
    ],
  },
  {
    nom: "changements_feux",
    role: "Un enregistrement à chaque fois qu'un feu change de couleur",
    colonnes: [
      { nom: "id", type: "SERIAL", cle: true, desc: "Numéro unique (auto-incrémenté)" },
      { nom: "feu_id", type: "INTEGER", etrangere: "feux.id", desc: "Feu concerné (clé étrangère vers feux)" },
      { nom: "couleur", type: "VARCHAR(10)", desc: "'vert', 'orange' ou 'rouge' (contrainte CHECK)" },
      { nom: "date_changement", type: "TIMESTAMPTZ", desc: "Moment où la couleur a changé" },
      { nom: "source", type: "VARCHAR(20)", desc: "'maquette' ou 'simulation'" },
    ],
  },
  {
    nom: "appuis_pieton",
    role: "Un enregistrement par appui sur le bouton du passage piéton",
    colonnes: [
      { nom: "id", type: "SERIAL", cle: true, desc: "Numéro unique (auto-incrémenté)" },
      { nom: "date_appui", type: "TIMESTAMPTZ", desc: "Date et heure de l'appui" },
      { nom: "source", type: "VARCHAR(20)", desc: "'maquette' ou 'simulation'" },
    ],
  },
  {
    nom: "passages",
    role: "Un enregistrement par train passé au passage à niveau",
    colonnes: [
      { nom: "id", type: "SERIAL", cle: true, desc: "Numéro unique (auto-incrémenté)" },
      { nom: "date_detection", type: "TIMESTAMPTZ", desc: "Moment où le capteur 1 a vu le train" },
      { nom: "duree_fermeture_ms", type: "INTEGER", desc: "Durée pendant laquelle les barrières sont restées baissées" },
      { nom: "statut", type: "VARCHAR(20)", desc: "Résultat du passage ('OK')" },
      { nom: "source", type: "VARCHAR(20)", desc: "'maquette' ou 'simulation'" },
    ],
  },
  {
    nom: "parametres",
    role: "Réglages du système, modifiables depuis l'onglet Paramètres",
    colonnes: [
      { nom: "cle", type: "VARCHAR(40)", cle: true, desc: "Nom du paramètre (ex. duree_orange)" },
      { nom: "valeur", type: "INTEGER", desc: "Valeur du paramètre (ms, cm ou degrés)" },
    ],
  },
];

const REQUETES = [
  {
    id: "derniers-changements",
    titre: "Les 15 derniers changements de feu (avec JOIN)",
    sql: `SELECT c.id,
       f.nom AS feu,
       c.couleur,
       TO_CHAR(c.date_changement AT TIME ZONE ${TZ}, 'DD/MM/YYYY HH24:MI:SS') AS date_heure,
       c.source
FROM changements_feux c
JOIN feux f ON f.id = c.feu_id
ORDER BY c.date_changement DESC
LIMIT 15;`,
  },
  {
    id: "changements-par-couleur",
    titre: "Nombre de passages à chaque couleur, par feu",
    sql: `SELECT f.nom AS feu, c.couleur, COUNT(*) AS nombre
FROM changements_feux c
JOIN feux f ON f.id = c.feu_id
GROUP BY f.nom, c.couleur
ORDER BY f.nom, nombre DESC;`,
  },
  {
    id: "duree-couleurs",
    titre: "Durée moyenne de chaque couleur (fonction LEAD)",
    sql: `WITH durees AS (
  SELECT feu_id, couleur,
         LEAD(date_changement) OVER (PARTITION BY feu_id ORDER BY date_changement)
           - date_changement AS duree
  FROM changements_feux
)
SELECT f.nom AS feu, d.couleur,
       COUNT(*) AS fois,
       ROUND(AVG(EXTRACT(EPOCH FROM d.duree))::numeric, 1) AS duree_moyenne_s
FROM durees d
JOIN feux f ON f.id = d.feu_id
WHERE d.duree IS NOT NULL
  AND d.duree < INTERVAL '10 minutes'  -- ignore les nuits où tout était éteint
GROUP BY f.nom, d.couleur
ORDER BY f.nom, d.couleur;`,
  },
  {
    id: "appuis-par-source",
    titre: "Nombre d'appuis piéton par source",
    sql: `SELECT source, COUNT(*) AS nombre
FROM appuis_pieton
GROUP BY source
ORDER BY nombre DESC;`,
  },
  {
    id: "appuis-par-jour",
    titre: "Appuis piéton par jour",
    sql: `SELECT TO_CHAR(DATE(date_appui AT TIME ZONE ${TZ}), 'DD/MM/YYYY') AS jour,
       COUNT(*) AS nombre
FROM appuis_pieton
GROUP BY DATE(date_appui AT TIME ZONE ${TZ})
ORDER BY DATE(date_appui AT TIME ZONE ${TZ}) DESC
LIMIT 7;`,
  },
  {
    id: "heures-chargees",
    titre: "Heures où le bouton est le plus utilisé",
    sql: `SELECT EXTRACT(HOUR FROM date_appui AT TIME ZONE ${TZ})::int AS heure,
       COUNT(*) AS nombre
FROM appuis_pieton
GROUP BY heure
ORDER BY nombre DESC
LIMIT 5;`,
  },
  {
    id: "derniers-appuis",
    titre: "Les 10 derniers appuis",
    sql: `SELECT id,
       TO_CHAR(date_appui AT TIME ZONE ${TZ}, 'DD/MM/YYYY HH24:MI:SS') AS date_heure,
       source
FROM appuis_pieton
ORDER BY appuis_pieton.date_appui DESC
LIMIT 10;`,
  },
  {
    id: "trains-par-jour",
    titre: "Trains par jour et durée moyenne de fermeture",
    sql: `SELECT TO_CHAR(DATE(date_detection AT TIME ZONE ${TZ}), 'DD/MM/YYYY') AS jour,
       COUNT(*) AS trains,
       ROUND(AVG(duree_fermeture_ms) / 1000.0, 1) AS moyenne_s
FROM passages
GROUP BY DATE(date_detection AT TIME ZONE ${TZ})
ORDER BY DATE(date_detection AT TIME ZONE ${TZ}) DESC
LIMIT 7;`,
  },
  {
    id: "fermetures-longues",
    titre: "Les 5 fermetures de barrières les plus longues",
    sql: `SELECT id,
       TO_CHAR(date_detection AT TIME ZONE ${TZ}, 'DD/MM/YYYY HH24:MI') AS date_heure,
       ROUND(duree_fermeture_ms / 1000.0, 1) AS duree_s,
       source
FROM passages
ORDER BY duree_fermeture_ms DESC
LIMIT 5;`,
  },
  {
    id: "parametres",
    titre: "Paramètres enregistrés",
    sql: `SELECT cle, valeur
FROM parametres
ORDER BY cle;`,
  },
];

module.exports = { SCHEMA, REQUETES };
