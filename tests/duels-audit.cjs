const assert = require("node:assert/strict");
const { test, beforeEach, after } = require("node:test");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host || "") || process.env.GCLOUD_PROJECT !== "demo-wanted") {
  throw new Error("Cette simulation exige Firestore local et le projet demo-wanted.");
}
const load = createRequire(resolve(__dirname, "../functions/package.json"));
const { closeTestApps } = require("./support/cleanup.cjs");
const { getFirestore } = load("firebase-admin/firestore");
const game = load("./index.js");
const loadSeed = createRequire(resolve(__dirname, "../scripts/package.json"));
const { seedAll } = loadSeed("./seed-lib.js");
const db = getFirestore();
const orga = { uid: "orga-test", token: { email_verified: true, email: "gkerckhofs@gmail.com" } };
function call(name, who, data = {}) {
  const auth = typeof who === "string" ? { uid: who, token: {} } : who;
  return game[name].run({ auth, data });
}
const read = async path => (await db.doc(path).get()).data();
const setPlayer = (uid, patch) => call("orgaPatchPlayer", orga, { uid, patch });
const configure = patch => call("orgaUpdateGameplay", orga, { patch });
const prepare = (hunter, nickname) => call("prepareCapture", hunter, { nickname });
const capture = (hunter, nickname) => call("confirmCapture", hunter, { nickname, cardToken: "QR_PERS_002" });
const saloon = () => call("startBanditDuel", "bandit", { cardToken: "QR_PERS_001" });
const move = (duelId, who, move, round = 1) => call("chooseDuelMove", who, { duelId, move, round });
async function ready(id) {
  await call("readyDuel", "hunter", { duelId: id });
  await call("readyDuel", "bandit", { duelId: id });
}
let nickname;
beforeEach(async () => {
  const url = "http://" + host + "/emulator/v1/projects/demo-wanted/databases/(default)/documents";
  assert.ok((await fetch(url, { method: "DELETE" })).ok);
  await seedAll();
  await call("claimCharacter", "hunter", { token: "QR_PERS_001" });
  nickname = (await call("claimCharacter", "bandit", { token: "QR_PERS_002" })).player.nickname;
  await setPlayer("bandit", { bounty: 25 });
});
after(closeTestApps);

test("Capture ordinaire : deux chasseurs, une tentative, une prime créditée et protection de la cible", async () => {
  await call("claimCharacter", "hunter2", { token: "QR_PERS_003" });
  await setPlayer("hunter2", { role: "hunter" });
  const scans = await Promise.allSettled(["hunter", "hunter2"].map(uid => capture(uid, nickname)));
  assert.equal(scans.filter(x => x.status === "fulfilled").length, 1);
  const hunter = scans[0].status === "fulfilled" ? "hunter" : "hunter2";
  const other = hunter === "hunter" ? "hunter2" : "hunter";
  const duelId = scans.find(x => x.status === "fulfilled").value.duelId;
  assert.equal((await db.collection("captureAttempts").get()).size, 1);
  for (const uid of [hunter, "bandit"]) await call("readyDuel", uid, { duelId });
  await move(duelId, "bandit", "feint");
  await move(duelId, hunter, "shoot");
  assert.equal((await read("players/" + hunter)).hunterEarnings, 25);
  const bandit = await read("players/bandit");
  assert.equal(bandit.bounty, 0);
  assert.ok(bandit.protectionUntil.toMillis() > Date.now());
  assert.equal((await read("publicBoards/gangs")).scores[bandit.gangId], 0);
  await setPlayer("bandit", { bounty: 1 });
  await assert.rejects(capture(other, nickname), /protection/);
  assert.equal((await db.collection("captureAttempts").get()).size, 1);
});

test("Évasion : bonus de 15, deux tentatives autorisées puis troisième refusée", async t => {
  await configure({ maxCaptureAttemptsPerTarget: 2 });

  for (let attempt = 1; attempt <= 2; attempt++) {
    const { duelId } = await capture("hunter", nickname);
    await ready(duelId);
    for (let round = 1; round <= 2; round++) {
      await move(duelId, "hunter", "shoot", round);
      await move(duelId, "bandit", "dodge", round);
    }
    const p = await read("players/bandit");
    assert.equal(p.bounty, 25 + attempt * 15);
    assert.equal((await read("publicBoards/gangs")).scores[p.gangId], p.bounty);
  }
  await assert.rejects(capture("hunter", nickname), { code: "already-exists" });
});

test("Une mise de saloon de zéro ne transfère aucun argent", async t => {
  await configure({ banditDuelStake: 0, banditDuelWinScore: 1 });
  await setPlayer("hunter", { hunterEarnings: 20 });
  const { duelId } = await saloon();
  await ready(duelId);
  await move(duelId, "bandit", "shoot");
  await move(duelId, "hunter", "feint");
  const duel = await read("duels/" + duelId);
  t.diagnostic("Mise du duel : " + duel.stake + " ; transfert : " + duel.result.stolenAmount);
  assert.equal(duel.result.stolenAmount, 0);
});

test("Une avance chasseur réglée à zéro autorise deux manches avant capture", async t => {
  await configure({ hunterStartScore: 0, hunterWinScore: 2 });
  const { duelId } = await capture("hunter", nickname);
  await ready(duelId);
  const start = (await read("duels/" + duelId)).hunterScore;
  await move(duelId, "bandit", "feint");
  await move(duelId, "hunter", "shoot");
  const status = (await read("duels/" + duelId)).status;
  t.diagnostic("Score initial : " + start + " ; après une victoire : " + status);
  assert.equal(status, "active");
});

test("Terminer une partie entre le choix de la cible et son scan fige les gains", async t => {
  await prepare("hunter", nickname);
  await call("orgaUpdateSession", orga, { patch: { status: "ended" } });
  let blocked = false;
  try { await capture("hunter", nickname); } catch (e) {
    if (e.code !== "failed-precondition") throw e;
    blocked = true;
  }
  if (!blocked) {
    const id = (await read("players/hunter")).activeDuelId;
    await ready(id);
    await move(id, "hunter", "shoot");
    await move(id, "bandit", "feint");
  }
  const earnings = (await read("players/hunter")).hunterEarnings;
  t.diagnostic("Après clôture : tentative bloquée = " + blocked + " ; gains chasseur = " + earnings);
  assert.ok(blocked);
  assert.equal(earnings, 0);
});

test("Réinitialiser un joueur en duel de saloon libère son adversaire", async t => {
  const { duelId } = await saloon();
  const result = await Promise.allSettled([call("orgaResetPlayer", orga, { uid: "bandit" })]);
  const duel = await read("duels/" + duelId);
  const other = await read("players/hunter");
  t.diagnostic("État du duel : " + duel.status + " ; adversaire toujours associé = " + (other.activeDuelId === duelId));
  assert.equal(result[0].status, "fulfilled", result[0].reason?.message);
  assert.equal(duel.status, "cancelled_by_orga");
  assert.equal(other.activeDuelId, null);
});

test("Un choix de la première manche renvoyé en retard ne joue pas la seconde", async t => {
  const { duelId } = await saloon();
  await ready(duelId);
  await move(duelId, "hunter", "shoot");
  await move(duelId, "bandit", "shoot");
  assert.equal((await read("duels/" + duelId)).round, 2);
  await move(duelId, "hunter", "shoot");
  const next = await read("duels/" + duelId);
  t.diagnostic("Choix déjà enregistré en manche 2 : " + next.submittedCount);
  assert.equal(next.submittedCount, 0);
  await assert.rejects(call("chooseDuelMove", "hunter", { duelId, move: "shoot" }), /Actualisez la page/);
  await assert.rejects(move(duelId, "hunter", "shoot", 3), /pas encore commencé/);
  await move(duelId, "hunter", "dodge", 2);
  assert.equal((await read("duels/" + duelId)).submittedCount, 1);
  assert.equal((await read("duelChoices/" + duelId + "__hunter")).sessionId, "SESSION_001");
});

test("Pause et désactivation des duels gèlent une manche engagée jusqu’à la reprise", async () => {
  const { duelId } = await saloon();
  const status = value => call("orgaUpdateSession", orga, { patch: { status: value } });
  await status("pause");
  await assert.rejects(call("readyDuel", "hunter", { duelId }), { code: "failed-precondition" });
  assert.equal((await read("duels/" + duelId)).readyCount, 0);
  await status("open");
  await ready(duelId);
  await move(duelId, "hunter", "shoot");
  await configure({ banditDuelsEnabled: false });
  await assert.rejects(move(duelId, "bandit", "feint"), { code: "failed-precondition" });
  assert.equal((await read("duels/" + duelId)).round, 1);
  await configure({ banditDuelsEnabled: true });
  await move(duelId, "bandit", "feint");
  assert.equal((await read("duels/" + duelId)).round, 2);
  await status("ended");
  await assert.rejects(move(duelId, "bandit", "feint", 2), { code: "failed-precondition" });
  assert.equal((await read("duels/" + duelId)).submittedCount, 0);
  await assert.rejects(status("open"), { code: "failed-precondition" });
});

test("Les cartes d’une autre session ne détournent pas les duels et le saloon garde les bandes secrètes", async () => {
  for (const [prefix, uid] of [["a1", "bandit"], ["a2", "hunter"]]) {
    const p = await read("players/" + uid);
    await db.doc("players/" + prefix).set({ ...p, sessionId: "archive" });
  }
  const { duelId } = await saloon();
  const duel = await read("duels/" + duelId);
  assert.equal(duel.player2Uid, "hunter");
  assert.ok(Object.keys(duel).every(key => !/gang|role/i.test(key)));
  await call("orgaResetPlayer", orga, { uid: "hunter" });
  await call("claimCharacter", "hunter-new", { token: "QR_PERS_001" });
  await setPlayer("hunter-new", { role:"hunter" });
  const result = await capture("hunter-new", nickname);
  assert.equal((await read("duels/" + result.duelId)).banditUid, "bandit");
});
