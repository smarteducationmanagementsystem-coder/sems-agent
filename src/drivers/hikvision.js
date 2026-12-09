// Hikvision access control terminals (DS-K1T and similar) through their ISAPI web interface. Beta: written to
// Hikvision's published ISAPI, not yet confirmed on every model.
const { sendWithDigest } = require("../http");
const { offsetLabel } = require("../time");

function baseUrl(cfg) {
  return `http://${cfg.host}:${cfg.port || 80}`;
}

function call(cfg, path, options = {}) {
  return sendWithDigest({ url: `${baseUrl(cfg)}${path}`, timeout: 15000, ...options }, cfg.username || "admin", cfg.secret || "");
}

function tag(xml, name) {
  const match = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return match ? match[1].trim() : "";
}

async function test(cfg) {
  const response = await call(cfg, "/ISAPI/System/deviceInfo");
  if (response.status === 401) throw new Error("The machine refused the username or password.");
  if (response.status !== 200) throw new Error(`The machine answered with error ${response.status}.`);
  return { serial: tag(response.text, "serialNumber"), detail: tag(response.text, "deviceName") || tag(response.text, "model") };
}

async function fetchPunches(cfg, { since }) {
  const offset = offsetLabel();
  const punches = [];
  let position = 0;
  for (let page = 0; page < 200; page += 1) {
    const response = await call(cfg, "/ISAPI/AccessControl/AcsEvent?format=json", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: {
        AcsEventCond: {
          searchID: "sems",
          searchResultPosition: position,
          maxResults: 100,
          major: 5,
          minor: 0,
          startTime: `${since}T00:00:00${offset}`,
          endTime: `${new Date(Date.now() + 86400000).toISOString().slice(0, 10)}T23:59:59${offset}`,
        },
      },
    });
    if (response.status === 401) throw new Error("The machine refused the username or password.");
    if (response.status !== 200) throw new Error(`The machine answered with error ${response.status}.`);
    const event = JSON.parse(response.text || "{}").AcsEvent || {};
    const list = Array.isArray(event.InfoList) ? event.InfoList : [];
    for (const item of list) {
      // Door and alarm events carry no employee number. Only a person who was recognised counts.
      if (item.employeeNoString && item.time) punches.push({ pin: String(item.employeeNoString), time: String(item.time).slice(0, 19) });
    }
    position += list.length;
    if (event.responseStatusStrg !== "MORE" || list.length === 0) break;
  }
  return { punches };
}

module.exports = { id: "hikvision", test, fetchPunches };
