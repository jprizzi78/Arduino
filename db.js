// =====================================================
// Accès aux données
// - Si la variable d'environnement DATABASE_URL existe,
//   les données sont enregistrées dans PostgreSQL
//   (Render PostgreSQL, Neon, Supabase...).
// - Sinon, elles sont gardées en mémoire (pratique pour
//   tester en local, mais tout est perdu au redémarrage).
// =====================================================

const FUSEAU = process.env.FUSEAU_HORAIRE || "Europe/Paris";

const FEUX = [
  { code: "passage_niveau", nom: "Feu du passage à niveau", description: "2 feux synchronisés, commandés par les capteurs du train" },
  { code: "passage_pieton", nom: "Feu du passage piéton", description: "Feu tricolore commandé par le bouton piéton" },
];
const COULEURS = ["vert", "orange", "rouge"];

const PARAMS_DEFAUT = {
  duree_orange: 2000,
  duree_fermeture: 1000,
  duree_securite: 2000,
  duree_ouverture: 1000,
  duree_pieton: 5000,
  distance_detection: 12,
  angle_ouvert: 0,
  angle_ferme: 90,
};

// "2026-12-03" pour une date, dans le fuseau de la France
const formatJour = new Intl.DateTimeFormat("fr-CA", {
  timeZone: FUSEAU, year: "numeric", month: "2-digit", day: "2-digit",
});
const jourDe = (d) => formatJour.format(new Date(d));

// Les 7 derniers jours (du plus ancien au plus récent), au format "AAAA-MM-JJ"
function septDerniersJours() {
  const jours = [];
  for (let i = 6; i >= 0; i--) jours.push(jourDe(Date.now() - i * 86400000));
  return jours;
}

// -----------------------------------------------------
// Version PostgreSQL
// -----------------------------------------------------
function creerStockagePostgres(url) {
  const { Pool } = require("pg");
  const local = /localhost|127\.0\.0\.1/.test(url);
  const pool = new Pool({
    connectionString: url,
    ssl: local ? false : { rejectUnauthorized: false },
  });

  return {
    type: "postgresql",

    async init() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS passages (
          id                 SERIAL PRIMARY KEY,
          date_detection     TIMESTAMPTZ NOT NULL,
          duree_fermeture_ms INTEGER     NOT NULL,
          statut             VARCHAR(20) NOT NULL DEFAULT 'OK',
          source             VARCHAR(20) NOT NULL DEFAULT 'simulation'
        );
        CREATE TABLE IF NOT EXISTS appuis_pieton (
          id         SERIAL PRIMARY KEY,
          date_appui TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          source     VARCHAR(20) NOT NULL DEFAULT 'simulation'
        );
        CREATE TABLE IF NOT EXISTS parametres (
          cle    VARCHAR(40) PRIMARY KEY,
          valeur INTEGER     NOT NULL
        );
        CREATE TABLE IF NOT EXISTS feux (
          id          SERIAL PRIMARY KEY,
          code        VARCHAR(30)  NOT NULL UNIQUE,
          nom         VARCHAR(60)  NOT NULL,
          description VARCHAR(160) NOT NULL DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS changements_feux (
          id              SERIAL PRIMARY KEY,
          feu_id          INTEGER     NOT NULL REFERENCES feux (id),
          couleur         VARCHAR(10) NOT NULL CHECK (couleur IN ('vert', 'orange', 'rouge')),
          date_changement TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          source          VARCHAR(20) NOT NULL DEFAULT 'simulation'
        );
        CREATE INDEX IF NOT EXISTS idx_changements_feu_date ON changements_feux (feu_id, date_changement);
        CREATE INDEX IF NOT EXISTS idx_appuis_date ON appuis_pieton (date_appui);
        CREATE INDEX IF NOT EXISTS idx_passages_date ON passages (date_detection);
      `);
      // Les deux feux de la maquette
      for (const f of FEUX) {
        await pool.query(
          `INSERT INTO feux (code, nom, description) VALUES ($1, $2, $3)
           ON CONFLICT (code) DO UPDATE SET nom = EXCLUDED.nom, description = EXCLUDED.description`,
          [f.code, f.nom, f.description]
        );
      }
      // Paramètres par défaut (seulement ceux qui n'existent pas encore)
      for (const [cle, valeur] of Object.entries(PARAMS_DEFAUT)) {
        await pool.query(
          "INSERT INTO parametres (cle, valeur) VALUES ($1, $2) ON CONFLICT (cle) DO NOTHING",
          [cle, valeur]
        );
      }
    },

    // ----- Passages -----
    async listerPassages(limite) {
      const { rows } = await pool.query(
        `SELECT id, date_detection, duree_fermeture_ms, statut, source
           FROM passages ORDER BY date_detection DESC LIMIT $1`,
        [limite]
      );
      return rows;
    },

    async ajouterPassage(p) {
      const { rows } = await pool.query(
        `INSERT INTO passages (date_detection, duree_fermeture_ms, statut, source)
         VALUES ($1, $2, $3, $4)
         RETURNING id, date_detection, duree_fermeture_ms, statut, source`,
        [p.date_detection, p.duree_fermeture_ms, p.statut, p.source]
      );
      return rows[0];
    },

    // ----- Appuis sur le bouton piéton -----
    async ajouterAppui(source) {
      const { rows } = await pool.query(
        "INSERT INTO appuis_pieton (source) VALUES ($1) RETURNING id, date_appui, source",
        [source]
      );
      return rows[0];
    },

    async listerAppuis(limite) {
      const { rows } = await pool.query(
        "SELECT id, date_appui, source FROM appuis_pieton ORDER BY date_appui DESC LIMIT $1",
        [limite]
      );
      return rows;
    },

    async statsAppuis() {
      const jours = septDerniersJours();
      const { rows: [totaux] } = await pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE source = 'maquette')::int AS maquette,
                MAX(date_appui) AS dernier
           FROM appuis_pieton`
      );
      const { rows: parJour } = await pool.query(
        `SELECT to_char(date_appui AT TIME ZONE $1, 'YYYY-MM-DD') AS jour,
                COUNT(*)::int AS nombre
           FROM appuis_pieton
          WHERE date_appui >= NOW() - INTERVAL '8 days'
          GROUP BY 1`,
        [FUSEAU]
      );
      const { rows: parHeure } = await pool.query(
        `SELECT EXTRACT(HOUR FROM date_appui AT TIME ZONE $1)::int AS heure,
                COUNT(*)::int AS nombre
           FROM appuis_pieton GROUP BY 1`,
        [FUSEAU]
      );
      return construireStats(totaux, parJour, parHeure, jours);
    },

    // ----- Changements de couleur des feux -----
    async ajouterChangement(code, couleur, source) {
      const { rows } = await pool.query(
        `INSERT INTO changements_feux (feu_id, couleur, source)
         SELECT id, $2, $3 FROM feux WHERE code = $1
         RETURNING id, couleur, date_changement, source, $1::text AS feu`,
        [code, couleur, source]
      );
      return rows[0];
    },

    // Derniers changements (avec la durée pendant laquelle chaque couleur est restée allumée)
    async listerChangements(limite, code) {
      const { rows } = await pool.query(
        `SELECT * FROM (
           SELECT c.id, f.code AS feu, c.couleur, c.date_changement, c.source,
                  EXTRACT(EPOCH FROM (
                    LEAD(c.date_changement) OVER (PARTITION BY c.feu_id ORDER BY c.date_changement, c.id)
                    - c.date_changement)) * 1000 AS duree_ms
             FROM changements_feux c
             JOIN feux f ON f.id = c.feu_id
            WHERE c.date_changement >= NOW() - INTERVAL '2 days'
         ) t
         WHERE ($2::text IS NULL OR feu = $2)
         ORDER BY date_changement DESC, id DESC
         LIMIT $1`,
        [limite, code || null]
      );
      return rows.map((r) => ({ ...r, duree_ms: r.duree_ms === null ? null : Math.round(Number(r.duree_ms)) }));
    },

    // Couleur actuelle de chaque feu + nombre de changements aujourd'hui
    async etatFeux() {
      const { rows } = await pool.query(
        `SELECT f.code, f.nom,
                d.couleur, d.date_changement, d.source,
                (SELECT COUNT(*) FROM changements_feux c
                  WHERE c.feu_id = f.id
                    AND DATE(c.date_changement AT TIME ZONE $1) = DATE(NOW() AT TIME ZONE $1))::int AS changements_aujourdhui
           FROM feux f
           LEFT JOIN LATERAL (
             SELECT couleur, date_changement, source FROM changements_feux c
              WHERE c.feu_id = f.id ORDER BY date_changement DESC, id DESC LIMIT 1
           ) d ON TRUE
          ORDER BY f.id`,
        [FUSEAU]
      );
      return rows;
    },

    // ----- Outils pour l'onglet "Base de données" -----
    async compterLignes() {
      const { rows: [r] } = await pool.query(
        `SELECT (SELECT COUNT(*) FROM feux)::int             AS feux,
                (SELECT COUNT(*) FROM changements_feux)::int AS changements_feux,
                (SELECT COUNT(*) FROM appuis_pieton)::int    AS appuis_pieton,
                (SELECT COUNT(*) FROM passages)::int         AS passages,
                (SELECT COUNT(*) FROM parametres)::int       AS parametres`
      );
      return r;
    },

    // Exécute une requête PRÉDÉFINIE (jamais du SQL tapé par un visiteur)
    async executer(sql) {
      const { rows, fields } = await pool.query(sql);
      return { colonnes: fields.map((f) => f.name), lignes: rows };
    },

    // ----- Paramètres -----
    async lireParametres() {
      const { rows } = await pool.query("SELECT cle, valeur FROM parametres");
      const params = { ...PARAMS_DEFAUT };
      for (const r of rows) if (r.cle in params) params[r.cle] = r.valeur;
      return params;
    },

    async modifierParametres(nouveaux) {
      for (const [cle, valeur] of Object.entries(nouveaux)) {
        await pool.query(
          `INSERT INTO parametres (cle, valeur) VALUES ($1, $2)
           ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur`,
          [cle, valeur]
        );
      }
      return this.lireParametres();
    },
  };
}

// -----------------------------------------------------
// Version en mémoire (sans base de données)
// -----------------------------------------------------
function creerStockageMemoire() {
  const params = { ...PARAMS_DEFAUT };
  const passages = [];
  const appuis = [];
  const changements = [];
  let idChangement = 1;
  let idPassage = 1;
  let idAppui = 1;

  return {
    type: "memoire",
    async init() {},

    async listerPassages(limite) {
      return [...passages].reverse().slice(0, limite);
    },
    async ajouterPassage(p) {
      const passage = { id: idPassage++, ...p };
      passages.push(passage);
      return passage;
    },

    async ajouterAppui(source) {
      const appui = { id: idAppui++, date_appui: new Date().toISOString(), source };
      appuis.push(appui);
      return appui;
    },
    async listerAppuis(limite) {
      return [...appuis].reverse().slice(0, limite);
    },
    async statsAppuis() {
      const jours = septDerniersJours();
      const compteJour = {};
      const compteHeure = {};
      const heureDe = new Intl.DateTimeFormat("en-GB", { timeZone: FUSEAU, hour: "2-digit", hourCycle: "h23" });
      for (const a of appuis) {
        const j = jourDe(a.date_appui);
        compteJour[j] = (compteJour[j] || 0) + 1;
        const h = Number(heureDe.format(new Date(a.date_appui)));
        compteHeure[h] = (compteHeure[h] || 0) + 1;
      }
      const totaux = {
        total: appuis.length,
        maquette: appuis.filter((a) => a.source === "maquette").length,
        dernier: appuis.length ? appuis[appuis.length - 1].date_appui : null,
      };
      return construireStats(
        totaux,
        Object.entries(compteJour).map(([jour, nombre]) => ({ jour, nombre })),
        Object.entries(compteHeure).map(([heure, nombre]) => ({ heure: Number(heure), nombre })),
        jours
      );
    },

    async ajouterChangement(code, couleur, source) {
      const c = { id: idChangement++, feu: code, couleur, date_changement: new Date().toISOString(), source };
      changements.push(c);
      if (changements.length > 5000) changements.shift();
      return c;
    },
    async listerChangements(limite, code) {
      const prochain = {};
      const resultat = [];
      for (let i = changements.length - 1; i >= 0; i--) {
        const c = changements[i];
        const suivant = prochain[c.feu];
        prochain[c.feu] = c;
        if (code && c.feu !== code) continue;
        resultat.push({
          ...c,
          duree_ms: suivant ? new Date(suivant.date_changement) - new Date(c.date_changement) : null,
        });
        if (resultat.length >= limite) break;
      }
      return resultat;
    },
    async etatFeux() {
      const aujourdhui = jourDe(Date.now());
      return FEUX.map((f) => {
        const liste = changements.filter((c) => c.feu === f.code);
        const d = liste[liste.length - 1];
        return {
          code: f.code, nom: f.nom,
          couleur: d ? d.couleur : null,
          date_changement: d ? d.date_changement : null,
          source: d ? d.source : null,
          changements_aujourdhui: liste.filter((c) => jourDe(c.date_changement) === aujourdhui).length,
        };
      });
    },

    async compterLignes() {
      return {
        feux: FEUX.length,
        changements_feux: changements.length,
        appuis_pieton: appuis.length,
        passages: passages.length,
        parametres: Object.keys(params).length,
      };
    },
    async executer() {
      throw new Error("Requêtes SQL disponibles uniquement avec PostgreSQL");
    },

    async lireParametres() {
      return { ...params };
    },
    async modifierParametres(nouveaux) {
      Object.assign(params, nouveaux);
      return { ...params };
    },
  };
}

// Met en forme les statistiques de la même façon pour les deux versions
function construireStats(totaux, parJour, parHeure, jours) {
  const map = Object.fromEntries(parJour.map((r) => [r.jour, r.nombre]));
  const septJours = jours.map((jour) => ({ jour, nombre: map[jour] || 0 }));
  const heures = Array.from({ length: 24 }, (_, h) => {
    const r = parHeure.find((x) => x.heure === h);
    return r ? r.nombre : 0;
  });
  const maxHeure = Math.max(...heures);
  return {
    total: totaux.total,
    maquette: totaux.maquette,
    simulation: totaux.total - totaux.maquette,
    aujourdhui: septJours[6].nombre,
    semaine: septJours.reduce((s, j) => s + j.nombre, 0),
    dernier: totaux.dernier,
    heure_pointe: maxHeure > 0 ? heures.indexOf(maxHeure) : null,
    sept_jours: septJours,
    par_heure: heures,
  };
}

function creerStockage() {
  const url = process.env.DATABASE_URL;
  return url ? creerStockagePostgres(url) : creerStockageMemoire();
}

module.exports = { creerStockage, PARAMS_DEFAUT, FUSEAU, FEUX, COULEURS };
