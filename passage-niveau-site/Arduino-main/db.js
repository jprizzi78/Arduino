// =====================================================
// Accès aux données
// - Si la variable d'environnement DATABASE_URL existe,
//   les données sont enregistrées dans PostgreSQL
//   (Render PostgreSQL, Neon, Supabase...).
// - Sinon, elles sont gardées en mémoire (pratique pour
//   tester en local, mais tout est perdu au redémarrage).
// =====================================================

const FUSEAU = process.env.FUSEAU_HORAIRE || "Europe/Paris";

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
        CREATE INDEX IF NOT EXISTS idx_appuis_date ON appuis_pieton (date_appui);
        CREATE INDEX IF NOT EXISTS idx_passages_date ON passages (date_detection);
      `);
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
  };
}

function creerStockage() {
  const url = process.env.DATABASE_URL;
  return url ? creerStockagePostgres(url) : creerStockageMemoire();
}

module.exports = { creerStockage, PARAMS_DEFAUT };
