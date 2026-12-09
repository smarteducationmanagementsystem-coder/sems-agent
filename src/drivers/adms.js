// Push mode (ZKTeco "ADMS" / iClock). The machine is set to send its punches to this PC, so no cable address is needed
// on the SEMS side. This receiver answers the few requests such a machine makes.
const http = require("http");
const { readJson, writeJson } = require("../config");

function parseAttLog(body) {
  const punches = [];
  for (const line of String(body).split(/\r?\n/)) {
    const match = /^\s*(\S+)\s+(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/.exec(line);
    if (match) punches.push({ pin: match[1], time: `${match[2]}T${match[3]}` });
  }
  return punches;
}

function optionsText(serial, stamp) {
  return [
    `GET OPTION FROM: ${serial}`,
    `ATTLOGStamp=${stamp || "None"}`,
    "OPERLOGStamp=9999",
    "ATTPHOTOStamp=None",
    "ErrorDelay=30",
    "Delay=10",
    "TransTimes=00:00;14:05",
    "TransInterval=1",
    "TransFlag=TransData AttLog",
    "Realtime=1",
    "Encrypt=0",
    "",
  ].join("\n");
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > 2_000_000) {
        reject(new Error("Too much data."));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

// onPunches(serial, punches) returns true when the serial belongs to one of the institution's machines.
function createReceiver({ onPunches, onSeen = () => {} }) {
  const stamps = readJson("adms-stamps.json", {});
  let server = null;

  async function handle(request, response) {
    const url = new URL(request.url || "/", "http://agent");
    const serial = (url.searchParams.get("SN") || "").slice(0, 60);
    const send = (status, text) => {
      response.writeHead(status, { "Content-Type": "text/plain" });
      response.end(text);
    };
    if (!url.pathname.startsWith("/iclock/")) return send(404, "Not found");
    if (!serial) return send(400, "SN is required");
    onSeen(serial);
    if (url.pathname === "/iclock/cdata" && request.method === "GET") return send(200, optionsText(serial, stamps[serial]));
    if (url.pathname === "/iclock/cdata" && request.method === "POST") {
      const body = await readBody(request);
      if ((url.searchParams.get("table") || "").toUpperCase() !== "ATTLOG") return send(200, "OK");
      const punches = parseAttLog(body);
      const accepted = await onPunches(serial, punches);
      if (!accepted) return send(200, "OK: 0");
      const stamp = url.searchParams.get("Stamp");
      if (stamp) {
        stamps[serial] = stamp;
        writeJson("adms-stamps.json", stamps);
      }
      return send(200, `OK: ${punches.length}`);
    }
    return send(200, "OK");
  }

  return {
    start(port) {
      return new Promise((resolve, reject) => {
        server = http.createServer((request, response) => {
          handle(request, response).catch(() => {
            if (!response.headersSent) response.writeHead(500);
            response.end("ERROR");
          });
        });
        server.once("error", reject);
        server.listen(port, "0.0.0.0", () => resolve(server.address().port));
      });
    },
    stop() {
      return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
    },
  };
}

module.exports = { id: "adms", createReceiver, parseAttLog };
