import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import seed from "../scripts/seed-lib.js";
import cleanup from "./support/cleanup.cjs";

const project = process.env.GCLOUD_PROJECT;
const hub = process.env.FIREBASE_EMULATOR_HUB;
assert.equal(project, "demo-wanted");
assert.match(hub || "", /^127\.0\.0\.1:\d+$/);
const services = await (await fetch("http://" + hub + "/emulators")).json();
function address(name) {
  const { host, port } = services[name];
  assert.ok(["127.0.0.1", "localhost"].includes(host));
  assert.ok(Number.isInteger(port));
  return "http://" + host + ":" + port;
}
const post = (url, body, headers = {}) => fetch(url, {
  method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body)
});
const data = async res => { assert.equal(res.status, 200); return res.json(); };
const load = createRequire(new URL("../functions/package.json", import.meta.url));
const express = load("express");
const handlers = load("./index.js");
const app = express();
app.use(express.json());
for (const name of ["claimCharacter", "refreshPublicBoards", "orgaPrintQr"]) {
  app.post("/" + name, handlers[name]);
}
const server = app.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  assert.ok((await fetch(address("firestore") + "/emulator/v1/projects/demo-wanted/databases/(default)/documents", { method:"DELETE" })).ok);
  await seed.seedAll();
  const home = await (await fetch(address("hosting") + "/")).text();
  assert.match(home, /WANTED!/);
  assert.match(await (await fetch(address("hosting") + "/orga")).text(), /Organisateur/);
  const oldQR = await fetch(address("hosting") + "/qr-print.html");
  assert.doesNotMatch(await oldQR.text(), /data:image\/png;base64,/);
  const vendor = await fetch(address("hosting") + "/vendor/html5-qrcode.min.js");
  assert.equal(await vendor.text(), await readFile(new URL("../public/vendor/html5-qrcode.min.js", import.meta.url), "utf8"));

  const user = await data(await post(address("auth") + "/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key", { returnSecureToken:true }));
  assert.ok(user.idToken);
  const base = "http://127.0.0.1:" + server.address().port + "/";
  const invoke = (name, payload) => post(base + name, { data:payload }, { Authorization:"Bearer " + user.idToken });
  const result = await data(await invoke("claimCharacter", { token:"QR_PERS_001" }));
  assert.equal(result.result.player.role, "hunter");
  const board = await data(await invoke("refreshPublicBoards", {}));
  assert.deepEqual(board.result.hunters, []);
  assert.equal((await invoke("orgaPrintQr", {})).status, 403);
  console.log("Transport HTTP validé : accueil, organisateur, QR privé, lecteur embarqué, connexion anonyme et attribution d’une carte.");
} finally {
  await new Promise(resolve => server.close(resolve));
  await cleanup.closeTestApps();
}
