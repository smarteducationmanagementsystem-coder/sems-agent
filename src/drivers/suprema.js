// Suprema machines (BioStation, BioLite, BioEntry) are managed by a BioStar 2 server. This reads the events from that
// server's REST API. Beta: written to Suprema's published BioStar 2 API, not yet confirmed on every version.
const { send } = require("../http");
const { localIso } = require("../time");

function baseUrl(cfg) {
  const port = cfg.port || 443;
  const scheme = cfg.scheme || (port === 80 ? "http" : "https");
  return `${scheme}://${cfg.host}:${port}`;
}

async function login(cfg) {
  const response = await send({
    url: `${baseUrl(cfg)}/api/login`,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: { User: { login_id: cfg.username || "admin", password: cfg.secret || "" } },
    insecure: true,
  });
  if (response.status === 401 || response.status === 400) throw new Error("BioStar 2 refused the username or password.");
  if (response.status !== 200) throw new Error(`BioStar 2 answered with error ${response.status}.`);
  const session = response.headers["bs-session-id"];
  if (!session) throw new Error("BioStar 2 did not start a session.");
  return String(session);
}

async function test(cfg) {
  await login(cfg);
  return { serial: "", detail: "BioStar 2 server" };
}

// A person was recognised: identify (0x10xx) and verify (0x13xx) success events.
function isRecognition(code) {
  const number = Number(code);
  return (number >= 4096 && number <= 4127) || (number >= 4864 && number <= 4895);
}

async function fetchPunches(cfg, { since }) {
  const session = await login(cfg);
  const punches = [];
  const start = new Date(`${since}T00:00:00`).toISOString();
  const end = new Date(Date.now() + 86400000).toISOString();
  for (let offset = 0; offset < 20000; offset += 500) {
    const response = await send({
      url: `${baseUrl(cfg)}/api/events/search`,
      method: "POST",
      headers: { "Content-Type": "application/json", "bs-session-id": session },
      body: { Query: { limit: 500, offset, conditions: [{ column: "datetime", operator: 3, values: [start, end] }], orders: [{ column: "datetime", descending: false }] } },
      insecure: true,
      timeout: 20000,
    });
    if (response.status !== 200) throw new Error(`BioStar 2 answered with error ${response.status}.`);
    const rows = JSON.parse(response.text || "{}").EventCollection?.rows || [];
    for (const row of rows) {
      const pin = row.user_id?.user_id;
      if (pin && row.datetime && isRecognition(row.event_type_id?.code)) punches.push({ pin: String(pin), time: localIso(new Date(row.datetime)) });
    }
    if (rows.length < 500) break;
  }
  return { punches };
}

module.exports = { id: "suprema", test, fetchPunches };
