const assert = require("node:assert/strict");
const { before, after, test } = require("node:test");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");

const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host || "") || process.env.GCLOUD_PROJECT !== "demo-wanted")
  throw new Error("Un émulateur Firestore local du projet demo-wanted est requis.");
const load = createRequire(resolve(__dirname, "../functions/package.json"));
const { closeTestApps } = require("./support/cleanup.cjs");
const { getFirestore } = load("firebase-admin/firestore");
const game = load("./index.js");
const { seedAll } = require("../scripts/seed-lib.js");
const db = getFirestore();
const catalog = require("../scripts/data.json");
const printed = new Map([...catalog.items, ...catalog.places].map(record => [record.id, record.qrToken]));
const organizer = { uid: "orga-test", token: { email_verified: true, email: "gkerckhofs@gmail.com" } };
function call(action, actor, data = {}) {
  const auth = typeof actor === "string" ? { uid: actor, token: {} } : actor;
  return game[action].run({ auth, data });
}
async function read(path) { return (await db.doc(path).get()).data(); }

before(async () => {
  assert.ok((await fetch('http://' + host + '/emulator/v1/projects/demo-wanted/databases/(default)/documents', { method: 'DELETE' })).ok);
  await seedAll();
});
after(closeTestApps);

for (const size of [20, 80]) {
  test("Partie de " + size + " joueurs : missions, captures, scores, clôture et remise à zéro", async () => {
    const target = size / 5;
    await call("orgaUpdateSession", organizer, { patch: { capacity: size, hunterTarget: target, status: "open" } });
    const hunters = [], bandits = [];
    for (let n = 1; n <= size; n++) {
      const token = "QR_PERS_" + String(n).padStart(3, "0");
      const uid = "joueur-" + n;
      const { player } = await call("claimCharacter", uid, { token });
      (player.role === "hunter" ? hunters : bandits).push({ uid, token, nickname: player.nickname });
    }
    assert.equal(hunters.length, target);
    const counters = (await read("sessions/SESSION_001")).counters;
    assert.equal(counters.joined, size);
    for (const count of Object.values(counters.gangs)) assert.equal(count, size / 5);
    let payout = 0, captured = 0, scans = 0;
    for (let group = 0; group < hunters.length; group++) {
      const owner = bandits[group * 4], hunter = hunters[group];
      const { missionId } = await call("requestMission", owner.uid);
      const mission = await read("missions/" + missionId);
      assert.ok(mission.requiredAccomplices <= 3);
      const partners = bandits.slice(group * 4 + 1, group * 4 + 1 + mission.requiredAccomplices);
      for (const partner of partners) {
        const details = { missionId, nickname: partner.nickname, cardToken: partner.token };
        await call("prepareRecruitment", owner.uid, details);
        await call("confirmRecruitment", owner.uid, details);
      }
      const scanners = [owner, ...partners];
      for (const [i, objective] of [...mission.items, ...mission.places].entries()) {
        await call("scanGameToken", scanners[i % scanners.length].uid, { token: printed.get(objective.id) });
        scans++;
      }
      const result = await call("resolveMission", owner.uid);
      assert.equal(result.status, "success");
      payout += result.shareEach * scanners.length;
      const identity = { nickname: owner.nickname, cardToken: owner.token };
      await call("prepareCapture", hunter.uid, identity);
      const { duelId } = await call("confirmCapture", hunter.uid, identity);
      await call("readyDuel", hunter.uid, { duelId });
      await call("readyDuel", owner.uid, { duelId });
      await call("chooseDuelMove", owner.uid, { duelId, round: 1, move: "feint" });
      await call("chooseDuelMove", hunter.uid, { duelId, round: 1, move: "shoot" });
      const duel = await read("duels/" + duelId);
      assert.equal(duel.status, "resolved");
      assert.equal(duel.result.capturedBounty, result.shareEach);
      captured += duel.result.capturedBounty;
    }
    const players = (await db.collection("players").get()).docs.map(s => s.data());
    assert.ok(players.every(p => !p.activeMissionId && !p.activeParticipationMissionId && !p.activeDuelId));
    const bounty = players.reduce((sum,p) => sum + p.bounty, 0);
    const earnings = players.reduce((sum,p) => sum + p.hunterEarnings, 0);
    assert.equal(earnings, captured);
    assert.equal(bounty + earnings, payout);
    const board = await read("publicBoards/gangs");
    for (const [id,score] of Object.entries(board.scores))
      assert.equal(score, players.filter(p => p.gangId === id).reduce((sum,p) => sum + p.bounty, 0));
    assert.deepEqual((await read("publicBoards/hunters")).entries, []);
    assert.deepEqual((await call("refreshPublicBoards", bandits[0].uid)).hunters, []);
    await call("orgaUpdateSession", organizer, { patch: { status: "ended" } });
    const final = await call("refreshPublicBoards", bandits[0].uid);
    const names = final.hunters.map(e => e.nickname);
    assert.equal(names.length, Math.min(target, 15));
    assert.deepEqual(final.hunters, (await read("publicBoards/hunters")).entries);
    assert.ok(names.every(name => hunters.some(h => h.nickname === name)));
    assert.equal((await read("sessions/SESSION_001")).status, "ended");
    await call("orgaResetSession", organizer, { confirm: "RESET" });
    assert.equal((await db.collection("players").get()).size, 0);
    assert.equal((await read("sessions/SESSION_001")).status, "preparation");
    console.log(JSON.stringify({size, hunters: hunters.length, bandits: bandits.length, missions: hunters.length, captures: hunters.length, scans, payout, captured, bounty, namedHunters: names.length}));
  });
}

test("Départ groupé : 20 cartes différentes présentées simultanément", async () => {
  await call("orgaUpdateSession", organizer, { patch: { capacity: 20, hunterTarget: 4, status: "open" } });
  const cards = Array.from({length: 20}, (_, i) => ({
    uid: "groupe-" + i, token: "QR_PERS_" + String(i + 1).padStart(3, "0")
  }));
  const submit = card => call("claimCharacter", card.uid, { token: card.token });
  const burst = await Promise.allSettled(cards.map(submit));
  const pending = cards.filter((_, i) => burst[i].status === "rejected");
  const errors = burst.filter(r => r.status === "rejected").map(r => r.reason.code);
  for (const card of pending) await submit(card);
  const counters = (await read("sessions/SESSION_001")).counters;
  assert.equal(counters.joined, 20);
  assert.equal(counters.hunters, 4);
  assert.equal((await db.collection("characterClaims").get()).size, 20);
  console.log(JSON.stringify({burst: 20, firstAttempt: 20 - pending.length, sequentialRetries: pending.length, errors}));
});
