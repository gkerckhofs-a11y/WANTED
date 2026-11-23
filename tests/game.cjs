const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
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

before(async () => {
  const url = 'http://' + host + '/emulator/v1/projects/demo-wanted/databases/(default)/documents';
  assert.equal((await fetch(url, { method: "DELETE" })).ok, true);
  await seedAll();
});
after(closeTestApps);

test("Inscription, reconnexion, carte déjà prise et répartition des rôles", async () => {
  assert.equal((await join("hunter", 1)).player.role, "hunter");
  assert.equal((await join("bandit", 2)).player.role, "bandit");
  assert.equal((await join("bandit", 2)).alreadyClaimed, true);
  await assert.rejects(join("third", 2), { code: "already-exists" });
  assert.equal((await doc("sessions/SESSION_001")).counters.joined, 2);
});

test("Mission de bandit, reprise de la mission et abandon", async () => {
  const mission = await call("requestMission", "bandit");
  assert.equal((await call("requestMission", "bandit")).missionId, mission.missionId);
  assert.equal((await doc("missions/" + mission.missionId)).ownerUid, "bandit");
  await call("abandonMission", "bandit", { missionId: mission.missionId });
  assert.equal((await doc("players/bandit")).activeMissionId, null);
});

test("Duel de saloon, double clic, égalité, victoire, transfert et classement", async () => {
  await db.doc("players/hunter").update({ hunterEarnings: 7 });
  const { duelId } = await call("startBanditDuel", "bandit", { cardToken: "QR_PERS_001" });
  const ready = uid => call("readyDuel", uid, { duelId });
  const play = (uid, move, round = 1) => call("chooseDuelMove", uid, { duelId, move, round });
  assert.equal((await ready("bandit")).active, false);
  assert.equal((await ready("bandit")).readyCount, 1);
  assert.equal((await ready("hunter")).active, true);
  await play("bandit", "shoot");
  await play("bandit", "dodge");
  await play("hunter", "shoot");
  assert.equal((await doc("duels/" + duelId)).lastRound.winner, "tie");
  for (let round = 0; round < 2; round++) {
    await Promise.all([play("bandit", "shoot", round + 2), play("hunter", "feint", round + 2)]);
  }
  const duel = await doc("duels/" + duelId);
  assert.equal(duel.status, "resolved");
  assert.equal(duel.result.stolenAmount, 7);
  assert.equal((await doc("players/bandit")).bounty, 7);
  assert.equal((await doc("players/hunter")).hunterEarnings, 0);
  assert.equal((await doc("players/bandit")).activeDuelId, null);
  assert.equal((await doc("publicBoards/mostWanted")).entries[0].bounty, 7);
});

test("Nouvelle partie en préparation, cartes conservées et réouverture", async () => {
  await assert.rejects(call("orgaResetSession", "bandit", { confirm: "RESET" }), { code: "permission-denied" });
  const result = await call("orgaResetSession", organizer, { confirm: "RESET" });
  assert.equal(result.resetVersion, 1);
  assert.equal((await db.collection("players").get()).size, 0);
  assert.equal((await db.collection("duels").get()).size, 0);
  assert.ok(await doc("characters/PERS_001"));
  await assert.rejects(join("a", 1), { code: "failed-precondition" });
  await call("orgaUpdateSession", organizer, { patch: { status: "open", capacity: 2, hunterTarget: 0 } });
});

test("Une partie configurée avec zéro chasseur ne distribue que des bandits", async () => {
  assert.equal((await join("a", 1)).player.role, "bandit");
});

test("La dernière place ne peut être attribuée qu’une fois", async () => {
  const results = await Promise.allSettled([join("b", 2), join("c", 3)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(results.find(r => r.status === "rejected")?.reason.code, "resource-exhausted");
  assert.equal((await doc("sessions/SESSION_001")).counters.joined, 2);
});
