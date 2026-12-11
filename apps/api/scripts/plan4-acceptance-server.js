// Isolated PGlite acceptance environment. Never connects to the application's database.
import { PGlite } from "@electric-sql/pglite";
import { readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import dotenv from "dotenv";
import { createApp } from "../src/app.js";
import { createStore } from "../src/store.js";
import { hashPassword } from "../src/auth.js";
import { attachCallSockets } from "../src/calls.socket.js";
import { startDiscoveryWorker } from "../src/discovery.worker.js";
dotenv.config({ path: new URL("../.env", import.meta.url), quiet: true });
const db = new PGlite(),
  root = new URL("../migrations/", import.meta.url);
for (const file of (await readdir(root))
  .filter((file) => file.endsWith(".sql"))
  .sort())
  await db.exec(await readFile(new URL(file, root), "utf8"));
const store = createStore(db),
  passwordHash = await hashPassword("acceptance test passphrase");
const owner = await store.createUser({
  name: "QA Teammate",
  email: "owner@plan4.example",
  passwordHash,
});
await store.createUser({
  name: "QA Prospect",
  email: "customer@plan4.example",
  passwordHash,
});
await store.createUser({
  name: "QA Outsider",
  email: "outsider@plan4.example",
  passwordHash,
});
await store.createUser({name:'QA Support',email:'support@plan4.example',passwordHash});
const org = await store.createOrganization(owner.id, "MetaMate QA"),
  knowledge = JSON.parse(
    await readFile(
      new URL("../../../.artifacts/discovery-smoke.json", import.meta.url),
      "utf8",
    ),
  ),
  productId = randomUUID();
await db.query(
  "INSERT INTO products(id,user_id,url,name,status,knowledge) VALUES($1,$2,$3,$4,'ready',$5::jsonb)",
  [
    productId,
    owner.id,
    knowledge.pages[0].url,
    knowledge.productName,
    JSON.stringify(knowledge),
  ],
);
await store.publishAgent(owner.id, org.id, {
  productId,
  name: "Books product specialist",
  description: "Explore the real Books to Scrape catalog.",
  published: true,
});
const app = createApp({
    store,
    webOrigin: "http://127.0.0.1:5175",
    agentUrl: "http://127.0.0.1:8012",
    secureCookies: false,
  }),
  server = createServer(app),
  io = attachCallSockets(server, {
    app,
    store,
    webOrigin: "http://127.0.0.1:5175",
  });
const stop = startDiscoveryWorker({
  store,
  agentUrl: "http://127.0.0.1:8012",
  token: process.env.AGENT_INTERNAL_TOKEN,
  onBrowserEvent: (...args) => app.locals.calls.emit(...args),
});
server.listen(5012, "127.0.0.1", () =>
  console.log("Isolated Plan 4 API ready at http://127.0.0.1:5012"),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.on(signal, () => {
    stop();
    io.close();
    server.close(async () => {
      await db.close();
      process.exit(0);
    });
  });
