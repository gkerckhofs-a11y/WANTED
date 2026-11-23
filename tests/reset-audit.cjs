const assert = require("node:assert/strict");
const { test, beforeEach, after } = require("node:test");
const { resolve } = require("node:path");
const { createRequire } = require("node:module");
const { spawnSync } = require("node:child_process");
const host = process.env.FIRESTORE_EMULATOR_HOST;
if (!/^127\.0\.0\.1:\d+$/.test(host || "") || process.env.GCLOUD_PROJECT !== "demo-wanted") {
  throw Error("Émulateur local de demo-wanted requis.");
}
const load = createRequire(resolve(__dirname, "../functions/package.json"));
const { closeTestApps } = require("./support/cleanup.cjs");
const { getFirestore } = load("firebase-admin/firestore");
const game = load("./index.js");
const db = getFirestore();
const sessionId = "SESSION_001";
const request = { sessionId, operationId: "reset-test-1", expectedResetVersion: 0, confirm: "RESET" };
const auth = { uid: "orga-test", token: { email_verified: true, email: "gkerckhofs@gmail.com" } };
const reset = data => game.orgaResetSession.run({ auth, data });
const session = db.doc("sessions/" + sessionId);
beforeEach(async () => {
  const r = await fetch("http://" + host + "/emulator/v1/projects/demo-wanted/databases/(default)/documents", { method: "DELETE" });
  assert.ok(r.ok);
  await db.doc("config/activeSession").set({ sessionId });
  await session.set({ status: "open", resetVersion: 0, activeGangIds: ["coyotes"] });
  await db.doc("gangs/coyotes").set({ name: "Coyotes", color: "red", active: true });
});
after(closeTestApps);

test("Reprise d’une remise à zéro interrompue, autres parties préservées", async () => {
  await session.update({ status: "resetting", resetOperationId: request.operationId });
  const fixtures = {
    "players/one": { sessionId }, "players/foreign": { sessionId: "autre" },
    "duels/local": { sessionId }, "missions/coup": { sessionId }, "missions/autre": { sessionId: "autre" },
    "logs/ancien": { missionId: "coup" }, "logs/orphelin": { type: "HISTORIQUE" },
    "logs/foreign": { missionId: "autre" }, "duelChoices/local": { duelId: "local" },
    "duelChoices/foreign": { duelId: "local", sessionId: "autre" },
    "publicBoards/announcement": { sessionId: "autre", text: "historique" }
  };
  await Promise.all(Object.entries(fixtures).map(([path, value]) => db.doc(path).set(value)));
  await assert.rejects(reset({ ...request, operationId: "conflit" }), { code: "failed-precondition" });
  assert.deepEqual(await reset(request), { ok: true, resetVersion: 1 });
  for (const path of ["players/one", "duels/local", "missions/coup", "logs/ancien", "duelChoices/local"]) {
    assert.equal((await db.doc(path).get()).exists, false, path);
  }
  for (const path of ["players/foreign", "missions/autre", "logs/orphelin", "logs/foreign", "duelChoices/foreign"]) {
    assert.equal((await db.doc(path).get()).exists, true, path);
  }
  assert.equal((await db.doc("publicBoards/announcement").get()).get("text"), "historique");
  assert.equal((await db.doc("publicBoards/gangs").get()).get("gangs")[0].name, "Coyotes");
  assert.equal((await session.get()).get("status"), "preparation");
  await db.doc("players/suivant").set({ sessionId });
  assert.deepEqual(await reset(request), { ok: true, resetVersion: 1 });
  assert.equal((await db.doc("players/suivant").get()).exists, true);
  await assert.rejects(reset({ ...request, operationId: "demande-perimee" }), { code: "failed-precondition" });
});

test("Deux invocations identiques comptent comme une seule remise à zéro", async () => {
  const results = await Promise.all([reset(request), reset(request)]);
  assert.deepEqual(results, Array(2).fill({ ok: true, resetVersion: 1 }));
  assert.equal((await session.get()).get("resetVersion"), 1);
});

test("Les scripts de développement refusent un contexte sans émulateur", () => {
  for (const name of ["reset-and-seed.js", "seed-full.js"]) {
    const attempt = spawnSync(process.execPath, [resolve(__dirname, "../scripts", name)], {
      env: { ...process.env, FIRESTORE_EMULATOR_HOST: "", GCLOUD_PROJECT: "demo-wanted" }, encoding: "utf8"
    });
    assert.equal(attempt.status, 1);
    assert.match(attempt.stderr, /réservés à l’émulateur/);
  }
});

test("Une interruption entre deux lots laisse un verrou récupérable", async () => {
  const { resetActiveSession } = load("./session-reset");
  await db.doc("duels/test").set({ sessionId });
  await db.doc("duelChoices/test").set({ duelId: "test" });
  await db.doc("players/test").set({ sessionId });
  const interruptedDb = {
    doc: path => db.doc(path),
    collection: path => db.collection(path),
    runTransaction: async callback => {
      // La suppression du choix a été validée, le parent existe encore.
      if (!(await db.doc("duelChoices/test").get()).exists && (await db.doc("duels/test").get()).exists) {
        throw new Error("Interruption simulée");
      }
      return db.runTransaction(callback);
    }
  };
  await assert.rejects(resetActiveSession(interruptedDb, request), /Interruption simulée/);
  assert.equal((await session.get()).get("status"), "resetting");
  assert.equal((await db.doc("duelChoices/test").get()).exists, false);
  assert.equal((await db.doc("players/test").get()).exists, true);
  assert.deepEqual(await reset(request), { ok: true, resetVersion: 1 });
  assert.equal((await session.get()).get("status"), "preparation");
  assert.equal((await db.doc("duels/test").get()).exists, false);
  assert.equal((await db.doc("players/test").get()).exists, false);
});

test("Configurer la suivante après clôture, valider avant effacement et conserver les options à la reprise", async () => {
  await session.update({status:"ended",capacity:80,counters:{joined:50},hunterTarget:16});
  await db.doc("players/ancien").set({sessionId});
  const settings = {name:"Convoi",capacity:20,hunterTarget:4,activeGangIds:["coyotes"]};
  await assert.rejects(reset({...request,sessionSettings:{...settings,hunterTarget:21}}),{code:"invalid-argument"});
  assert.ok((await db.doc("players/ancien").get()).exists);
  assert.equal((await session.get()).get("status"),"ended");
  const data = {...request,sessionSettings:settings,gameplaySettings:{escapeBonus:0}};
  await reset(data);
  await reset({...data,sessionSettings:{...settings,capacity:45}});
  const snap = await session.get();
  for (const [k,v] of Object.entries(settings)) assert.deepEqual(snap.get(k),v);
  assert.equal(snap.get("status"),"preparation");
  assert.equal((await db.doc("config/gameplay").get()).get("escapeBonus"),0);
});
