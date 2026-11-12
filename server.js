// =====================================================
// Serveur web - Passage à niveau automatisé
// Express sert l'interface (dossier public/) et une petite API.
// Pour l'instant les données sont gardées EN MÉMOIRE
// (elles disparaissent au redémarrage).
// Les endroits marqués "TODO SQL" seront à remplacer
// par des requêtes vers la base de données.
// =====================================================

const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000; // Render fournit PORT automatiquement

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

// ----- Données temporaires (TODO SQL : table "parametres") -----
let parametres = {
  duree_orange: 2000,
  duree_fermeture: 1000,
  duree_securite: 2000,
  duree_ouverture: 1000,
  distance_detection: 12,
  angle_ouvert: 0,
  angle_ferme: 90,
};

// ----- Données temporaires (TODO SQL : table "passages") -----
let passages = [];
let prochainId = 1;

// Quelques passages d'exemple pour que l'historique ne soit pas vide
(function exemples() {
  const maintenant = Date.now();
  for (let i = 6; i >= 1; i--) {
    passages.push({
      id: prochainId++,
      date_detection: new Date(maintenant - i * 47 * 60 * 1000).toISOString(),
      duree_fermeture_ms: 8000 + Math.round(Math.random() * 6000),
      statut: "OK",
    });
  }
})();

// ----- Routes API -----

app.get("/api/health", (req, res) => {
  res.json({ ok: true, base_de_donnees: false });
});

// Liste des passages (le plus récent en premier)
app.get("/api/passages", (req, res) => {
  // TODO SQL : SELECT * FROM passages ORDER BY date_detection DESC
  res.json([...passages].reverse());
});

// Enregistrer un passage
app.post("/api/passages", (req, res) => {
  const { date_detection, duree_fermeture_ms, statut } = req.body || {};
  if (!date_detection || typeof duree_fermeture_ms !== "number") {
    return res.status(400).json({ erreur: "Données invalides" });
  }
  // TODO SQL : INSERT INTO passages (...) VALUES (...)
  const passage = {
    id: prochainId++,
    date_detection,
    duree_fermeture_ms,
    statut: statut || "OK",
  };
  passages.push(passage);
  res.status(201).json(passage);
});

// Lire les paramètres
app.get("/api/parametres", (req, res) => {
  // TODO SQL : SELECT * FROM parametres
  res.json(parametres);
});

// Modifier les paramètres
app.put("/api/parametres", (req, res) => {
  const nouveaux = req.body || {};
  for (const cle of Object.keys(parametres)) {
    if (nouveaux[cle] !== undefined) {
      const valeur = Number(nouveaux[cle]);
      if (Number.isNaN(valeur) || valeur < 0) {
        return res.status(400).json({ erreur: `Valeur invalide pour ${cle}` });
      }
      parametres[cle] = valeur;
    }
  }
  // TODO SQL : UPDATE parametres SET ...
  res.json(parametres);
});

app.listen(PORT, () => {
  console.log(`Serveur démarré sur le port ${PORT}`);
});
