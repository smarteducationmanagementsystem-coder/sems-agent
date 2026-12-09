const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { tempHome } = require("./helpers");
const home = tempHome();
const { createOutbox } = require("../src/outbox");
const { createSyncer } = require("../src/sync");
const { createLocalServer } = require("../src/local-server");
const { loadConfig } = require("../src/config");

const KEY = `sems_${"a".repeat(48)}`;

function fakeBackend() {
  const calls = { punches: [], status: [] };
  return {
    calls,
    devices: async () => [
      { id: "d-zk", name: "MB360", driver: "zk", host: "10.0.0.5", port: 4370 },
      { id: "d-adms", name: "Cloud box", driver: "adms", serial: "" },
    ],
    status: async (items) => calls.status.push(...items),
    punches: async (deviceId, punches) => {
      calls.punches.push({ deviceId, punches });
    },
  };
}

test("the outbox keeps punches across restarts when the server is unreachable", async () => {
  fs.rmSync(path.join(home, "outbox.json"), { force: true });
  const outbox = createOutbox();
  outbox.add("d1", [{ pin: "1", time: "2026-12-05T08:00:00" }]);
  const down = { punches: async () => Promise.reject(Object.assign(new Error("offline"), { status: 0 })) };
  await assert.rejects(() => outbox.flush(down), /offline/);
  assert.equal(outbox.size(), 1);
  const revived = createOutbox();
  assert.equal(revived.size(), 1);
  const sent = [];
  await revived.flush({ punches: async (id, punches) => sent.push({ id, punches }) });
  assert.equal(sent.length, 1);
  assert.equal(revived.size(), 0);
});

test("the outbox splits big queues and drops batches the server will never accept", async () => {
  fs.rmSync(path.join(home, "outbox.json"), { force: true });
  const outbox = createOutbox();
  outbox.add("d1", Array.from({ length: 1200 }, (_, i) => ({ pin: String(i), time: "2026-12-05T08:00:00" })));
  const sizes = [];
  await outbox.flush({ punches: async (id, punches) => sizes.push(punches.length) });
  assert.deepEqual(sizes, [500, 500, 200]);
  outbox.add("gone", [{ pin: "1", time: "2026-12-05T08:00:00" }]);
  await outbox.flush({ punches: async () => Promise.reject(Object.assign(new Error("not found"), { status: 404 })) });
  assert.equal(outbox.size(), 0);
});

test("Connect tests the machine, pulls its punches, and sends them to SEMS", async () => {
  fs.rmSync(path.join(home, "outbox.json"), { force: true });
  const backend = fakeBackend();
  const driver = {
    test: async () => ({ serial: "SN1", detail: "ok" }),
    fetchPunches: async () => ({ punches: [{ pin: "5", time: "2026-12-05T08:00:00" }], serial: "SN1" }),
  };
  const syncer = createSyncer({ backend, outbox: createOutbox(), drivers: { zk: driver } });
  const result = await syncer.connect("d-zk");
  assert.equal(result.ok, true);
  assert.equal(result.punches, 1);
  assert.equal(backend.calls.punches[0].deviceId, "d-zk");
  assert.ok(backend.calls.status.some((item) => item.id === "d-zk" && item.status === "online"));
});

test("Connect reports a machine that cannot be reached, without throwing", async () => {
  const backend = fakeBackend();
  const driver = { test: async () => Promise.reject(new Error("connect ETIMEDOUT")), fetchPunches: async () => ({ punches: [] }) };
  const syncer = createSyncer({ backend, outbox: createOutbox(), drivers: { zk: driver } });
  const result = await syncer.connect("d-zk");
  assert.equal(result.ok, false);
  assert.match(result.error, /ETIMEDOUT/);
  assert.ok(backend.calls.status.some((item) => item.status === "offline"));
  assert.equal((await syncer.connect("missing")).ok, false);
});

test("a machine in push mode is matched by serial number or claimed by the first unclaimed entry", async () => {
  fs.rmSync(path.join(home, "outbox.json"), { force: true });
  const backend = fakeBackend();
  const syncer = createSyncer({ backend, outbox: createOutbox(), drivers: {} });
  assert.equal(await syncer.acceptPush("SER-9", [{ pin: "3", time: "2026-12-05T08:00:00" }]), true);
  assert.equal(backend.calls.punches[0].deviceId, "d-adms");
  assert.ok(backend.calls.status.some((item) => item.serial === "SER-9"));
});

test("the local server only answers allowed pages and local host names", async () => {
  const syncer = { snapshot: () => ({ devices: [], pending: 0, backendError: "" }), refreshDevices: async () => [], connect: async () => ({ ok: true }) };
  const server = createLocalServer({ getConfig: () => loadConfig(), syncer, enrollments: {}, scan: async () => [], getPushPort: () => 8099 });
  const port = await server.start(0);
  const base = `http://127.0.0.1:${port}`;
  try {
    const ok = await fetch(`${base}/status`, { headers: { Origin: "http://localhost:3000" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("access-control-allow-origin"), "http://localhost:3000");
    assert.equal(ok.headers.get("access-control-allow-private-network"), "true");
    assert.equal((await ok.json()).data.agent, "sems-device-agent");
    const evil = await fetch(`${base}/status`, { headers: { Origin: "https://evil.example" } });
    assert.equal(evil.status, 403);
    const preflight = await fetch(`${base}/connect`, { method: "OPTIONS", headers: { Origin: "http://localhost:3000", "Access-Control-Request-Method": "POST" } });
    assert.equal(preflight.status, 204);
    const rebinding = await new Promise((resolve) => {
      require("http").get({ host: "127.0.0.1", port, path: "/status", headers: { Host: "attacker.example" } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      });
    });
    assert.equal(rebinding, 403);
    const bad = await fetch(`${base}/pair`, { method: "POST", body: JSON.stringify({ apiUrl: "nonsense", key: KEY }) });
    assert.equal(bad.status, 400);
    const badKey = await fetch(`${base}/pair`, { method: "POST", body: JSON.stringify({ apiUrl: "https://api.example.com", key: "nope" }) });
    assert.equal(badKey.status, 400);
    const paired = await fetch(`${base}/pair`, { method: "POST", body: JSON.stringify({ apiUrl: "https://api.example.com/", key: KEY }) });
    assert.equal(paired.status, 200);
    assert.equal((await paired.json()).data.linked, true);
    const saved = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
    assert.equal(saved.apiUrl, "https://api.example.com");
    assert.equal(saved.agentKey, KEY);
    assert.equal((await fetch(`${base}/nothing`)).status, 404);
  } finally {
    await server.stop();
  }
});
