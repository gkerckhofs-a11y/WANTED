const assert = require("node:assert/strict");
const { beforeEach, after, test } = require("node:test");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host || "") || process.env.GCLOUD_PROJECT !== "demo-wanted") {
  throw new Error("Cette simulation exige Firestore local et le projet demo-wanted.");
}

const loadFunction = createRequire(resolve(__dirname, "../functions/package.json"));
const { closeTestApps } = require("./support/cleanup.cjs");
const { getFirestore } = loadFunction("firebase-admin/firestore");
const game = loadFunction("./index.js");
const { seedAll } = require("../scripts/seed-lib.js");
const db = getFirestore();
const organizer = { uid: "orga-test", token: { email_verified: true, email: "gkerckhofs@gmail.com" } };
function call(name, uid, data = {}) {
  const auth = typeof uid === "string" ? { uid, token: {} } : uid;
  return game[name].run({ auth, data });
}
const join = (uid, n) => call("claimCharacter", uid, { token: "QR_PERS_" + String(n).padStart(3, "0") });
const doc = async path => (await db.doc(path).get()).data();

beforeEach(async () => {
  const url = 'http://' + host + '/emulator/v1/projects/demo-wanted/databases/(default)/documents';
  assert.equal((await fetch(url, { method: "DELETE" })).ok, true);
  await seedAll();
});
after(closeTestApps);

const org = (action, data) => call(action, organizer, data);
const patch = (uid, values) => org("orgaPatchPlayer", {uid, patch: values});
const token = n => "QR_PERS_" + String(n).padStart(3, "0");
const reset = uid => org("orgaResetPlayer", {uid});
const catalog = require("../scripts/data.json");
const findToken = id => [...catalog.items,...catalog.places].find(x=>x.id === id).qrToken;
async function startMission() {
  const { missionId } = await call("requestMission", "bandit");
  const m = await doc("missions/" + missionId);
  for (let n = 0; n < m.requiredAccomplices; n++) {
    const index = n + 3;
    const uid = "accomplice-" + index;
    const { player } = await join(uid, index);
    await patch(uid, {role: "bandit"});
    await call("confirmRecruitment", "bandit", {missionId, nickname: player.nickname, cardToken: token(index)});
  }
  return {missionId, m};
}

test("Modifier un montant et le rôle actualise le classement individuel, la bande et les compteurs", async () => {
  await join("hunter", 1);
  const {player} = await join("bandit", 2);
  await patch("bandit", {bounty: 40});
  const hunterRanking = (await call("refreshPublicBoards", "bandit")).hunters;
  assert.equal((hunterRanking || []).length, 0);
  assert.equal((await doc("publicBoards/mostWanted")).entries[0].bounty, 40);
  assert.equal((await doc("publicBoards/gangs")).scores[player.gangId], 40);
  await patch("bandit", {role:"hunter", hunterEarnings:25});
  assert.equal((await doc("sessions/SESSION_001")).counters.hunters, 2);
  assert.equal((await doc("publicBoards/mostWanted")).entries.length, 0);
  assert.equal((await doc("players/bandit")).hunterEarnings, 25);
  assert.equal((await doc("publicBoards/hunters")).entries.length, 0);
  assert.equal((await doc("publicBoards/gangs")).scores[player.gangId], 0);
});

test("Annuler une mission libère le porteur et les complices", async () => {
  await join("hunter", 1);
  await join("bandit", 2);
  const {missionId} = await startMission();
  await org("orgaCancelMission", {missionId});
  assert.equal((await doc("missions/" + missionId)).status, "cancelled_by_orga");
  assert.equal((await doc("players/bandit")).activeMissionId, null);
  assert.equal((await doc("players/accomplice-3")).activeParticipationMissionId, null);
});

test("Réinitialiser le porteur d’une mission libère sa carte et ses complices", async () => {
  await join("hunter", 1);
  await join("bandit", 2);
  const {missionId} = await startMission();
  await reset("bandit");
  assert.equal((await doc("missions/" + missionId)).status, "cancelled_by_orga");
  assert.equal((await doc("players/accomplice-3")).activeParticipationMissionId, null);
  assert.equal((await join("replacement", 2)).alreadyClaimed, false);
});

test("Publier, retirer une annonce et démarrer une partie vierge", async () => {
  await org("orgaSendAnnouncement", {title:"Avis", text:"Tous au saloon."});
  assert.equal((await doc("publicBoards/announcement")).active, true);
  assert.equal((await doc("publicBoards/journal")).entries[0].text, "Tous au saloon.");
  await org("orgaSendAnnouncement", {active:false, text:""});
  assert.equal((await doc("publicBoards/announcement")).active, false);
  assert.equal((await doc("publicBoards/journal")).entries.length, 1);
  await org("orgaResetSession", {confirm:"RESET"});
  assert.equal((await doc("publicBoards/journal")).entries.length, 0);
  const session = await doc("sessions/SESSION_001");
  assert.equal(session.status, "preparation");
  assert.equal(session.counters.joined, 0);
  await org("orgaUpdateSession", {patch:{status:"open"}});
  assert.equal((await doc("publicBoards/gangs")).gangs.length, 4);
  assert.equal((await join("new-hunter", 1)).alreadyClaimed, false);
});

test("Réinitialiser un joueur engagé dans un duel de capture libère l’adversaire", async () => {
  await join("hunter", 1);
  const {player} = await join("bandit", 2);
  await patch("bandit", {bounty:20});
  const {duelId} = await call("confirmCapture", "hunter", {nickname:player.nickname, cardToken:token(2)});
  await reset("bandit");
  assert.equal((await doc("duels/"+duelId)).status, "cancelled_by_orga");
  assert.equal((await doc("players/hunter")).activeDuelId, null);
  assert.equal((await db.collection("captureAttempts").get()).size, 0);
});

test("Réinitialiser un joueur engagé dans un duel de saloon libère son adversaire et sa carte", async () => {
  await join("hunter", 1);
  await join("bandit", 2);
  const {duelId} = await call("startBanditDuel", "bandit", {cardToken:token(1)});
  await reset("bandit");
  assert.equal((await doc("players/hunter")).activeDuelId, null);
  assert.equal((await doc("duels/"+duelId)).status, "cancelled_by_orga");
  assert.equal((await join("replacement", 2)).alreadyClaimed, false);
});

test("Une annulation tardive préserve le statut d’un coup déjà payé", async () => {
  await join("hunter", 1);
  await join("bandit", 2);
  const {missionId, m} = await startMission();
  for (const target of [...m.items, ...m.places]) {
    await call("scanGameToken","bandit",{token:findToken(target.id)});
  }
  await call("resolveMission","bandit");
  assert.equal((await doc("missions/" + missionId)).status, "completed");
  await org("orgaCancelMission",{missionId}).catch(e => {
    if (e.code !== "failed-precondition") throw e;
  });
  assert.equal((await doc("players/bandit")).bounty, m.sharePerPerson);
  assert.equal((await doc("missions/" + missionId)).status, "completed");
});

test("Changer le rôle du porteur en cours de coup ne doit pas laisser une mission terminée attachée au joueur", async () => {
  await join("hunter", 1);
  const {player} = await join("bandit", 2);
  const {missionId, m} = await startMission();
  for (const target of [...m.items, ...m.places]) {
    await call("scanGameToken","bandit",{token:findToken(target.id)});
  }
  try {
    await patch("bandit", {role:"hunter"});
  } catch (e) {
    if (e.code === "failed-precondition") return; // Refuser le changement en mission est une solution valide.
    throw e;
  }
  if (!(await doc("players/bandit")).activeMissionId) return;
  const result = await call("resolveMission","bandit");
  if (result.status === "sabotaged") {
    const suspect = (await doc("players/accomplice-3")).nickname;
    await call("accuseSaboteur", "bandit", {missionId, nickname:suspect});
  }
  assert.equal((await doc("players/bandit")).activeMissionId, null, "Après le dénouement, le porteur doit être libéré.");
  assert.equal((await doc("players/bandit")).hunterEarnings, 0, player.nickname + " ne devrait pas être récompensé pour avoir saboté sa propre mission.");
});

test("Terminer publie le classement nominatif et fige les commandes de jeu de l’organisateur", async () => {
  const {player} = await join("hunter", 1);
  await patch("hunter",{hunterEarnings:17});
  await org("orgaUpdateSession",{patch:{status:"ended"}});
  assert.deepEqual((await doc("publicBoards/hunters")).entries,[{nickname:player.nickname,earnings:17}]);
  await assert.rejects(patch("hunter",{hunterEarnings:30}),{code:"failed-precondition"});
  await assert.rejects(org("orgaUpdateSession",{patch:{status:"open"}}),{code:"failed-precondition"});
  assert.equal((await doc("players/hunter")).hunterEarnings,17);
});

test("Le verrou d’une réinitialisation bloque aussi les commandes d’administration", async () => {
  await join("hunter", 1);
  await db.doc("sessions/SESSION_001").update({status:"resetting"});
  await assert.rejects(org("orgaUpdateSession",{patch:{status:"open"}}),{code:"failed-precondition"});
  await assert.rejects(reset("hunter"),{code:"failed-precondition"});
  await assert.rejects(org("orgaSendAnnouncement",{title:"Test",text:"X"}),{code:"failed-precondition"});
  assert.equal((await doc("sessions/SESSION_001")).status,"resetting");
  assert.ok(await doc("players/hunter"));
});

test("L’éditeur valide les effectifs et autorise un modèle zéro complice", async () => {
  const update = patch => org("orgaUpdateContent",{kind:"mission",id:"theft",patch});
  await assert.rejects(update({accomplicesMin:3,accomplicesMax:2}),{code:"invalid-argument"});
  await assert.rejects(update({objectCount:0.5}),{code:"invalid-argument"});
  await update({accomplicesMin:0,accomplicesMax:0});
  assert.equal((await doc("missionTemplates/theft")).accomplicesMax,0);
});
