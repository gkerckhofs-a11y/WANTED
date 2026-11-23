const { createRequire } = require("node:module");
const { resolve } = require("node:path");

// Functions and seed tools have independent npm installations.
async function closeTestApps() {
  for (const dir of ["functions", "scripts"]) {
    const load = createRequire(resolve(__dirname, "../../", dir, "package.json"));
    const { getApps, deleteApp } = load("firebase-admin/app");
    await Promise.all(getApps().map(app => deleteApp(app)));
  }
}

module.exports = { closeTestApps };
