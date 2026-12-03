// =====================================================
// Pont série : Arduino Mega (USB) → site web
//
// L'Arduino Mega n'a pas de Wi-Fi. Ce petit programme tourne
// sur l'ordinateur branché à la carte : il lit le moniteur
// série et envoie les événements au site, qui les enregistre
// dans la base de données.
//
// Lignes reconnues (envoyées par Serial.println dans le .ino) :
//   BOUTON PIETON      → +1 appui piéton
//   TRAIN DETECTE      → début d'un passage + feu PN orange
//   FEU ROUGE          → feu PN rouge
//   FERMETURE BARRIERE → les barrières commencent à descendre
//   PASSAGE LIBRE      → fin du passage (enregistré avec sa durée) + feu PN vert
//   FEU PIETON ORANGE / FEU PIETON ROUGE / FEU PIETON VERT → feu du passage piéton
//
// Utilisation :
//   node pont-serie.js <port> <adresse du site>
//   ex. Windows : node pont-serie.js COM3 https://mon-site.onrender.com
//   ex. Mac     : node pont-serie.js /dev/tty.usbmodem14101 https://mon-site.onrender.com
// =====================================================

const { SerialPort } = require("serialport");
const { ReadlineParser } = require("@serialport/parser-readline");

const [, , port, site] = process.argv;
const BAUD = Number(process.env.BAUD || 9600);

if (!port || !site) {
  console.log("Utilisation : node pont-serie.js <port> <adresse du site>\n");
  SerialPort.list().then((ports) => {
    console.log("Ports série disponibles :");
    if (!ports.length) console.log("  (aucun — l'Arduino est-il branché ?)");
    ports.forEach((p) => console.log(`  ${p.path}  ${p.manufacturer || ""}`));
    process.exit(1);
  });
  return;
}

const URL_SITE = site.replace(/\/$/, "");

async function envoyer(chemin, donnees) {
  try {
    const res = await fetch(URL_SITE + chemin, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(donnees),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (err) {
    console.error(`  ✗ Envoi impossible vers ${chemin} : ${err.message}`);
    return null;
  }
}

// Mémoire du passage en cours
let dateDetection = null;
let debutFermeture = null;

// Comparaison sans accents ni majuscules ("Bouton piéton" = "BOUTON PIETON")
const normaliser = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toUpperCase().trim();

// Dernière couleur envoyée pour chaque feu (évite les doublons)
const couleurs = { passage_niveau: null, passage_pieton: null };

async function changerFeu(feu, couleur) {
  if (couleurs[feu] === couleur) return;
  couleurs[feu] = couleur;
  const r = await envoyer("/api/feux", { feu, couleur, source: "maquette" });
  if (r) console.log(`  ✓ Feu ${feu === "passage_niveau" ? "passage à niveau" : "passage piéton"} → ${couleur}`);
}

function couleurDans(ligne) {
  if (ligne.includes("ROUGE")) return "rouge";
  if (ligne.includes("ORANGE")) return "orange";
  if (ligne.includes("VERT")) return "vert";
  return null;
}

async function traiterLigne(brute) {
  const ligne = normaliser(brute);
  if (!ligne) return;
  console.log(`[Arduino] ${brute.trim()}`);

  // Feu du passage piéton
  if (ligne.includes("FEU") && ligne.includes("PIETON") && couleurDans(ligne)) {
    return changerFeu("passage_pieton", couleurDans(ligne));
  }
  // Feu du passage à niveau
  if (ligne.includes("TRAIN DETECTE")) changerFeu("passage_niveau", "orange");
  else if (ligne.includes("PASSAGE LIBRE")) changerFeu("passage_niveau", "vert");
  else if (ligne.includes("FEU") && couleurDans(ligne)) changerFeu("passage_niveau", couleurDans(ligne));

  if (ligne.includes("BOUTON PIETON")) {
    const r = await envoyer("/api/pieton", { source: "maquette" });
    if (r) console.log(`  ✓ Appui piéton n°${r.id} enregistré`);
  } else if (ligne.includes("TRAIN DETECTE")) {
    dateDetection = new Date();
    debutFermeture = null;
  } else if (ligne.includes("FERMETURE BARRIERE")) {
    debutFermeture = Date.now();
  } else if (ligne.includes("PASSAGE LIBRE") && dateDetection) {
    const r = await envoyer("/api/passages", {
      date_detection: dateDetection.toISOString(),
      duree_fermeture_ms: debutFermeture ? Date.now() - debutFermeture : 0,
      statut: "OK",
      source: "maquette",
    });
    if (r) console.log(`  ✓ Passage n°${r.id} enregistré`);
    dateDetection = null;
    debutFermeture = null;
  }
}

const serie = new SerialPort({ path: port, baudRate: BAUD });
const lecteur = serie.pipe(new ReadlineParser({ delimiter: "\n" }));

serie.on("open", () => console.log(`Connecté à ${port} (${BAUD} bauds) → ${URL_SITE}\nEn attente des messages de l'Arduino…`));
serie.on("error", (err) => {
  console.error("Erreur port série :", err.message);
  process.exit(1);
});
lecteur.on("data", traiterLigne);
