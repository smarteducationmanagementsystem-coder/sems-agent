const net = require("net");
const os = require("os");
const { send } = require("./http");

function probePort(host, port, timeout = 600) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (open) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeout);
    socket.once("connect", () => done(true));
    socket.once("timeout", () => done(false));
    socket.once("error", () => done(false));
    socket.connect(port, host);
  });
}

function toInt(address) {
  return address.split(".").reduce((sum, part) => sum * 256 + Number(part), 0);
}

function toAddress(value) {
  return [24, 16, 8, 0].map((shift) => Math.floor(value / 2 ** shift) % 256).join(".");
}

// Every address on the PC's own network(s). A /24 at most, so a scan stays quick.
function localHosts() {
  const hosts = new Set();
  const own = new Set();
  let interfaces = {};
  try {
    interfaces = os.networkInterfaces();
  } catch {
    // Some systems refuse to list network cards. The PC then simply has no known addresses.
  }
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries || []) {
      if (entry.family !== "IPv4" || entry.internal) continue;
      own.add(entry.address);
      const prefix = toInt(entry.netmask).toString(2).split("1").length - 1;
      // A bigger network than /24 is scanned only around this PC, so the scan stays quick.
      const effective = Math.max(prefix, 24);
      const mask = effective === 0 ? 0 : (2 ** 32 - 2 ** (32 - effective)) >>> 0;
      const network = (toInt(entry.address) & mask) >>> 0;
      const count = 2 ** (32 - effective) - 2;
      for (let index = 1; index <= count; index += 1) hosts.add(toAddress(network + index));
    }
  }
  return { hosts: [...hosts].filter((host) => !own.has(host)), own: [...own] };
}

async function isHikvision(host) {
  try {
    const response = await send({ url: `http://${host}/ISAPI/System/deviceInfo`, timeout: 1500 });
    return response.status === 401 || response.status === 200 ? /ISAPI|hikvision|DNVRS|App-webs/i.test(`${response.text} ${response.headers.server || ""} ${response.headers["www-authenticate"] || ""}`) : false;
  } catch {
    return false;
  }
}

// Looks for machines on the same network as this PC. ZKTeco-family machines answer on port 4370.
async function scanNetwork({ hosts = localHosts().hosts, probe = probePort } = {}) {
  const found = [];
  let next = 0;
  async function worker() {
    while (next < hosts.length) {
      const host = hosts[next];
      next += 1;
      if (await probe(host, 4370)) {
        found.push({ host, port: 4370, driver: "zk", family: "ZKTeco family (ZKTeco, eSSL, Realand, Biomax, Granding)" });
      } else if ((await probe(host, 80)) && (await isHikvision(host))) {
        found.push({ host, port: 80, driver: "hikvision", family: "Hikvision" });
      }
    }
  }
  await Promise.all(Array.from({ length: 60 }, worker));
  return found.sort((left, right) => toInt(left.host) - toInt(right.host));
}

// This PC's own addresses on the network. A machine in push mode is told to send its punches to one of them.
function lanAddresses() {
  return localHosts().own;
}

module.exports = { scanNetwork, localHosts, probePort, lanAddresses };
