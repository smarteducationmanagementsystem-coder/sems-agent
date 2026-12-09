// ZKTeco protocol over the network cable (TCP port 4370). ZKTeco, eSSL, Realand, Biomax, Granding and many other
// machines speak it. Reading punches uses the node-zklib library. Adding users and starting an enrollment are sent as
// raw commands in the layout the ZKTeco protocol documents.
const ZKLib = require("node-zklib");
const { localIso } = require("../time");

const CMD = {
  USER_WRQ: 8,
  OPTIONS_RRQ: 11,
  DELETE_USER: 18,
  GET_FREE_SIZES: 50,
  STARTENROLL: 61,
  CANCELCAPTURE: 62,
  REFRESHDATA: 1013,
};

const FINGER_INDEX = 6; // right index finger
const ENROLL_WAIT_MS = 90000;
const POLL_MS = 1500;

let factory = (cfg) => new ZKLib(cfg.host, cfg.port || 4370, 10000, 4000);
// Tests swap the machine for a stand-in.
function setFactory(next) {
  factory = next || ((cfg) => new ZKLib(cfg.host, cfg.port || 4370, 10000, 4000));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function withDevice(cfg, task) {
  const zk = factory(cfg);
  const originalLog = console.log;
  try {
    // node-zklib prints "ok tcp" on every connection. Keep the agent's log clean.
    console.log = () => {};
    try {
      await zk.createSocket();
    } finally {
      console.log = originalLog;
    }
    return await task(zk);
  } finally {
    try {
      await zk.disconnect();
    } catch {
      // The connection may already be closed.
    }
  }
}

function ascii(buffer, start, end) {
  return buffer.subarray(start, end).toString("ascii").split("\0")[0];
}

// The 72 byte user record: uid, privilege, password, name, card, group, user id.
function buildUserPacket({ uid, pin, name }) {
  const packet = Buffer.alloc(72);
  packet.writeUInt16LE(uid, 0);
  packet.writeUInt8(0, 2); // normal user, not an administrator
  packet.write(String(name || "").slice(0, 23), 11, 24, "utf8");
  packet.write(String(pin), 48, 24, "ascii");
  return packet;
}

function buildEnrollPacket(pin, finger = FINGER_INDEX) {
  const packet = Buffer.alloc(26);
  packet.write(String(pin), 0, 24, "ascii");
  packet.writeInt8(finger, 24);
  packet.writeInt8(1, 25);
  return packet;
}

async function readFingerCount(zk) {
  const data = await zk.executeCmd(CMD.GET_FREE_SIZES, "");
  if (!data || data.length < 36) throw new Error("The machine did not report its fingerprint count.");
  return data.readUInt32LE(32);
}

async function readSerial(zk) {
  try {
    const data = await zk.executeCmd(CMD.OPTIONS_RRQ, Buffer.from("~SerialNumber\0"));
    const text = ascii(data.subarray(8), 0, data.length);
    return text.includes("=") ? text.split("=").pop().trim() : "";
  } catch {
    return "";
  }
}

async function findUser(zk, pin) {
  const { data: users } = await zk.getUsers();
  const list = Array.isArray(users) ? users : [];
  return { list, user: list.find((item) => String(item.userId) === String(pin)) || null };
}

async function deleteUserByUid(zk, uid) {
  const packet = Buffer.alloc(2);
  packet.writeUInt16LE(uid, 0);
  await zk.executeCmd(CMD.DELETE_USER, packet);
}

async function test(cfg) {
  return withDevice(cfg, async (zk) => {
    const info = await zk.getInfo();
    const serial = await readSerial(zk);
    return { serial, detail: `${info.userCounts} users, ${info.logCounts} records` };
  });
}

async function fetchPunches(cfg, { since, memory }) {
  return withDevice(cfg, async (zk) => {
    const info = await zk.getInfo();
    // Nothing new since the last look: skip the (slow) download of the whole log.
    if (memory.logCounts === info.logCounts && memory.skips < 20) {
      memory.skips += 1;
      return { punches: [], serial: memory.serial || "" };
    }
    const { data } = await zk.getAttendances();
    memory.logCounts = info.logCounts;
    memory.skips = 0;
    memory.serial = memory.serial || (await readSerial(zk));
    const punches = (Array.isArray(data) ? data : [])
      .map((record) => ({ pin: String(record.deviceUserId), time: localIso(new Date(record.recordTime)) }))
      .filter((punch) => punch.time.slice(0, 10) >= since);
    return { punches, serial: memory.serial };
  });
}

/**
 * Creates (or recreates) the user on the machine, then waits until the machine holds a new fingerprint. It asks the
 * machine to start capturing; if a model ignores that, the person can enroll from the machine's own menu and this
 * still notices, because the machine's fingerprint count goes up.
 */
async function enroll(cfg, { pin, name, onProgress = () => {}, isCancelled = () => false, waitMs = ENROLL_WAIT_MS, pollMs = POLL_MS }) {
  return withDevice(cfg, async (zk) => {
    const { list, user } = await findUser(zk, pin);
    // An old record for this ID is removed first, so its old fingerprint cannot hide the new one.
    if (user) await deleteUserByUid(zk, user.uid);
    const uid = user ? user.uid : Math.max(0, ...list.map((item) => item.uid)) + 1;
    await zk.executeCmd(CMD.USER_WRQ, buildUserPacket({ uid, pin, name }));
    try {
      await zk.executeCmd(CMD.REFRESHDATA, "");
    } catch {
      // Not every model needs or accepts a refresh.
    }
    const before = await readFingerCount(zk);
    onProgress({ state: "waiting", message: "Place your finger on the machine and hold it until it beeps." });
    try {
      await zk.executeCmd(CMD.CANCELCAPTURE, "");
      await zk.executeCmd(CMD.STARTENROLL, buildEnrollPacket(pin));
    } catch {
      onProgress({ state: "waiting", message: `On the machine open Menu, User, find ID ${pin}, and enroll the fingerprint.` });
    }
    const deadline = Date.now() + waitMs;
    try {
      while (Date.now() < deadline) {
        if (isCancelled()) return { ok: false, message: "Enrollment was cancelled." };
        await sleep(pollMs);
        if ((await readFingerCount(zk)) > before) return { ok: true, message: "Fingerprint saved." };
      }
      return { ok: false, message: "No fingerprint was captured. Try again." };
    } finally {
      try {
        await zk.executeCmd(CMD.CANCELCAPTURE, "");
        await zk.executeCmd(CMD.REFRESHDATA, "");
      } catch {
        // The machine is already back to normal.
      }
    }
  });
}

async function removeUser(cfg, { pin }) {
  return withDevice(cfg, async (zk) => {
    const { user } = await findUser(zk, pin);
    if (!user) return { ok: true };
    await deleteUserByUid(zk, user.uid);
    try {
      await zk.executeCmd(CMD.REFRESHDATA, "");
    } catch {
      // Not every model needs or accepts a refresh.
    }
    return { ok: true };
  });
}

module.exports = { id: "zk", test, fetchPunches, enroll, removeUser, setFactory, buildUserPacket, buildEnrollPacket, CMD, POLL_MS };
