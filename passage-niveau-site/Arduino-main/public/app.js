// =====================================================
// Interface - Passage à niveau automatisé
// La machine à états du train reprend la logique du code
// Arduino (LIBRE → ORANGE → FERMETURE → ATTENTE_SORTIE →
// DEGAGEMENT → OUVERTURE → LIBRE).
// Le bouton piéton a sa propre petite séquence :
// feu route orange → feu route rouge + feu piéton vert → retour.
// Chaque appui sur le bouton est enregistré dans la base.
// =====================================================

const API = "/api";
const RAFRAICHISSEMENT_MS = 5000; // relecture de la base (appuis venant de la maquette)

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

let params = { ...PARAMS_DEFAUT };
let passages = [];
let appuis = [];          // derniers appuis piéton
let statsPieton = null;   // compteurs calculés par le serveur
let apiDisponible = false;

// ---------- Géométrie de la scène ----------
const CAPTEUR1_X = 110;
const CAPTEUR2_X = 690;
const CROISEMENT_X = 340;
const LONGUEUR_TRAIN = 252;
const TRAIN_DEPART = -LONGUEUR_TRAIN - 40;
const TRAIN_FIN = 860;
const PIETON_DEBUT_X = 330;
const PIETON_FIN_X = 470;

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

const pieton = {
  phase: null,          // null | "ORANGE" | "VERT"
  debutPhase: 0,
  demande: false,       // appui reçu pendant un passage de train
};

// ---------- Raccourcis DOM ----------
const $ = (id) => document.getElementById(id);
const el = {
  train: $("train"),
  bras: [$("barriere-1"), $("barriere-2")],
  routeR: document.querySelectorAll(".feu-route-rouge"),
  routeO: document.querySelectorAll(".feu-route-orange"),
  routeV: document.querySelectorAll(".feu-route-vert"),
  pietonR: $("feu-pieton-rouge"),
  pietonV: $("feu-pieton-vert"),
  silhouette: $("pieton"),
  svgBouton: $("svg-bouton"),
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
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const heureCourte = (d) => new Date(d).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

function memeJour(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function ilYa(date) {
  const s = Math.round((Date.now() - new Date(date).getTime()) / 1000);
  if (s < 10) return "à l'instant";
  if (s < 60) return `il y a ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  return new Date(date).toLocaleDateString("fr-FR");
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
    r.setAttribute("y", 172);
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

// ---------- Fonctions équivalentes à l'Arduino ----------
function changerEtat(nouvelEtat) {
  sys.etat = nouvelEtat;
  sys.debutEtat = performance.now();
}

// Feu demandé par la séquence du train
function feuTrain() {
  switch (sys.etat) {
    case "LIBRE": return "vert";
    case "ORANGE": return "orange";
    case "OUVERTURE": return "rouge";
    default: return "rouge";
  }
}

// Feu des voitures = le plus restrictif entre le train et le passage piéton
function feuRoute() {
  const t = feuTrain();
  const p = pieton.phase === "VERT" ? "rouge" : pieton.phase === "ORANGE" ? "orange" : "vert";
  if (t === "rouge" || p === "rouge") return "rouge";
  if (t === "orange" || p === "orange") return "orange";
  return "vert";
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
function demarrerCyclePieton() {
  pieton.demande = false;
  pieton.phase = "ORANGE";
  pieton.debutPhase = performance.now();
  log("FEU ROUTE ORANGE (piéton)", "violet");
}

function appuiBouton() {
  // Petit effet visuel sur le bouton du schéma
  el.svgBouton.classList.add("appuye");
  setTimeout(() => el.svgBouton.classList.remove("appuye"), 180);

  log("BOUTON PIETON APPUYE", "violet");
  enregistrerAppui();

  if (pieton.phase) return; // cycle déjà en cours : on compte l'appui, c'est tout
  if (sys.etat !== "LIBRE") {
    pieton.demande = true;
    log("Demande piéton mise en attente (train en cours)", "violet");
    return;
  }
  demarrerCyclePieton();
}

function majPieton(maintenant) {
  const temps = maintenant - pieton.debutPhase;
  if (pieton.phase === "ORANGE" && temps >= params.duree_orange) {
    pieton.phase = "VERT";
    pieton.debutPhase = maintenant;
    log("FEU PIETON VERT", "ok");
  } else if (pieton.phase === "VERT" && temps >= params.duree_pieton) {
    pieton.phase = null;
    log("FEU PIETON ROUGE");
  }
  // Une demande en attente est servie dès que le passage à niveau est libre
  if (!pieton.phase && pieton.demande && sys.etat === "LIBRE") demarrerCyclePieton();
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
        log("TRAIN DETECTE !", "warn");
        sys.trainVuSortie = false;
        sys.detectionDate = new Date();
        changerEtat("ORANGE");
      }
      break;

    case "ORANGE":
      if (temps >= params.duree_orange) {
        log("FEU ROUGE");
        log("FERMETURE BARRIERES");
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
        log("OUVERTURE BARRIERES");
        sys.barriereCible = 0;
        changerEtat("OUVERTURE");
      }
      break;

    case "OUVERTURE":
      if (temps >= params.duree_ouverture) {
        log("PASSAGE LIBRE", "ok");
        enregistrerPassage(maintenant - sys.debutFermeture);
        changerEtat("LIBRE");
      }
      break;
  }

  majPieton(maintenant);

  // Animation des barrières (le servo met ~0,6 s pour tourner)
  const pas = dt / 0.6;
  if (sys.barriere < sys.barriereCible) sys.barriere = Math.min(sys.barriereCible, sys.barriere + pas);
  if (sys.barriere > sys.barriereCible) sys.barriere = Math.max(sys.barriereCible, sys.barriere - pas);

  dessiner(d1, d2, entree, sortie, temps, maintenant);
  requestAnimationFrame(loop);
}

// ---------- Affichage ----------
const ORDRE = ["LIBRE", "ORANGE", "FERMETURE", "ATTENTE_SORTIE", "DEGAGEMENT", "OUVERTURE"];
const NOMS_FEU = { vert: "vert", orange: "orange", rouge: "rouge" };

function dessiner(d1, d2, entree, sortie, temps, maintenant) {
  el.train.setAttribute("transform", `translate(${sys.trainX.toFixed(1)} 0)`);
  const angle = (-90 * (1 - sys.barriere)).toFixed(1);
  el.bras.forEach((b) => b.setAttribute("transform", `rotate(${angle})`));

  // Feux route (les deux feux affichent la même couleur)
  const feu = feuRoute();
  el.routeR.forEach((n) => n.classList.toggle("on", feu === "rouge"));
  el.routeO.forEach((n) => n.classList.toggle("on", feu === "orange"));
  el.routeV.forEach((n) => n.classList.toggle("on", feu === "vert"));

  // Feu piéton + silhouette qui traverse
  const pietonVert = pieton.phase === "VERT";
  el.pietonR.classList.toggle("on", !pietonVert);
  el.pietonV.classList.toggle("on", pietonVert);
  el.silhouette.classList.toggle("visible", pietonVert);
  if (pietonVert) {
    const p = Math.min(1, (maintenant - pieton.debutPhase) / Math.max(1, params.duree_pieton * 0.85));
    const x = PIETON_DEBUT_X + (PIETON_FIN_X - PIETON_DEBUT_X) * p;
    el.silhouette.setAttribute("transform", `translate(${x.toFixed(1)} 46)`);
  }
  el.svgBouton.classList.toggle("demande", pieton.demande || pieton.phase === "ORANGE");

  const etatPieton = $("pieton-etat");
  etatPieton.classList.toggle("vert", pietonVert);
  etatPieton.classList.toggle("attente", !pietonVert && (pieton.demande || pieton.phase === "ORANGE"));
  $("pieton-etat-texte").textContent = pietonVert
    ? `Feu piéton vert · ${Math.max(0, (params.duree_pieton - (maintenant - pieton.debutPhase)) / 1000).toFixed(1)} s restantes`
    : pieton.phase === "ORANGE"
      ? "Demande acceptée · le feu route passe à l'orange"
      : pieton.demande
        ? "Demande en attente · un train est en cours"
        : "Feu piéton rouge · en attente d'un appui";

  // Capteurs
  el.c1.textContent = `${d1.toFixed(1)} cm`;
  el.c2.textContent = `${d2.toFixed(1)} cm`;
  el.s1.classList.toggle("on", entree);
  el.s2.classList.toggle("on", sortie);
  el.b1.classList.toggle("on", entree);
  el.b2.classList.toggle("on", sortie);

  // Badge + séquence
  el.badge.textContent = sys.etat.replace("_", " ");
  const ft = feuTrain();
  el.badge.className = "badge" + (ft === "orange" ? " orange" : ft === "rouge" ? " rouge" : "");
  el.timer.textContent = sys.etat === "LIBRE" ? "—" : `${(temps / 1000).toFixed(1)} s`;

  const idx = ORDRE.indexOf(sys.etat);
  document.querySelectorAll("#steps li").forEach((li, i) => {
    li.classList.toggle("active", i === idx);
    li.classList.toggle("done", idx > 0 && i > 0 && i < idx);
  });

  $("stat-barriere").textContent =
    sys.barriere >= 0.99 ? "Baissées" : sys.barriere <= 0.01 ? "Levées" : "En mouvement";
  $("stat-feu").textContent = `Feu route : ${NOMS_FEU[feu]}`;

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

$("btn-reset").addEventListener("click", () => {
  sys.trainActif = false;
  sys.trainX = TRAIN_DEPART;
  sys.barriereCible = 0;
  sys.trainVuSortie = false;
  pieton.phase = null;
  pieton.demande = false;
  changerEtat("LIBRE");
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
  });
});

// ---------- Appels API ----------
async function api(chemin, options = {}) {
  const res = await fetch(API + chemin, {
    headers: { "Content-Type": "application/json" },
    ...options,
  });
  if (!res.ok) throw new Error(res.status);
  return res.json();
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
    const cree = await api("/passages", { method: "POST", body: JSON.stringify(passage) });
    passages.unshift(cree);
  } catch {
    passages.unshift({ id: (passages[0]?.id || 0) + 1, ...passage });
  }
  majStatsTrains();
  afficherHistorique();
}

async function enregistrerAppui() {
  try {
    if (!apiDisponible) throw new Error("hors ligne");
    const cree = await api("/pieton", { method: "POST", body: JSON.stringify({ source: "simulation" }) });
    appuis.unshift(cree);
    statsPieton = await api("/pieton/stats");
  } catch {
    appuis.unshift({ id: (appuis[0]?.id || 0) + 1, date_appui: new Date().toISOString(), source: "simulation" });
    statsPieton = statsLocales();
  }
  majStatsPieton();
  afficherPieton();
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
    ? `${ilYa(s.dernier)}${s.heure_pointe !== null ? ` · pointe ${s.heure_pointe} h` : ""}`
    : "Heure de pointe : –";
}

// ---------- Onglet Passage piéton ----------
function afficherPieton() {
  dessinerGraphique((statsPieton || statsLocales()).sept_jours);

  $("table-pieton").innerHTML = appuis
    .map((a) => {
      const d = new Date(a.date_appui);
      const source = a.source === "maquette" ? "maquette" : "simulation";
      return `<tr>
        <td class="mono">${Number(a.id)}</td>
        <td>${d.toLocaleDateString("fr-FR")}</td>
        <td class="mono">${d.toLocaleTimeString("fr-FR")}</td>
        <td><span class="pill ${source}">${source === "maquette" ? "Maquette" : "Simulation"}</span></td>
      </tr>`;
    })
    .join("");
  $("pieton-vide").hidden = appuis.length > 0;
}

function dessinerGraphique(jours) {
  const svg = $("graphique");
  const L = 640, H = 260, gauche = 36, bas = 34, haut = 22;
  const zoneH = H - bas - haut;
  const max = Math.max(4, ...jours.map((j) => j.nombre));
  const pasGrille = Math.max(1, Math.ceil(max / 4));
  const maxAxe = pasGrille * 4;
  const largeur = (L - gauche) / jours.length;
  const aujourdHui = new Date().toLocaleDateString("fr-CA");

  let html = "";
  for (let v = 0; v <= maxAxe; v += pasGrille) {
    const y = haut + zoneH - (v / maxAxe) * zoneH;
    html += `<line class="grille" x1="${gauche}" x2="${L}" y1="${y}" y2="${y}" />`;
    html += `<text class="axe-y" x="${gauche - 8}" y="${y + 4}">${v}</text>`;
  }
  jours.forEach((j, i) => {
    const h = (j.nombre / maxAxe) * zoneH;
    const x = gauche + i * largeur + largeur * 0.2;
    const w = largeur * 0.6;
    const y = haut + zoneH - h;
    const [a, m, d] = j.jour.split("-").map(Number);
    const date = new Date(a, m - 1, d);
    const estAujourdhui = j.jour === aujourdHui;
    const nom = estAujourdhui ? "Auj." : date.toLocaleDateString("fr-FR", { weekday: "short", day: "numeric" });
    html += `<rect class="barre${estAujourdhui ? " aujourdhui" : ""}" x="${x}" y="${y}" width="${w}" height="${Math.max(h, 0)}" rx="5">
      <title>${date.toLocaleDateString("fr-FR")} : ${j.nombre} appui(s)</title></rect>`;
    if (j.nombre > 0) html += `<text class="val" x="${x + w / 2}" y="${y - 7}">${j.nombre}</text>`;
    html += `<text class="axe" x="${x + w / 2}" y="${H - 10}">${nom}</text>`;
  });
  svg.innerHTML = html;
}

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
      const source = p.source === "maquette" ? "maquette" : "simulation";
      return `<tr>
        <td class="mono">${Number(p.id)}</td>
        <td>${d.toLocaleDateString("fr-FR")}</td>
        <td class="mono">${d.toLocaleTimeString("fr-FR")}</td>
        <td class="mono">${(p.duree_fermeture_ms / 1000).toFixed(1)} s</td>
        <td><span class="pill ${source}">${source === "maquette" ? "Maquette" : "Simulation"}</span></td>
        <td><span class="pill">${echapper(p.statut)}</span></td>
      </tr>`;
    })
    .join("");
  $("table-vide").hidden = liste.length > 0;
  $("table-vide").textContent = $("filtre-date").value ? "Aucun passage pour cette date." : "Aucun passage enregistré pour l'instant.";
}

$("filtre-date").addEventListener("change", afficherHistorique);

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
    if (apiDisponible) return messageFormulaire("Erreur : valeurs refusées par le serveur", true);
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
// Permet de voir apparaître les appuis et passages envoyés par la vraie maquette.
async function rafraichir() {
  if (!apiDisponible) return;
  try {
    const [p, a, s] = await Promise.all([
      api("/passages"),
      api("/pieton?limite=50"),
      api("/pieton/stats"),
    ]);
    const nouveauxMaquette = a.filter((x) => x.source === "maquette" && !appuis.some((y) => y.id === x.id));
    if (appuis.length && nouveauxMaquette.length) {
      log(`${nouveauxMaquette.length} appui(s) reçu(s) de la maquette`, "violet");
    }
    passages = p;
    appuis = a;
    statsPieton = s;
    majStatsTrains();
    majStatsPieton();
    if ($("tab-pieton").classList.contains("active")) afficherPieton();
    if ($("tab-historique").classList.contains("active")) afficherHistorique();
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
    params = { ...PARAMS_DEFAUT, ...(await api("/parametres")) };
    const bdd = sante.stockage === "postgresql";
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

  remplirFormulaire();
  majStatsTrains();
  majStatsPieton();
  afficherHistorique();
  afficherPieton();
  log("SYSTEME PRET", "ok");
  log("En attente du train…");
  requestAnimationFrame(loop);
}

init();
