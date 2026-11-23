const { seedAll, deleteCollection } = require("./seed-lib");

const collections = [
  "duelChoices",
  "captureAttempts",
  "characterClaims",
  "duels",
  "missions",
  "players",
  "logs",
  "publicBoards",
  "sessions",
  "config",
  "characters",
  "items",
  "places",
  "missionTemplates",
  "gangs"
];

(async () => {
  console.log("Réinitialisation des données de développement...");
  for (const name of collections) {
    await deleteCollection(name);
    console.log(" -", name);
  }
  await seedAll();
  console.log("Reset + seed terminé.");
})().catch(err => {
  console.error(err);
  process.exit(1);
});
