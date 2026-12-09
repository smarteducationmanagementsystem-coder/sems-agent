const http = require("http");
const { saveConfig } = require("./config");
const { lanAddresses } = require("./scan");

const VERSION = require("../package.json").version;
const HOST_PATTERN = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i;

function readJson(request, limit = 100_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error("Request is too large."), { status: 413 }));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(Object.assign(new Error("Request is not valid."), { status: 400 }));
      }
    });
    request.on("error", reject);
  });
}

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

// The page in the browser talks to this server, on this PC only. Only SEMS pages on the allowed list may use it.
function samplesOf(body) {
  const list = Array.isArray(body.samples) ? body.samples : [];
  if (list.length === 0 || list.length > 5 || list.some((item) => typeof item !== "string")) throw fail(400, "Send the scans of the finger.");
  return list;
}

function createLocalServer({ getConfig, syncer, enrollments, scan, getPushPort, fingerprints }) {
  function cors(request, response) {
    const origin = request.headers.origin;
    if (!origin) return true;
    if (!getConfig().allowedOrigins.includes(origin)) return false;
    response.setHeader("Access-Control-Allow-Origin", origin);
    response.setHeader("Vary", "Origin");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Content-Type");
    // Chrome asks permission before a public site may call a program on this PC.
    response.setHeader("Access-Control-Allow-Private-Network", "true");
    response.setHeader("Access-Control-Max-Age", "600");
    return true;
  }

  function statusBody() {
    const config = getConfig();
    let apiHost = "";
    try {
      apiHost = config.apiUrl ? new URL(config.apiUrl).host : "";
    } catch {
      apiHost = "";
    }
    return { agent: "sems-device-agent", version: VERSION, linked: Boolean(config.apiUrl && config.agentKey), apiHost, pushPort: getPushPort(), addresses: lanAddresses(), ...syncer.snapshot() };
  }

  async function route(request, response, path, body) {
    if (request.method === "GET" && path === "/status") return statusBody();
    if (request.method === "POST" && path === "/pair") {
      const apiUrl = String(body.apiUrl || "").trim();
      const key = String(body.key || "").trim();
      if (!/^https?:\/\/[^\s]+$/i.test(apiUrl)) throw fail(400, "The server address is not valid.");
      if (!/^sems_[a-f0-9]{48}$/.test(key)) throw fail(400, "The agent key is not valid.");
      saveConfig({ apiUrl: apiUrl.replace(/\/+$/, ""), agentKey: key });
      await syncer.refreshDevices().catch(() => {});
      return statusBody();
    }
    if (request.method === "POST" && path === "/connect") return syncer.connect(String(body.deviceId || ""));
    if (request.method === "POST" && path === "/scan") return { found: await scan() };
    if (request.method === "POST" && path === "/enroll") {
      const pin = String(body.pin || "").trim();
      if (!/^\d{1,9}$/.test(pin)) throw fail(400, "The fingerprint ID is not valid.");
      return enrollments.start({ deviceId: String(body.deviceId || ""), pin, name: String(body.name || "").slice(0, 23) });
    }
    const job = /^\/enroll\/([\w-]+)(\/cancel)?$/.exec(path);
    if (job && request.method === "GET" && !job[2]) {
      const found = enrollments.get(job[1]);
      if (!found) throw fail(404, "That enrollment is no longer running.");
      return found;
    }
    if (job && request.method === "POST" && job[2]) {
      const found = enrollments.cancel(job[1]);
      if (!found) throw fail(404, "That enrollment is no longer running.");
      return found;
    }
    if (request.method === "POST" && path === "/unenroll") return enrollments.remove({ deviceId: String(body.deviceId || ""), pin: String(body.pin || "") });
    if (request.method === "GET" && path === "/fingerprint/status") return fingerprints.status();
    if (request.method === "POST" && path === "/fingerprint/refresh") {
      await fingerprints.refresh().catch(() => {});
      return fingerprints.status();
    }
    if (request.method === "POST" && path === "/fingerprint/enroll") {
      const pin = String(body.pin || "").trim();
      if (!/^\d{1,9}$/.test(pin)) throw fail(400, "The fingerprint ID is not valid.");
      return fingerprints.enroll({ pin, name: String(body.name || "").slice(0, 80), samples: samplesOf(body) });
    }
    if (request.method === "POST" && path === "/fingerprint/identify") {
      if (typeof body.sample !== "string" || !body.sample) throw fail(400, "Send the scan of the finger.");
      return fingerprints.identify({ sample: body.sample });
    }
    throw fail(404, "Not found.");
  }

  const server = http.createServer(async (request, response) => {
    const send = (status, payload) => {
      response.writeHead(status, { "Content-Type": "application/json" });
      response.end(JSON.stringify(payload));
    };
    try {
      // A page on the internet must not be able to reach this server by tricking the name lookup.
      if (!HOST_PATTERN.test(request.headers.host || "")) return send(403, { message: "Not allowed." });
      if (!cors(request, response)) return send(403, { message: "This page is not allowed to control the agent." });
      if (request.method === "OPTIONS") {
        response.writeHead(204);
        return response.end();
      }
      const path = new URL(request.url || "/", "http://agent").pathname;
      // Fingerprint images are larger than the other requests.
      const body = request.method === "POST" ? await readJson(request, path.startsWith("/fingerprint/") ? 4_000_000 : 100_000) : {};
      send(200, { data: await route(request, response, path, body) });
    } catch (error) {
      send(error.status || 500, { message: error.status ? error.message : "The agent could not do that." });
    }
  });

  return {
    start(port) {
      return new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, "127.0.0.1", () => resolve(server.address().port));
      });
    },
    stop: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

module.exports = { createLocalServer };
