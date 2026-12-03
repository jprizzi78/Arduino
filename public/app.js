// =====================================================
// Interface - Passage à niveau automatisé
//
// Deux feux indépendants, comme sur la maquette :
//  - Feu du passage à niveau (PN) : commandé par le train
//    LIBRE → ORANGE → FERMETURE → ATTENTE_SORTIE →
//    DEGAGEMENT → OUVERTURE → LIBRE
//  - Feu du passage piéton (PP) : vert par défaut ;
//    un appui sur le bouton le fait passer à l'orange
//    puis au rouge pour que le piéton traverse.
//
// Chaque changement de couleur et chaque appui sur le
// bouton sont envoyés au serveur qui les enregistre dans
// la base de données. Les onglets lisent ensuite la base.
// =====================================================

const API = "/api";
const RAFRAICHISSEMENT_MS = 5000;   // relecture générale de la base
const RAFRAICHISSEMENT_FEUX_MS = 2000; // onglet Feux : plus souvent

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

const NOMS_FEUX = { passage_niveau: "Passage à niveau", passage_pieton: "Passage piéton" };

let params = { ...PARAMS_DEFAUT };
let passages = [];
let appuis = [];             // derniers appuis piéton
let statsPieton = null;      // compteurs calculés par le serveur
let changements = [];        // derniers changements de feux (lus dans la base)
let etatFeuxBase = null;     // couleur actuelle de chaque feu (lue dans la base)
let apiDisponible = false;
let stockage = "aucun";

// ---------- Géométrie de la scène ----------
const HAUTEUR_SCENE = 460;
const CAPTEUR1_X = 110;
const CAPTEUR2_X = 690;
const CROISEMENT_X = 340;
const LONGUEUR_TRAIN = 252;
const TRAIN_DEPART = -LONGUEUR_TRAIN - 40;
const TRAIN_FIN = 860;
const PIETON_Y = 126;
const PIETON_DEBUT_X = 326;
const PIETON_FIN_X = 474;

// ---------- Voitures ----------
// "s" = position de l'avant de la voiture le long de sa voie (0 = entrée de l'écran).
// Chaque voie a ses lignes d'arrêt : "s" de la ligne, feu qui la commande, et
// "sortie" = position que doit atteindre l'avant de la voiture précédente pour
// qu'on ait la place de traverser sans rester bloqué sur la voie ou le passage.
const VOITURE_L = 40;
const VOITURE_ECART = 10;
const VMAX = 85;        // px/s
const ACCEL = 70;       // px/s²
const FREINAGE = 260;   // px/s²
const VOIES = {
  S: { x: 371, sens: 1,  arrets: [{ s: 98, feu: "passage_pieton", sortie: 194 }, { s: 214, feu: "passage_niveau", sortie: 370 }] },
  N: { x: 429, sens: -1, arrets: [{ s: 126, feu: "passage_niveau", sortie: 280 }, { s: 306, feu: "passage_pieton", sortie: 402 }] },
};
const COULEURS_VOITURES = ["#e5e7eb", "#374151", "#dc2626", "#2563eb", "#f59e0b", "#059669", "#7c3aed", "#0f172a"];
const trafic = { actif: true, voitures: [], passees: 0, prochaine: { S: 0, N: 600 }, id: 0 };

// ---------- État du système ----------
const sys = {
  etat: "LIBRE",
  debutEtat: performance.now(),
  trainVuSortie: false,
  barriereCible: 0,     // 0 = levées, 1 = baissées
  barriere: 0,          // position animée
  trainX: TRAIN_DEPART,
  trainActif: false,
  vitesse: 70,          // px / s
  debutFermeture: null,
  detectionDate: null,
};

const pieton = { phase: null, debutPhase: 0 }; // phase : null (vert) | "ORANGE" | "ROUGE"

// Dernière couleur envoyée à la base pour chaque feu
const couleurEnvoyee = { passage_niveau: "vert", passage_pieton: "vert" };

// ---------- Raccourcis DOM ----------
const $ = (id) => document.getElementById(id);
const el = {
  train: $("train"),
  bras: [$("barriere-1"), $("barriere-2")],
  pnR: document.querySelectorAll(".feu-pn-rouge"),
  pnO: document.querySelectorAll(".feu-pn-orange"),
  pnV: document.querySelectorAll(".feu-pn-vert"),
  ppR: $("feu-pp-rouge"),
  ppO: $("feu-pp-orange"),
  ppV: $("feu-pp-vert"),
  silhouette: $("pieton"),
  svgBouton: $("svg-bouton"),
  coucheVoitures: $("voitures"),
  c1: $("txt-c1"),
  c2: $("txt-c2"),
  s1: $("sensor1-box"),
  s2: $("sensor2-box"),
  b1: $("beam1"),
  b2: $("beam2"),
  badge: $("badge-etat"),
  timer: $("timer"),
  log: $("log"),
  btnTrain: $("btn-train"),
};

// ---------- Utilitaires ----------
const echapper = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const heureCourte = (d) => new Date(d).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
const ongletActif = (nom) => $("tab-" + nom).classList.contains("active");
const pillSource = (src) => {
  const s = src === "maquette" ? "maquette" : "simulation";
  return `<span class="pill ${s}">${s === "maquette" ? "Maquette" : "Simulation"}</span>`;
};
const pillCouleur = (c) => `<span class="pill-couleur ${echapper(c)}"><i></i>${echapper(c)}</span>`;

function memeJour(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function ilYa(date) {
  const s = Math.round((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 5) return "à l'instant";
  if (s < 60) return `il y a ${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `il y a ${h} h`;
  return `le ${new Date(date).toLocaleDateString("fr-FR")}`;
}

function duree(ms) {
  if (ms === null || ms === undefined) return "en cours";
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1).replace(".", ",")} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ${Math.round(s % 60)} s`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

function animerValeur(id, valeur) {
  const n = $(id);
  const texte = String(valeur);
  if (n.textContent !== texte) {
    n.textContent = texte;
    n.classList.remove("pop");
    void n.offsetWidth; // relance l'animation
    n.classList.add("pop");
  }
}

// ---------- Traverses de la voie ----------
(function dessinerTraverses() {
  const g = $("traverses");
  for (let x = 6; x < 800; x += 26) {
    if (x > 330 && x < 462) continue; // pas de traverses sur la route
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    r.setAttribute("x", x);
    r.setAttribute("y", 252);
    r.setAttribute("width", 10);
    r.setAttribute("height", 44);
    r.setAttribute("class", "traverse");
    g.appendChild(r);
  }
})();

// ---------- Journal ----------
function log(msg, type = "") {
  const t = new Date().toLocaleTimeString("fr-FR");
  const ligne = document.createElement("div");
  ligne.innerHTML = `<span class="t">${t}</span><span class="${type}">${echapper(msg)}</span>`;
  el.log.appendChild(ligne);
  while (el.log.children.length > 300) el.log.firstChild.remove();
  el.log.scrollTop = el.log.scrollHeight;
}

// ---------- Couleur des feux ----------
function feuPN() {
  if (sys.etat === "LIBRE") return "vert";
  if (sys.etat === "ORANGE") return "orange";
  return "rouge";
}

function feuPP() {
  if (pieton.phase === "ORANGE") return "orange";
  if (pieton.phase === "ROUGE") return "rouge";
  return "vert";
}

// Envoie à la base chaque nouveau changement de couleur
function surveillerFeux() {
  const actuel = { passage_niveau: feuPN(), passage_pieton: feuPP() };
  for (const feu of Object.keys(actuel)) {
    if (actuel[feu] !== couleurEnvoyee[feu]) {
      couleurEnvoyee[feu] = actuel[feu];
      enregistrerChangement(feu, actuel[feu]);
    }
  }
}

// ---------- Fonctions équivalentes à l'Arduino ----------
function changerEtat(nouvelEtat) {
  sys.etat = nouvelEtat;
  sys.debutEtat = performance.now();
}

// Distance simulée vue par un capteur à ultrasons
function mesurerDistance(capteurX) {
  const avant = sys.trainX + LONGUEUR_TRAIN;
  const arriere = sys.trainX;
  if (sys.trainActif && capteurX >= arriere && capteurX <= avant) {
    return 5 + Math.random() * 2;           // le train est devant le capteur
  }
  return 140 + Math.random() * 8;           // rien devant
}

const trainDetecte = (distance) => distance > 0 && distance <= params.distance_detection;

// ---------- Passage piéton ----------
function appuiBouton() {
  el.svgBouton.classList.add("appuye");
  setTimeout(() => el.svgBouton.classList.remove("appuye"), 180);

  log("BOUTON PIETON APPUYE", "violet");
  enregistrerAppui();

  if (pieton.phase) return; // cycle déjà en cours : l'appui est compté, c'est tout
  pieton.phase = "ORANGE";
  pieton.debutPhase = performance.now();
  log("FEU PIETON ORANGE", "warn");
}

function majPieton(maintenant) {
  const temps = maintenant - pieton.debutPhase;
  if (pieton.phase === "ORANGE" && temps >= params.duree_orange) {
    pieton.phase = "ROUGE";
    pieton.debutPhase = maintenant;
    log("FEU PIETON ROUGE · le piéton traverse", "err");
  } else if (pieton.phase === "ROUGE" && temps >= params.duree_pieton) {
    pieton.phase = null;
    log("FEU PIETON VERT", "ok");
  }
}

// ---------- Voitures ----------
function couleurPourVoiture(feu) {
  if (feu === "passage_pieton") return feuPP();
  // Au passage à niveau, une barrière pas complètement levée compte comme un feu rouge
  return sys.barriere > 0.02 ? "rouge" : feuPN();
}

function creerVoiture(voie) {
  const couleur = COULEURS_VOITURES[Math.floor(Math.random() * COULEURS_VOITURES.length)];
  const g = document.createElementNS("http://www.w3.org/2000/svg", "g");
  g.setAttribute("class", "voiture");
  // Dessinée l'avant vers le bas (voie S) ; tournée de 180° pour la voie N
  g.innerHTML = `
    <g ${voie === "N" ? 'transform="rotate(180 0 20)"' : ""}>
      <rect x="-12" y="0" width="24" height="40" rx="7" fill="${couleur}" class="carrosserie" />
      <rect x="-9" y="6" width="18" height="6" rx="2" class="vitre" />
      <rect x="-9" y="25" width="18" height="8" rx="2" class="vitre" />
      <rect x="-10" y="-1" width="5" height="3" rx="1" class="feu-arriere" />
      <rect x="5" y="-1" width="5" height="3" rx="1" class="feu-arriere" />
      <rect x="-10" y="38" width="5" height="3" rx="1" class="phare" />
      <rect x="5" y="38" width="5" height="3" rx="1" class="phare" />
    </g>`;
  el.coucheVoitures.appendChild(g);
  return { id: ++trafic.id, voie, s: 0, v: VMAX * 0.85, freine: false, g };
}

function majTrafic(maintenant, dt) {
  // Apparition des voitures
  for (const voie of ["S", "N"]) {
    if (!trafic.actif || maintenant < trafic.prochaine[voie]) continue;
    const dansVoie = trafic.voitures.filter((v) => v.voie === voie);
    const derniere = dansVoie.reduce((m, v) => (m === null || v.s < m.s ? v : m), null);
    if (dansVoie.length < 7 && (!derniere || derniere.s - VOITURE_L > VOITURE_ECART + 4)) {
      trafic.voitures.push(creerVoiture(voie));
      trafic.prochaine[voie] = maintenant + 1400 + Math.random() * 2800;
    } else {
      trafic.prochaine[voie] = maintenant + 400;
    }
  }

  // Déplacement : chaque voiture suit celle de devant et respecte les feux
  for (const voie of ["S", "N"]) {
    const config = VOIES[voie];
    const file = trafic.voitures.filter((v) => v.voie === voie).sort((a, b) => b.s - a.s);
    file.forEach((car, i) => {
      const devant = file[i - 1];
      let limite = devant ? devant.s - VOITURE_L - VOITURE_ECART : Infinity;

      for (const arret of config.arrets) {
        if (car.s > arret.s + 0.5) continue; // ligne déjà franchie
        const couleur = couleurPourVoiture(arret.feu);
        const doitStopper =
          couleur === "rouge" ||
          (couleur === "orange" && (arret.s - car.s > 22 || car.v < 35)) ||
          // pas assez de place de l'autre côté : on ne s'engage pas
          (devant && devant.s - VOITURE_L - VOITURE_ECART < arret.sortie && devant.s > arret.s);
        if (doitStopper) {
          limite = Math.min(limite, arret.s);
          break;
        }
      }

      const d = limite - car.s;
      const vPermise = d <= 0 ? 0 : Math.sqrt(2 * FREINAGE * d);
      const nouvelleV = Math.max(0, Math.min(VMAX, car.v + ACCEL * dt, vPermise));
      car.freine = nouvelleV < car.v - 0.5 || nouvelleV < 2;
      car.s = Math.min(car.s + nouvelleV * dt, Math.max(car.s, limite));
      car.v = nouvelleV;
    });
  }

  // Sortie de l'écran
  trafic.voitures = trafic.voitures.filter((car) => {
    if (car.s - VOITURE_L > HAUTEUR_SCENE + 10) {
      car.g.remove();
      trafic.passees++;
      return false;
    }
    return true;
  });
}

function dessinerTrafic() {
  for (const car of trafic.voitures) {
    const voie = VOIES[car.voie];
    const haut = voie.sens === 1 ? car.s - VOITURE_L : HAUTEUR_SCENE - car.s;
    car.g.setAttribute("transform", `translate(${voie.x} ${haut.toFixed(1)})`);
    car.g.classList.toggle("freine", car.freine);
  }
  $("nb-voitures").textContent = trafic.passees;
  $("nb-arret").textContent = trafic.voitures.filter((c) => c.v < 2).length;
}

// ---------- Boucle principale (équivalent de loop()) ----------
let dernierTick = performance.now();

function loop(maintenant) {
  const dt = Math.min(0.1, (maintenant - dernierTick) / 1000);
  dernierTick = maintenant;

  // Déplacement du train
  if (sys.trainActif) {
    sys.trainX += sys.vitesse * dt;
    if (sys.trainX > TRAIN_FIN) {
      sys.trainActif = false;
      sys.trainX = TRAIN_DEPART;
    }
  }

  const d1 = mesurerDistance(CAPTEUR1_X);
  const d2 = mesurerDistance(CAPTEUR2_X);
  const entree = trainDetecte(d1);
  const sortie = trainDetecte(d2);
  const temps = maintenant - sys.debutEtat;

  switch (sys.etat) {
    case "LIBRE":
      if (entree) {
        log("TRAIN DETECTE ! · feu PN orange", "warn");
        sys.trainVuSortie = false;
        sys.detectionDate = new Date();
        changerEtat("ORANGE");
      }
      break;

    case "ORANGE":
      if (temps >= params.duree_orange) {
        log("FEU ROUGE", "err");
        log("FERMETURE BARRIERE");
        sys.barriereCible = 1;
        sys.debutFermeture = maintenant;
        changerEtat("FERMETURE");
      }
      break;

    case "FERMETURE":
      if (temps >= params.duree_fermeture) {
        log("BARRIERES FERMEES", "err");
        changerEtat("ATTENTE_SORTIE");
      }
      break;

    case "ATTENTE_SORTIE":
      if (sortie) sys.trainVuSortie = true;
      if (sys.trainVuSortie && !sortie) {
        log("TRAIN A QUITTE LE CAPTEUR");
        changerEtat("DEGAGEMENT");
      }
      break;

    case "DEGAGEMENT":
      if (sortie) {
        changerEtat("ATTENTE_SORTIE");
      } else if (temps >= params.duree_securite) {
        log("OUVERTURE BARRIERE");
        sys.barriereCible = 0;
        changerEtat("OUVERTURE");
      }
      break;

    case "OUVERTURE":
      if (temps >= params.duree_ouverture) {
        log("PASSAGE LIBRE · feu PN vert", "ok");
        enregistrerPassage(maintenant - sys.debutFermeture);
        changerEtat("LIBRE");
      }
      break;
  }

  majPieton(maintenant);
  surveillerFeux();

  // Animation des barrières (le servo met ~0,6 s pour tourner)
  const pas = dt / 0.6;
  if (sys.barriere < sys.barriereCible) sys.barriere = Math.min(sys.barriereCible, sys.barriere + pas);
  if (sys.barriere > sys.barriereCible) sys.barriere = Math.max(sys.barriereCible, sys.barriere - pas);

  majTrafic(maintenant, dt);
  dessiner(d1, d2, entree, sortie, temps, maintenant);
  requestAnimationFrame(loop);
}

// ---------- Affichage de la scène ----------
const ORDRE = ["LIBRE", "ORANGE", "FERMETURE", "ATTENTE_SORTIE", "DEGAGEMENT", "OUVERTURE"];

function allumer(rouge, orange, vert, couleur) {
  const set = (liste, on) => (liste.forEach ? liste.forEach((n) => n.classList.toggle("on", on)) : liste.classList.toggle("on", on));
  set(rouge, couleur === "rouge");
  set(orange, couleur === "orange");
  set(vert, couleur === "vert");
}

function dessiner(d1, d2, entree, sortie, temps, maintenant) {
  el.train.setAttribute("transform", `translate(${sys.trainX.toFixed(1)} 0)`);
  const angle = (-90 * (1 - sys.barriere)).toFixed(1);
  el.bras.forEach((b) => b.setAttribute("transform", `rotate(${angle})`));

  const pn = feuPN();
  const pp = feuPP();
  allumer(el.pnR, el.pnO, el.pnV, pn);
  allumer(el.ppR, el.ppO, el.ppV, pp);

  // Piéton : il attend que les voitures soient arrêtées puis traverse
  const tempsRouge = maintenant - pieton.debutPhase;
  const traverse = pieton.phase === "ROUGE" && tempsRouge > 500;
  el.silhouette.classList.toggle("visible", pieton.phase !== null);
  let xPieton = PIETON_DEBUT_X - 28; // attend sur le trottoir
  if (traverse) {
    const p = Math.min(1, (tempsRouge - 500) / Math.max(1, params.duree_pieton * 0.8));
    xPieton = PIETON_DEBUT_X + (PIETON_FIN_X - PIETON_DEBUT_X) * p;
  }
  el.silhouette.setAttribute("transform", `translate(${xPieton.toFixed(1)} ${PIETON_Y})`);
  el.svgBouton.classList.toggle("demande", pieton.phase === "ORANGE");

  const etatPieton = $("pieton-etat");
  etatPieton.className = "pieton-etat " + pp;
  $("pieton-etat-texte").textContent =
    pp === "rouge"
      ? `Feu rouge · le piéton traverse (${Math.max(0, (params.duree_pieton - tempsRouge) / 1000).toFixed(1)} s)`
      : pp === "orange"
        ? "Feu orange · les voitures ralentissent"
        : "Feu vert · les voitures passent";

  dessinerTrafic();

  // Capteurs
  el.c1.textContent = `${d1.toFixed(1)} cm`;
  el.c2.textContent = `${d2.toFixed(1)} cm`;
  el.s1.classList.toggle("on", entree);
  el.s2.classList.toggle("on", sortie);
  el.b1.classList.toggle("on", entree);
  el.b2.classList.toggle("on", sortie);

  // Badge + séquence
  el.badge.textContent = sys.etat.replace("_", " ");
  el.badge.className = "badge" + (pn === "orange" ? " orange" : pn === "rouge" ? " rouge" : "");
  el.timer.textContent = sys.etat === "LIBRE" ? "—" : `${(temps / 1000).toFixed(1)} s`;

  const idx = ORDRE.indexOf(sys.etat);
  document.querySelectorAll("#steps li").forEach((li, i) => {
    li.classList.toggle("active", i === idx);
    li.classList.toggle("done", idx > 0 && i > 0 && i < idx);
  });

  $("stat-barriere").textContent =
    sys.barriere >= 0.99 ? "Baissées" : sys.barriere <= 0.01 ? "Levées" : "En mouvement";
  $("stat-feu").textContent = `Feu PN ${pn} · feu piéton ${pp}`;

  el.btnTrain.disabled = sys.trainActif || sys.etat !== "LIBRE";
}

// ---------- Actions ----------
el.btnTrain.addEventListener("click", () => {
  if (sys.trainActif) return;
  // Vitesse calculée pour que le train arrive au croisement
  // juste après la fermeture des barrières
  const tempsAvantCroisement = (params.duree_orange + params.duree_fermeture) / 1000 + 0.7;
  sys.vitesse = Math.max(25, (CROISEMENT_X - CAPTEUR1_X) / tempsAvantCroisement);
  sys.trainX = TRAIN_DEPART;
  sys.trainActif = true;
  log("Simulation : un train approche…");
});

$("btn-pieton").addEventListener("click", appuiBouton);
el.svgBouton.addEventListener("click", appuiBouton);
el.svgBouton.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); appuiBouton(); }
});

$("chk-voitures").addEventListener("change", (e) => {
  trafic.actif = e.target.checked;
  if (!trafic.actif) {
    trafic.voitures.forEach((c) => c.g.remove());
    trafic.voitures = [];
  }
});

$("btn-reset").addEventListener("click", () => {
  sys.trainActif = false;
  sys.trainX = TRAIN_DEPART;
  sys.barriereCible = 0;
  sys.trainVuSortie = false;
  pieton.phase = null;
  changerEtat("LIBRE");
  trafic.voitures.forEach((c) => c.g.remove());
  trafic.voitures = [];
  trafic.passees = 0;
  log("Système réinitialisé", "ok");
});

$("btn-clear-log").addEventListener("click", () => (el.log.innerHTML = ""));

// ---------- Onglets ----------
document.querySelectorAll(".tab").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((t) => {
      t.classList.toggle("active", t === tab);
      t.setAttribute("aria-selected", t === tab);
    });
    document.querySelectorAll(".panel").forEach((p) => p.classList.remove("active"));
    $("tab-" + tab.dataset.tab).classList.add("active");
    if (tab.dataset.tab === "historique") afficherHistorique();
    if (tab.dataset.tab === "pieton") afficherPieton();
    if (tab.dataset.tab === "feux") chargerFeux();
    if (tab.dataset.tab === "base") chargerBase();
  });
});

// ---------- Appels API ----------
async function api(chemin, options = {}) {
  const res = await fetch(API + chemin, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.erreur || `Erreur ${res.status}`);
  return json;
}

async function enregistrerPassage(dureeMs) {
  const passage = {
    date_detection: (sys.detectionDate || new Date()).toISOString(),
    duree_fermeture_ms: Math.round(dureeMs),
    statut: "OK",
    source: "simulation",
  };
  try {
    if (!apiDisponible) throw new Error("hors ligne");
    passages.unshift(await api("/passages", { method: "POST", body: JSON.stringify(passage) }));
  } catch {
    passages.unshift({ id: (passages[0]?.id || 0) + 1, ...passage });
  }
  majStatsTrains();
  afficherHistorique();
}

async function enregistrerAppui() {
  try {
    if (!apiDisponible) throw new Error("hors ligne");
    appuis.unshift(await api("/pieton", { method: "POST", body: JSON.stringify({ source: "simulation" }) }));
    statsPieton = await api("/pieton/stats");
  } catch {
    appuis.unshift({ id: (appuis[0]?.id || 0) + 1, date_appui: new Date().toISOString(), source: "simulation" });
    statsPieton = statsLocales();
  }
  majStatsPieton();
  afficherPieton();
}

async function enregistrerChangement(feu, couleur) {
  try {
    if (!apiDisponible) throw new Error("hors ligne");
    await api("/feux", { method: "POST", body: JSON.stringify({ feu, couleur, source: "simulation" }) });
  } catch {
    // Mode hors ligne : on garde l'historique dans le navigateur
    const precedent = changements.find((c) => c.feu === feu);
    if (precedent) precedent.duree_ms = Date.now() - new Date(precedent.date_changement).getTime();
    changements.unshift({
      id: (changements[0]?.id || 0) + 1, feu, couleur,
      date_changement: new Date().toISOString(), source: "simulation", duree_ms: null,
    });
  }
  if (ongletActif("feux")) chargerFeux();
}

// Statistiques calculées dans le navigateur (mode hors ligne seulement)
function statsLocales() {
  const jours = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    jours.push(d);
  }
  const septJours = jours.map((d) => ({
    jour: d.toLocaleDateString("fr-CA"),
    nombre: appuis.filter((a) => memeJour(new Date(a.date_appui), d)).length,
  }));
  const heures = Array(24).fill(0);
  appuis.forEach((a) => heures[new Date(a.date_appui).getHours()]++);
  const max = Math.max(...heures);
  const maquette = appuis.filter((a) => a.source === "maquette").length;
  return {
    total: appuis.length,
    maquette,
    simulation: appuis.length - maquette,
    aujourdhui: septJours[6].nombre,
    semaine: septJours.reduce((s, j) => s + j.nombre, 0),
    dernier: appuis[0]?.date_appui || null,
    heure_pointe: max > 0 ? heures.indexOf(max) : null,
    sept_jours: septJours,
    par_heure: heures,
  };
}

// ---------- Statistiques ----------
function majStatsTrains() {
  const aujourdHui = new Date();
  const duJour = passages.filter((p) => memeJour(new Date(p.date_detection), aujourdHui));
  animerValeur("stat-passages", duJour.length);

  if (passages.length) {
    const moy = passages.reduce((s, p) => s + p.duree_fermeture_ms, 0) / passages.length;
    $("stat-moyenne").textContent = `${(moy / 1000).toFixed(1)} s`;
    $("stat-dernier").textContent = `Dernier : ${heureCourte(passages[0].date_detection)}`;
  } else {
    $("stat-moyenne").textContent = "–";
    $("stat-dernier").textContent = "Aucun passage";
  }
}

function majStatsPieton() {
  const s = statsPieton || statsLocales();
  animerValeur("stat-pieton-jour", s.aujourdhui);
  $("stat-pieton-total").textContent = `${s.total} au total`;

  animerValeur("p-total", s.total);
  $("p-repartition").textContent = `${s.maquette} maquette · ${s.simulation} simulation`;
  animerValeur("p-jour", s.aujourdhui);
  animerValeur("p-semaine", s.semaine);
  $("p-moyenne").textContent = `${(s.semaine / 7).toFixed(1).replace(".", ",")} par jour en moyenne`;
  $("p-dernier").textContent = s.dernier ? heureCourte(s.dernier) : "–";
  $("p-pointe").textContent = s.dernier
    ? `${ilYa(s.dernier)}${s.heure_pointe !== null ? ` · pointe à ${s.heure_pointe} h` : ""}`
    : "Heure de pointe : –";
}

// ---------- Graphiques en barres (SVG) ----------
function graphiqueBarres(svg, { largeur, hauteur, donnees, classeMis }) {
  const gauche = 34, bas = 30, haut = 22;
  const zoneH = hauteur - bas - haut;
  const max = Math.max(4, ...donnees.map((d) => d.valeur));
  const pas = Math.max(1, Math.ceil(max / 4));
  const maxAxe = pas * 4;
  const col = (largeur - gauche) / donnees.length;

  let html = "";
  for (let v = 0; v <= maxAxe; v += pas) {
    const y = haut + zoneH - (v / maxAxe) * zoneH;
    html += `<line class="grille" x1="${gauche}" x2="${largeur}" y1="${y}" y2="${y}" />`;
    html += `<text class="axe-y" x="${gauche - 8}" y="${y + 4}">${v}</text>`;
  }
  donnees.forEach((d, i) => {
    const h = (d.valeur / maxAxe) * zoneH;
    const w = col * 0.62;
    const x = gauche + i * col + (col - w) / 2;
    const y = haut + zoneH - h;
    html += `<rect class="barre${d.mis ? " " + classeMis : ""}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(5, w / 3)}"><title>${echapper(d.titre)}</title></rect>`;
    if (d.valeur > 0) html += `<text class="val" x="${x + w / 2}" y="${y - 7}">${d.valeur}</text>`;
    if (d.etiquette) html += `<text class="axe" x="${x + w / 2}" y="${hauteur - 8}">${d.etiquette}</text>`;
  });
  svg.innerHTML = html;
}

// ---------- Onglet Passage piéton ----------
function afficherPieton() {
  const s = statsPieton || statsLocales();
  const aujourdHui = new Date().toLocaleDateString("fr-CA");
  graphiqueBarres($("graphique"), {
    largeur: 640, hauteur: 260, classeMis: "aujourdhui",
    donnees: s.sept_jours.map((j) => {
      const [a, m, d] = j.jour.split("-").map(Number);
      const date = new Date(a, m - 1, d);
      const estAuj = j.jour === aujourdHui;
      return {
        valeur: j.nombre, mis: estAuj,
        etiquette: estAuj ? "Auj." : date.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" }),
        titre: `${date.toLocaleDateString("fr-FR")} : ${j.nombre} appui(s)`,
      };
    }),
  });

  const heureActuelle = new Date().getHours();
  graphiqueBarres($("graphique-heures"), {
    largeur: 960, hauteur: 200, classeMis: "aujourdhui",
    donnees: (s.par_heure || Array(24).fill(0)).map((n, h) => ({
      valeur: n, mis: h === heureActuelle,
      etiquette: h % 2 === 0 ? `${h}h` : "",
      titre: `${h} h – ${h + 1} h : ${n} appui(s)`,
    })),
  });

  $("table-pieton").innerHTML = appuis
    .map((a) => {
      const d = new Date(a.date_appui);
      return `<tr>
        <td class="mono">${Number(a.id)}</td>
        <td>${d.toLocaleDateString("fr-FR")}</td>
        <td class="mono">${d.toLocaleTimeString("fr-FR")}</td>
        <td>${pillSource(a.source)}</td>
      </tr>`;
    })
    .join("");
  $("pieton-vide").hidden = appuis.length > 0;
}

// ---------- Onglet Feux de circulation ----------
let friseMinutes = 10;

async function chargerFeux() {
  if (apiDisponible) {
    try {
      const [etat, liste] = await Promise.all([api("/feux/etat"), api("/feux?limite=600")]);
      etatFeuxBase = etat;
      changements = liste;
    } catch {
      return; // on réessaiera au prochain rafraîchissement
    }
  } else {
    etatFeuxBase = Object.keys(NOMS_FEUX).map((code) => {
      const dernier = changements.find((c) => c.feu === code);
      return {
        code, nom: `Feu du ${NOMS_FEUX[code].toLowerCase()}`,
        couleur: dernier?.couleur || null, date_changement: dernier?.date_changement || null,
        source: dernier?.source || null,
        changements_aujourdhui: changements.filter((c) => c.feu === code && memeJour(new Date(c.date_changement), new Date())).length,
      };
    });
  }
  afficherFeux();
}

function afficherFeux() {
  if (!etatFeuxBase) return;

  // Cartes "état actuel"
  $("feux-etat").innerHTML = etatFeuxBase
    .map((f) => {
      const c = f.couleur;
      return `<div class="card feu-carte ${c || "inconnu"}">
        <div class="feu-visuel" aria-hidden="true">
          <span class="lampe rouge ${c === "rouge" ? "on" : ""}"></span>
          <span class="lampe orange ${c === "orange" ? "on" : ""}"></span>
          <span class="lampe vert ${c === "vert" ? "on" : ""}"></span>
        </div>
        <div class="feu-infos">
          <span class="stat-label">${echapper(f.nom)}</span>
          <span class="feu-couleur">${c ? echapper(c) : "aucune donnée"}</span>
          <span class="stat-sub">${f.date_changement ? `depuis ${ilYa(f.date_changement).replace("il y a ", "")} · ${new Date(f.date_changement).toLocaleTimeString("fr-FR")}` : "Pas encore de changement enregistré"}</span>
          <div class="feu-meta">
            <span><strong>${f.changements_aujourdhui}</strong> changements aujourd'hui</span>
            ${f.source ? pillSource(f.source) : ""}
          </div>
        </div>
      </div>`;
    })
    .join("");

  dessinerFrise();

  // Tableau
  const filtre = $("filtre-feu").value;
  const liste = changements.filter((c) => !filtre || c.feu === filtre).slice(0, 200);
  $("table-feux").innerHTML = liste
    .map((c) => {
      const d = new Date(c.date_changement);
      return `<tr>
        <td class="mono">${Number(c.id)}</td>
        <td>${d.toLocaleDateString("fr-FR")}</td>
        <td class="mono">${d.toLocaleTimeString("fr-FR")}</td>
        <td>${NOMS_FEUX[c.feu] || echapper(c.feu)}</td>
        <td>${pillCouleur(c.couleur)}</td>
        <td class="mono">${duree(c.duree_ms)}</td>
        <td>${pillSource(c.source)}</td>
      </tr>`;
    })
    .join("");
  $("feux-vide").hidden = liste.length > 0;
}

function dessinerFrise() {
  const fin = Date.now();
  const debut = fin - friseMinutes * 60000;
  const pct = (t) => ((t - debut) / (fin - debut)) * 100;

  const lignes = Object.keys(NOMS_FEUX).map((code) => {
    const liste = changements
      .filter((c) => c.feu === code)
      .map((c) => ({ ...c, t: new Date(c.date_changement).getTime() }))
      .sort((a, b) => a.t - b.t);
    let segments = "";
    liste.forEach((c, i) => {
      const t1 = Math.max(c.t, debut);
      const t2 = i + 1 < liste.length ? liste[i + 1].t : fin;
      if (t2 <= debut) return;
      const titre = `${c.couleur} · ${new Date(c.t).toLocaleTimeString("fr-FR")} · ${duree(i + 1 < liste.length ? t2 - c.t : null)}`;
      segments += `<div class="seg ${echapper(c.couleur)}" style="left:${pct(t1)}%;width:${Math.max(0.15, pct(t2) - pct(t1))}%" title="${echapper(titre)}"></div>`;
    });
    return `<div class="frise-ligne">
      <span class="frise-nom">${NOMS_FEUX[code]}</span>
      <div class="frise-piste">${segments || '<span class="frise-vide">aucune donnée sur cette période</span>'}</div>
    </div>`;
  });

  let graduations = "";
  for (let i = 0; i <= 4; i++) {
    const t = debut + ((fin - debut) * i) / 4;
    graduations += `<span style="left:${i * 25}%">${i === 4 ? "maintenant" : new Date(t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit", second: friseMinutes <= 2 ? "2-digit" : undefined })}</span>`;
  }
  $("frise").innerHTML = lignes.join("") + `<div class="frise-axe"><span class="frise-nom"></span><div class="frise-graduations">${graduations}</div></div>`;
}

$("frise-duree").addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  friseMinutes = Number(b.dataset.min);
  $("frise-duree").querySelectorAll("button").forEach((x) => x.classList.toggle("actif", x === b));
  dessinerFrise();
});
$("filtre-feu").addEventListener("change", afficherFeux);

// ---------- Onglet Base de données ----------
let baseChargee = false;

async function chargerBase() {
  const zone = $("tables-schema");
  if (!apiDisponible) {
    $("base-type").textContent = "HORS LIGNE";
    zone.innerHTML = `<p class="empty">Le serveur n'est pas joignable : la structure de la base ne peut pas être lue.</p>`;
    return;
  }
  try {
    const base = await api("/base");
    const bdd = base.stockage === "postgresql";
    $("base-type").textContent = bdd ? "POSTGRESQL" : "MÉMOIRE";
    $("base-type").className = "badge" + (bdd ? "" : " orange");

    zone.innerHTML = base.tables
      .map((t) => `<div class="table-carte">
        <div class="table-carte-tete">
          <span class="table-nom">${echapper(t.nom)}</span>
          <span class="table-lignes">${t.lignes} ligne${t.lignes > 1 ? "s" : ""}</span>
        </div>
        <p class="table-role">${echapper(t.role)}</p>
        <ul class="colonnes">
          ${t.colonnes.map((c) => `<li title="${echapper(c.desc)}">
            <span class="col-nom">${c.cle ? '<span class="cle">PK</span>' : ""}${c.etrangere ? '<span class="cle fk">FK</span>' : ""}${echapper(c.nom)}</span>
            <span class="col-type">${echapper(c.type)}</span>
            ${c.etrangere ? `<span class="col-lien">→ ${echapper(c.etrangere)}</span>` : ""}
          </li>`).join("")}
        </ul>
      </div>`)
      .join("");

    if (!baseChargee) {
      $("sql-liste").innerHTML = base.requetes
        .map((r, i) => `<button class="sql-item${i === 0 ? " actif" : ""}" data-id="${echapper(r.id)}" role="listitem">${echapper(r.titre)}</button>`)
        .join("");
      $("sql-liste").requetes = base.requetes;
      baseChargee = true;
      executerRequete(base.requetes[0].id);
    }
  } catch (err) {
    zone.innerHTML = `<p class="empty">${echapper(err.message)}</p>`;
  }
}

// Coloration simple du SQL (mots-clés, textes, commentaires)
function colorerSQL(sql) {
  const motif = /(--[^\n]*)|('(?:[^']|'')*')|\b(SELECT|FROM|WHERE|GROUP BY|ORDER BY|LEFT JOIN|JOIN|ON|AS|LIMIT|DESC|ASC|AND|OR|WITH|OVER|PARTITION BY|IS NOT NULL|INTERVAL|AT TIME ZONE)\b|\b(COUNT|LEAD|ROUND|AVG|EXTRACT|EPOCH|DATE|TO_CHAR|HOUR)\b/g;
  let html = "";
  let pos = 0;
  for (const m of sql.matchAll(motif)) {
    html += echapper(sql.slice(pos, m.index));
    const cls = m[1] ? "com" : m[2] ? "str" : m[3] ? "kw" : "fn";
    html += `<span class="${cls}">${echapper(m[0])}</span>`;
    pos = m.index + m[0].length;
  }
  return html + echapper(sql.slice(pos));
}

async function executerRequete(id) {
  const requete = $("sql-liste").requetes.find((r) => r.id === id);
  $("sql-liste").querySelectorAll(".sql-item").forEach((b) => b.classList.toggle("actif", b.dataset.id === id));
  $("sql-code").innerHTML = colorerSQL(requete.sql);
  $("sql-meta").textContent = "Exécution…";
  try {
    const r = await api(`/base/requetes/${encodeURIComponent(id)}`);
    $("sql-meta").textContent = `${r.lignes.length} ligne${r.lignes.length > 1 ? "s" : ""} · ${r.duree_ms} ms`;
    $("sql-resultat").innerHTML = r.lignes.length
      ? `<table><thead><tr>${r.colonnes.map((c) => `<th>${echapper(c)}</th>`).join("")}</tr></thead>
         <tbody>${r.lignes.map((l) => `<tr>${r.colonnes.map((c) => {
           const v = l[c];
           return `<td class="mono">${["vert", "orange", "rouge"].includes(v) ? pillCouleur(v) : echapper(v)}</td>`;
         }).join("")}</tr>`).join("")}</tbody></table>`
      : `<p class="empty">La requête n'a renvoyé aucune ligne.</p>`;
  } catch (err) {
    $("sql-meta").textContent = "";
    $("sql-resultat").innerHTML = `<p class="empty">${echapper(err.message)}</p>`;
  }
}

$("sql-liste").addEventListener("click", (e) => {
  const b = e.target.closest(".sql-item");
  if (b) executerRequete(b.dataset.id);
});

// ---------- Historique des trains ----------
function passagesFiltres() {
  const f = $("filtre-date").value;
  if (!f) return passages;
  const [a, m, j] = f.split("-").map(Number);
  const cible = new Date(a, m - 1, j);
  return passages.filter((p) => memeJour(new Date(p.date_detection), cible));
}

function afficherHistorique() {
  const liste = passagesFiltres();
  $("table-passages").innerHTML = liste
    .map((p) => {
      const d = new Date(p.date_detection);
      return `<tr>
        <td class="mono">${Number(p.id)}</td>
        <td>${d.toLocaleDateString("fr-FR")}</td>
        <td class="mono">${d.toLocaleTimeString("fr-FR")}</td>
        <td class="mono">${(p.duree_fermeture_ms / 1000).toFixed(1)} s</td>
        <td>${pillSource(p.source)}</td>
        <td><span class="pill">${echapper(p.statut)}</span></td>
      </tr>`;
    })
    .join("");
  $("table-vide").hidden = liste.length > 0;
  $("table-vide").textContent = $("filtre-date").value ? "Aucun passage pour cette date." : "Aucun passage enregistré pour l'instant.";
}

$("filtre-date").addEventListener("change", afficherHistorique);

// ---------- Exports CSV ----------
function telechargerCSV(nom, lignes) {
  const csv = "﻿" + lignes.map((l) => l.join(";")).join("\n"); // BOM pour Excel
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = nom;
  a.click();
  URL.revokeObjectURL(a.href);
}

$("btn-export").addEventListener("click", () => {
  const lignes = [["id", "date_detection", "duree_fermeture_ms", "source", "statut"]];
  passagesFiltres().forEach((p) => lignes.push([p.id, p.date_detection, p.duree_fermeture_ms, p.source, p.statut]));
  telechargerCSV("passages.csv", lignes);
});

$("btn-export-pieton").addEventListener("click", async () => {
  let liste = appuis;
  try { if (apiDisponible) liste = await api("/pieton?limite=1000"); } catch {}
  const lignes = [["id", "date_appui", "source"]];
  liste.forEach((a) => lignes.push([a.id, a.date_appui, a.source]));
  telechargerCSV("appuis_pieton.csv", lignes);
});

$("btn-export-feux").addEventListener("click", () => {
  const filtre = $("filtre-feu").value;
  const lignes = [["id", "feu", "couleur", "date_changement", "duree_ms", "source"]];
  changements.filter((c) => !filtre || c.feu === filtre)
    .forEach((c) => lignes.push([c.id, c.feu, c.couleur, c.date_changement, c.duree_ms ?? "", c.source]));
  telechargerCSV("changements_feux.csv", lignes);
});

// ---------- Paramètres ----------
const form = $("form-params");

function remplirFormulaire() {
  for (const [cle, val] of Object.entries(params)) {
    if (form.elements[cle]) form.elements[cle].value = val;
  }
}

function messageFormulaire(texte, erreur = false) {
  const m = $("form-msg");
  m.textContent = texte;
  m.classList.toggle("erreur", erreur);
  setTimeout(() => (m.textContent = ""), 3000);
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const nouveaux = {};
  for (const cle of Object.keys(PARAMS_DEFAUT)) nouveaux[cle] = Number(form.elements[cle].value);

  try {
    if (!apiDisponible) throw new Error("hors ligne");
    params = await api("/parametres", { method: "PUT", body: JSON.stringify(nouveaux) });
    messageFormulaire("Paramètres enregistrés dans la base ✓");
  } catch (err) {
    if (apiDisponible) return messageFormulaire(`Erreur : ${err.message}`, true);
    params = nouveaux;
    messageFormulaire("Paramètres appliqués (hors ligne) ✓");
  }
  remplirFormulaire();
  log("Paramètres mis à jour", "ok");
});

$("btn-defaut").addEventListener("click", () => {
  params = { ...PARAMS_DEFAUT };
  remplirFormulaire();
  messageFormulaire("Valeurs par défaut chargées, pensez à enregistrer");
});

// ---------- Relecture de la base ----------
// Permet de voir apparaître ce qu'envoie la vraie maquette.
async function rafraichir() {
  if (!apiDisponible) return;
  try {
    const [p, a, s] = await Promise.all([api("/passages"), api("/pieton?limite=50"), api("/pieton/stats")]);
    const nouveauxMaquette = a.filter((x) => x.source === "maquette" && !appuis.some((y) => y.id === x.id));
    if (appuis.length && nouveauxMaquette.length) {
      log(`${nouveauxMaquette.length} appui(s) reçu(s) de la maquette`, "violet");
    }
    passages = p;
    appuis = a;
    statsPieton = s;
    majStatsTrains();
    majStatsPieton();
    if (ongletActif("pieton")) afficherPieton();
    if (ongletActif("historique")) afficherHistorique();
    if (ongletActif("base")) chargerBase();
  } catch {
    // le serveur ne répond pas pour l'instant : on réessaiera
  }
}

// ---------- Démarrage (équivalent de setup()) ----------
async function init() {
  const pastille = $("connexion");
  try {
    const sante = await api("/health");
    apiDisponible = true;
    stockage = sante.stockage;
    params = { ...PARAMS_DEFAUT, ...(await api("/parametres")) };
    const bdd = stockage === "postgresql";
    pastille.classList.add(bdd ? "online" : "memoire");
    $("connexion-texte").textContent = bdd ? "Base de données connectée" : "Serveur connecté · sans base";
    $("footer-stockage").textContent = bdd ? "données enregistrées dans PostgreSQL" : "données en mémoire (perdues au redémarrage)";
    await rafraichir();
    setInterval(rafraichir, RAFRAICHISSEMENT_MS);
  } catch {
    apiDisponible = false;
    $("connexion-texte").textContent = "Hors ligne · simulation seule";
    $("footer-stockage").textContent = "mode hors ligne";
  }

  setInterval(() => { if (ongletActif("feux")) chargerFeux(); }, RAFRAICHISSEMENT_FEUX_MS);

  remplirFormulaire();
  majStatsTrains();
  majStatsPieton();
  afficherHistorique();
  afficherPieton();
  log("SYSTEME PRET", "ok");
  log("Feux au vert · en attente du train…");
  requestAnimationFrame(loop);
}

init();
