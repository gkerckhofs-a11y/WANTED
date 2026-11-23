const { initializeApp, getApps } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const data = require("./data.json");
function demoDatabase() {
  const { FIRESTORE_EMULATOR_HOST: host, GCLOUD_PROJECT: project } = process.env;
  if (!/^127\.0\.0\.1:\d+$/.test(host || "") || project !== "demo-wanted") {
    throw new Error("Initialisation et effacement réservés à l’émulateur local demo-wanted.");
  }
  if (!getApps().length) initializeApp({ projectId: project });
  return getFirestore();
}

function normalizeNickname(value) {
  return String(value || "").trim().toLowerCase().normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/['’`´"\-_.\s]/g, "");
}

async function seedAll() {
  const db = demoDatabase();
  const b = db.batch();
  data.gangs.forEach(g => b.set(db.collection("gangs").doc(g.id), { ...g, active: g.active !== false }));
  data.nicknames.forEach((nickname, index) => {
    const n = String(index + 1).padStart(3, "0");
    b.set(db.collection("characters").doc(`PERS_${n}`), {
      nickname, nicknameKey: normalizeNickname(nickname), qrToken: `QR_PERS_${n}`, active: true
    });
  });
  data.items.forEach(i => b.set(db.collection("items").doc(i.id), i));
  data.places.forEach(p => b.set(db.collection("places").doc(p.id), p));
  data.templates.forEach(t => b.set(db.collection("missionTemplates").doc(t.id), t));

  const sessionId = "SESSION_001";
  b.set(db.collection("sessions").doc(sessionId), {
    name: "Soirée Saloon — Test",
    status: "open",
    capacity: 100,
    hunterTarget: 20,
    activeGangIds: data.gangs.map(g => g.id),
    counters: { joined: 0, hunters: 0, gangs: { rattlesnakes:0, coyotes:0, scorpions:0, vultures:0 } },
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp()
  });

  b.set(db.collection("config").doc("activeSession"), {
    sessionId, build: "firebase-0.8.4", mostWantedCount: 15
  });

  b.set(db.collection("config").doc("gameplay"), {
    newPlayersAllowed: true,
    missionsEnabled: true,
    capturesEnabled: true,
    infiltrationEnabled: true,
    allowHuntersAsAccomplices: true,
    captureDuringMission: false,
    zeroBountyCapturable: false,
    tier2Threshold: 30,
    tier3Threshold: 70,
    tier4Threshold: 120,
    hunterStartScore: 1,
    hunterWinScore: 2,
    banditEscapeWinScore: 2,
    escapeBonus: 15,
    captureProtectionMinutes: 15,
    maxCaptureAttemptsPerTarget: 1,
    mostWantedCount: 15,
    sabotageCooldownMinutes: 15,
    sabotageCorrectRecoveryPct: 50,
    hunterSabotageRewardMultiplier: 1,
    banditDuelsEnabled: true,
    banditDuelStake: 10,
    banditDuelWinScore: 2,
    updatedAt: FieldValue.serverTimestamp()
  });

  b.set(db.collection("publicBoards").doc("mostWanted"), { sessionId, entries:[], updatedAt:FieldValue.serverTimestamp() });
  b.set(db.collection("publicBoards").doc("hunters"), { sessionId, entries:[], updatedAt:FieldValue.serverTimestamp() });
  b.set(db.collection("publicBoards").doc("gangs"), {
    sessionId,
    gangs: data.gangs.map(g => ({ id:g.id, name:g.name, color:g.color })),
    scores:{ rattlesnakes:0, coyotes:0, scorpions:0, vultures:0 },
    updatedAt:FieldValue.serverTimestamp()
  });
  b.set(db.collection("publicBoards").doc("announcement"), {
    sessionId, title:"", text:"", active:false, updatedAt:FieldValue.serverTimestamp()
  });
  b.set(db.collection("publicBoards").doc("journal"), {
    sessionId, entries:[], updatedAt:FieldValue.serverTimestamp()
  });
  await b.commit();
  console.log(`Seed terminé : ${data.nicknames.length} surnoms, ${data.items.length} objets, ${data.places.length} lieux, ${data.templates.length} modèles.`);
  console.log("Dashboard organisateur : /orga — connexion Google");
}

async function deleteCollection(name) {
  const db = demoDatabase();
  while (true) {
    const s = await db.collection(name).limit(300).get();
    if (s.empty) break;
    const b = db.batch(); s.docs.forEach(d => b.delete(d.ref)); await b.commit();
  }
}
module.exports = { seedAll, deleteCollection };
