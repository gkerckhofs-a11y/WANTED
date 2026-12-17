const assert = require("node:assert/strict");
const { beforeEach, after, test } = require("node:test");
const { createRequire } = require("node:module");
const { resolve } = require("node:path");

const host = process.env.FIRESTORE_EMULATOR_HOST;
const project = process.env.GCLOUD_PROJECT;
if (!/^127\.0\.0\.1:\d+$/.test(host || "") || project !== "demo-wanted") {
  throw Error("Utiliser un émulateur local dédié à demo-wanted.");
}
const load = createRequire(resolve(__dirname, "../functions/package.json"));
const { closeTestApps } = require("./support/cleanup.cjs");
const { getFirestore } = load("firebase-admin/firestore");
const game = load("./index.js");
const { seedAll } = require("../scripts/seed-lib.js");
const catalog = require("../scripts/data.json");
const db = getFirestore();
const organizer = { uid: "orga-test", token: { email_verified: true, email: "gkerckhofs@gmail.com" } };
function call(action, actor, data = {}) {
  const auth = typeof actor === "string" ? { uid: actor, token: {} } : actor;
  return game[action].run({ auth, data });
}
const read = async path => (await db.doc(path).get()).data();
const card = n => "QR_PERS_" + String(n).padStart(3, "0");
const nick = n => catalog.nicknames[n - 1];
// Les figurants trouvent ces QR sur le matériel imprimé, comme les joueurs sur le terrain.
const physicalTokens = new Map([...catalog.items, ...catalog.places].map(x => [x.id, x.qrToken]));

const close = status => call("orgaUpdateSession", organizer, { patch: { status } });

beforeEach(async () => {
  const root = 'http://' + host + '/emulator/v1/projects/' + project + '/databases/(default)/documents';
  assert.ok((await fetch(root, { method: "DELETE" })).ok);
  await seedAll();
  // One hunter, six bandits, all with genuine roster entries.
  await call("orgaUpdateSession", organizer, { patch: { capacity: 7, hunterTarget: 1 } });
  for (let n = 1; n <= 7; n++) {
    const { player } = await call("claimCharacter", "p" + n, { token: card(n) });
    assert.equal(player.role, n === 1 ? "hunter" : "bandit");
  }
});
after(closeTestApps);

async function start(id, overrides = {}) {
  const template = catalog.templates.find(t => t.id === id);
  const batch = db.batch();
  for (const t of catalog.templates) batch.update(db.doc("missionTemplates/" + t.id), { active: t.id === id });
  await batch.commit();
  if (Object.keys(overrides).length) {
    await call("orgaUpdateContent", organizer, { kind: "mission", id, patch: overrides });
  }
  await db.doc("players/p2").update({ bounty: [0, 0, 30, 70, 120][template.tier] });
  const result = await call("requestMission", "p2");
  return { id: result.missionId, ...await read("missions/" + result.missionId) };
}
async function recruit(m, n) {
  const input = { missionId: m.id, nickname: nick(n) };
  await call("prepareRecruitment", "p2", input);
  return call("confirmRecruitment", "p2", { ...input, cardToken: card(n) });
}
async function scan(m, n) {
  for (const x of [...m.items, ...m.places]) {
    const result = await call("scanGameToken", "p" + n, { token: physicalTokens.get(x.id) });
    assert.equal(result.alreadyValidated, false);
  }
}
async function infiltrate() {
  const m = await start("theft", { accomplicesMin: 2, accomplicesMax: 2 });
  await recruit(m, 1);
  await recruit(m, 3);
  await scan(m, 3);
  assert.equal((await call("resolveMission", "p2")).status, "sabotaged");
  for (const uid of ["p1", "p3"]) assert.equal((await read("players/" + uid)).waitingForAccusation, m.id);
  return m;
}

for (const template of catalog.templates) {
  test("Mission complète — " + template.id, async () => {
    const m = await start(template.id);
    assert.equal(m.templateId, template.id);
    await assert.rejects(call("resolveMission", "p2"), { code: "failed-precondition" });
    for (let i = 0; i < m.requiredAccomplices; i++) await recruit(m, i + 3);
    if (m.places.length > 1) {
      await assert.rejects(call("scanGameToken", "p3", { token: physicalTokens.get(m.places[1].id) }), { code: "failed-precondition" });
    }
    await scan(m, 3);
    assert.equal((await call("scanGameToken", "p2", { token: physicalTokens.get(m.items[0].id) })).alreadyValidated, true);
    const before = (await read("players/p2")).bounty;
    const results = await Promise.allSettled([call("resolveMission", "p2"), call("resolveMission", "p2")]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal((await read("missions/" + m.id)).status, "completed");
    assert.equal((await read("players/p2")).bounty, before + template.sharePerPerson);
    for (let i = 0; i < m.requiredAccomplices; i++) {
      const p = await read("players/p" + (i + 3));
      assert.equal(p.bounty, template.sharePerPerson);
      assert.equal(p.lastNotice.resultAmount, template.sharePerPerson);
      assert.equal(p.activeParticipationMissionId, null);
    }
  });
}
for (const correct of [true, false]) {
  test("Sabotage puis accusation " + (correct ? "juste" : "erronée"), async () => {
    const m = await infiltrate();
    const result = await call("accuseSaboteur", "p2", { missionId: m.id, nickname: nick(correct ? 1 : 3) });
    assert.equal(result.correct, correct);
    assert.equal((await read("players/p2")).bounty, correct ? 5 : 0);
    assert.equal((await read("players/p3")).bounty, correct ? 5 : 0);
    const hunter = await read("players/p1");
    assert.equal(hunter.hunterEarnings, correct ? 0 : 10);
    assert.equal(hunter.activeParticipationMissionId, null);
    assert.equal(hunter.waitingForAccusation, null);
    assert.equal(hunter.lastNotice.resultAmount, correct ? 0 : 10);
    for (const uid of ["p2","p3"]) {
      const bandit = await read("players/" + uid);
      assert.equal(bandit.waitingForAccusation, null);
      assert.equal(bandit.lastNotice.resultAmount, correct ? 5 : 0);
    }
    assert.ok(hunter.sabotageCooldownUntil.toMillis() > Date.now());
  });
}
test("Fin de partie entre l’ouverture du scanner et la lecture de la carte", async () => {
  const m = await start("fencing");
  const input = { missionId: m.id, nickname: nick(3) };
  await call("prepareRecruitment", "p2", input);
  await close("ended");
  const result = await call("confirmRecruitment", "p2", { ...input, cardToken: card(3) }).catch(e => e);
  assert.equal((await read("players/p3")).activeParticipationMissionId, null, "Recrutement confirmé après la fin");
  assert.equal(result.code, "failed-precondition");
});
test("Une accusation en attente ne doit pas modifier les gains après la fin", async () => {
  const m = await infiltrate();
  await close("ended");
  await assert.rejects(call("accuseSaboteur", "p2", { missionId: m.id, nickname: nick(3) }), { code: "failed-precondition" });
  assert.equal((await read("players/p1")).hunterEarnings, 0);
});
test("Quand les règles imposent une accusation, le porteur doit rendre un verdict", async () => {
  const m = await infiltrate();
  await assert.rejects(call("abandonMission", "p2"), { code: "failed-precondition" });
  assert.equal((await read("missions/" + m.id)).status, "sabotaged_pending_accusation");
});
test("Le modèle sauvegardé à zéro complice et zéro dollar respecte ces valeurs", async () => {
  const m = await start("fencing", { accomplicesMin: 0, accomplicesMax: 0, sharePerPerson: 0 });
  assert.deepEqual([m.requiredAccomplices, m.sharePerPerson], [0, 0]);
});
test("Le Hall d’un bandit préserve le surnom du chasseur infiltré pendant le jeu", async () => {
  const response = await call("refreshPublicBoards", "p2");
  const board = await read("publicBoards/hunters");
  assert.deepEqual({
    "réponse au bandit": response.hunters?.some(h => h.nickname === nick(1)) || false,
    "tableau du Hall": board?.entries?.some(h => h.nickname === nick(1)) || false
  }, { "réponse au bandit": false, "tableau du Hall": false });
});
test("Une pause ou une remise à zéro suspend aussi les actions sur une mission ouverte", async () => {
  const m = await start("fencing");
  await recruit(m, 3);
  const target = physicalTokens.get(m.items[0].id);
  for (const status of ["pause", "resetting"]) {
    await db.doc("sessions/SESSION_001").update({ status });
    await assert.rejects(call("scanGameToken", "p3", { token: target }), { code: "failed-precondition" });
    await assert.rejects(call("abandonMission", "p2"), { code: "failed-precondition" });
    await assert.rejects(call("claimCharacter", "nouveau", { token: card(8) }), { code: "failed-precondition" });
    assert.equal((await read("missions/" + m.id)).status, "active");
    assert.equal((await read("missions/" + m.id)).items[0].scanned, false);
  }
  await db.doc("sessions/SESSION_001").update({ status: "open" });
  assert.equal((await call("scanGameToken", "p3", { token: target })).alreadyValidated, false);
});
test("Deux demandes de mission simultanées reprennent le même coup", async () => {
  const both = await Promise.all([call("requestMission", "p2"), call("requestMission", "p2")]);
  assert.equal(both[0].missionId, both[1].missionId);
  assert.equal(both.filter(x => x.alreadyActive).length, 1);
  assert.equal((await db.collection("missions").get()).size, 1);
});
