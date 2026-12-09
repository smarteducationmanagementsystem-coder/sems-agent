const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const http = require("http");
const { tempHome } = require("./helpers");
tempHome();
const hikvision = require("../src/drivers/hikvision");
const suprema = require("../src/drivers/suprema");

const md5 = (value) => crypto.createHash("md5").update(value).digest("hex");

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

function readBody(request) {
  return new Promise((resolve) => {
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

// A Hikvision-style terminal: digest sign-in, device info, and paged events.
function fakeHikvision({ username, password, events }) {
  const realm = "DS-K1T";
  const nonce = "abc123nonce";
  return listen(async (request, response) => {
    const header = String(request.headers.authorization || "");
    if (!header.startsWith("Digest ")) {
      response.writeHead(401, { "WWW-Authenticate": `Digest realm="${realm}", qop="auth", nonce="${nonce}", opaque="op"` });
      return response.end();
    }
    const fields = Object.fromEntries([...header.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)].map((m) => [m[1], m[2] ?? m[3]]));
    const expected = md5(`${md5(`${username}:${realm}:${password}`)}:${nonce}:${fields.nc}:${fields.cnonce}:auth:${md5(`${request.method}:${fields.uri}`)}`);
    if (fields.username !== username || fields.response !== expected) {
      response.writeHead(401, { "WWW-Authenticate": `Digest realm="${realm}", qop="auth", nonce="${nonce}"` });
      return response.end();
    }
    if (request.url.startsWith("/ISAPI/System/deviceInfo")) {
      response.writeHead(200);
      return response.end("<DeviceInfo><deviceName>Front Gate</deviceName><serialNumber>HK-001</serialNumber></DeviceInfo>");
    }
    if (request.url.startsWith("/ISAPI/AccessControl/AcsEvent")) {
      const body = JSON.parse(await readBody(request));
      const start = body.AcsEventCond.searchResultPosition;
      const page = events.slice(start, start + body.AcsEventCond.maxResults);
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ AcsEvent: { InfoList: page, responseStatusStrg: start + page.length < events.length ? "MORE" : "OK" } }));
    }
    response.writeHead(404);
    response.end();
  });
}

test("Hikvision: signs in with digest, reads info, pages through events and skips door events", async () => {
  const events = [];
  for (let i = 0; i < 230; i += 1) events.push({ employeeNoString: String(100 + (i % 5)), time: `2026-12-05T08:${String(i % 60).padStart(2, "0")}:00+05:00` });
  events.splice(3, 0, { time: "2026-12-05T07:00:00+05:00" }); // a door event with nobody recognised
  const { server, port } = await fakeHikvision({ username: "admin", password: "secret1", events });
  try {
    const cfg = { host: "127.0.0.1", port, username: "admin", secret: "secret1" };
    const info = await hikvision.test(cfg);
    assert.equal(info.serial, "HK-001");
    assert.equal(info.detail, "Front Gate");
    const { punches } = await hikvision.fetchPunches(cfg, { since: "2026-12-01" });
    assert.equal(punches.length, 230);
    assert.match(punches[0].time, /^2026-12-05T08:00:00$/);
    await assert.rejects(() => hikvision.test({ ...cfg, secret: "wrong" }), /username or password/);
  } finally {
    server.close();
  }
});

// A BioStar 2 style server.
function fakeBioStar(rows) {
  return listen(async (request, response) => {
    if (request.url === "/api/login") {
      const body = JSON.parse(await readBody(request));
      if (body.User.login_id !== "admin" || body.User.password !== "pw") {
        response.writeHead(401);
        return response.end();
      }
      response.writeHead(200, { "bs-session-id": "SESSION1" });
      return response.end("{}");
    }
    if (request.url === "/api/events/search") {
      if (request.headers["bs-session-id"] !== "SESSION1") {
        response.writeHead(401);
        return response.end();
      }
      const body = JSON.parse(await readBody(request));
      const { offset, limit } = body.Query;
      response.writeHead(200, { "Content-Type": "application/json" });
      return response.end(JSON.stringify({ EventCollection: { rows: rows.slice(offset, offset + limit) } }));
    }
    response.writeHead(404);
    response.end();
  });
}

test("Suprema: logs in to BioStar 2 and keeps only recognised-person events", async () => {
  const rows = [
    { user_id: { user_id: "21" }, datetime: "2026-12-05T03:01:02.00Z", event_type_id: { code: "4102" } },
    { user_id: { user_id: "22" }, datetime: "2026-12-05T03:02:02.00Z", event_type_id: { code: "5120" } }, // not a recognition
    { user_id: { user_id: "" }, datetime: "2026-12-05T03:03:02.00Z", event_type_id: { code: "4102" } },
    { user_id: { user_id: "23" }, datetime: "2026-12-05T03:04:02.00Z", event_type_id: { code: "4865" } },
  ];
  const { server, port } = await fakeBioStar(rows);
  try {
    const cfg = { host: "127.0.0.1", port, scheme: "http", username: "admin", secret: "pw" };
    await suprema.test(cfg);
    const { punches } = await suprema.fetchPunches(cfg, { since: "2026-12-01" });
    assert.deepEqual(punches.map((item) => item.pin), ["21", "23"]);
    assert.match(punches[0].time, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
    await assert.rejects(() => suprema.test({ ...cfg, secret: "bad" }), /username or password/);
  } finally {
    server.close();
  }
});
