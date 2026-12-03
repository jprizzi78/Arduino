// =====================================================
// Serveur web - Passage à niveau automatisé
// Express sert l'interface (dossier public/) et l'API.
// Les données sont enregistrées dans PostgreSQL si
// DATABASE_URL est défini, sinon en mémoire (voir db.js).
// =====================================================

const express = require("express");
const path = require("path");
const { creerStockage, PARAMS_DEFAUT } = require("./db");

const app = express();
const PORT = process.env.PORT || 3000; // Render fournit PORT automatiquement
const db = creerStockage();

const SOURCES = ["simulation", "maquette"];

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// Petit utilitaire : renvoie une erreur 500 propre si la base plante
const route = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err);
    res.status(500).json({ erreur: "Erreur serveur" });
  });

const limiteDe = (req, defaut, max) =>
  Math.min(max, Math.max(1, parseInt(req.query.limite, 10) || defaut));

// ----- État du serveur -----
app.get("/api/health", (req, res) => {
  res.json({ ok: true, stockage: db.type, base_de_donnees: db.type === "postgresql" });
});

// ----- Passages de train -----
app.get("/api/passages", route(async (req, res) => {
  res.json(await db.listerPassages(limiteDe(req, 200, 2000)));
}));

app.post("/api/passages", route(async (req, res) => {
  const { date_detection, duree_fermeture_ms, statut, source } = req.body || {};
  const date = new Date(date_detection);
  if (!date_detection || Number.isNaN(date.getTime()) ||
      typeof duree_fermeture_ms !== "number" || duree_fermeture_ms < 0) {
    return res.status(400).json({ erreur: "Données invalides" });
  }
  const passage = await db.ajouterPassage({
    date_detection: date.toISOString(),
    duree_fermeture_ms: Math.round(duree_fermeture_ms),
    statut: String(statut || "OK").slice(0, 20),
    source: SOURCES.includes(source) ? source : "simulation",
  });
  res.status(201).json(passage);
}));

// ----- Bouton du passage piéton -----
// Enregistre un appui (envoyé par le site ou par la maquette via le pont série)
app.post("/api/pieton", route(async (req, res) => {
  const source = (req.body && req.body.source) || "simulation";
  if (!SOURCES.includes(source)) return res.status(400).json({ erreur: "Source invalide" });
  res.status(201).json(await db.ajouterAppui(source));
}));

// Derniers appuis
app.get("/api/pieton", route(async (req, res) => {
  res.json(await db.listerAppuis(limiteDe(req, 50, 1000)));
}));

// Compteurs : total, aujourd'hui, 7 derniers jours...
app.get("/api/pieton/stats", route(async (req, res) => {
  res.json(await db.statsAppuis());
}));

// ----- Paramètres -----
app.get("/api/parametres", route(async (req, res) => {
  res.json(await db.lireParametres());
}));

app.put("/api/parametres", route(async (req, res) => {
  const recus = req.body || {};
  const nouveaux = {};
  for (const cle of Object.keys(PARAMS_DEFAUT)) {
    if (recus[cle] === undefined) continue;
    const valeur = Number(recus[cle]);
    if (!Number.isInteger(valeur) || valeur < 0 || valeur > 600000) {
      return res.status(400).json({ erreur: `Valeur invalide pour ${cle}` });
    }
    nouveaux[cle] = valeur;
  }
  res.json(await db.modifierParametres(nouveaux));
}));

// ----- Démarrage -----
db.init()
  .then(() => {
    app.listen(PORT, () => {
      console.log(`Serveur démarré sur le port ${PORT} (stockage : ${db.type})`);
    });
  })
  .catch((err) => {
    console.error("Impossible de se connecter à la base de données :", err.message);
    process.exit(1);
  });
