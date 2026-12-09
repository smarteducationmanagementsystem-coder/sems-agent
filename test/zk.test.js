const test = require("node:test");
const assert = require("node:assert/strict");
const { tempHome } = require("./helpers");
tempHome();
const zk = require("../src/drivers/zk");

// A stand-in for node-zklib's machine object. It keeps a user list and a fingerprint count like a real machine.
function fakeMachine({ users = [], fingers = 0, attendances = [], enrollWorks = true, fingersAfterStart = 1 } = {}) {
  const log = [];
  const state = { users: [...users], fingers };
  const machine = {
    log,
    state,
    createSocket: async () => {},
    disconnect: async () => {},
    getInfo: async () => ({ userCounts: state.users.length, logCounts: attendances.length, logCapacity: 100000 }),
    getUsers: async () => ({ data: state.users }),
    getAttendances: async () => ({ data: attendances }),
    executeCmd: async (command, data) => {
      log.push({ command, data: Buffer.isBuffer(data) ? Buffer.from(data) : data });
      if (command === zk.CMD.GET_FREE_SIZES) {
        const reply = Buffer.alloc(88);
        reply.writeUInt32LE(state.users.length, 24);
        reply.writeUInt32LE(state.fingers, 32);
        return reply;
      }
      if (command === zk.CMD.OPTIONS_RRQ) return Buffer.concat([Buffer.alloc(8), Buffer.from("~SerialNumber=SN-777\0")]);
      if (command === zk.CMD.USER_WRQ) {
        const packet = Buffer.from(data);
        state.users.push({ uid: packet.readUInt16LE(0), userId: packet.subarray(48, 72).toString("ascii").split("\0")[0], name: packet.subarray(11, 35).toString("utf8").split("\0")[0] });
      }
      if (command === zk.CMD.DELETE_USER) {
        const uid = Buffer.from(data).readUInt16LE(0);
        state.users = state.users.filter((item) => item.uid !== uid);
        state.fingers = Math.max(0, state.fingers - 1);
      }
      if (command === zk.CMD.STARTENROLL && enrollWorks) setTimeout(() => (state.fingers += fingersAfterStart), 30);
      return Buffer.alloc(8);
    },
  };
  return machine;
}

test("the user record has the layout the machine expects", () => {
  const packet = zk.buildUserPacket({ uid: 5, pin: "1234", name: "Ayesha Khan" });
  assert.equal(packet.length, 72);
  assert.equal(packet.readUInt16LE(0), 5);
  assert.equal(packet[2], 0);
  assert.equal(packet.subarray(11, 35).toString("utf8").split("\0")[0], "Ayesha Khan");
  assert.equal(packet.subarray(48, 72).toString("ascii").split("\0")[0], "1234");
  const enroll = zk.buildEnrollPacket("1234");
  assert.equal(enroll.length, 26);
  assert.equal(enroll.subarray(0, 24).toString("ascii").split("\0")[0], "1234");
  assert.equal(enroll[25], 1);
});

test("reads punches, keeps the machine's own clock, and drops what is older than SEMS keeps", async () => {
  const machine = fakeMachine({
    attendances: [
      { deviceUserId: "12", recordTime: new Date(2026, 11, 5, 8, 1, 2) },
      { deviceUserId: "7", recordTime: new Date(2020, 0, 1, 9, 0, 0) },
    ],
  });
  zk.setFactory(() => machine);
  const memory = { logCounts: -1, skips: 0, serial: "" };
  const first = await zk.fetchPunches({ host: "1.2.3.4" }, { since: "2026-11-01", memory });
  assert.deepEqual(first.punches, [{ pin: "12", time: "2026-12-05T08:01:02" }]);
  assert.equal(first.serial, "SN-777");
  // Nothing new on the machine: the slow download is skipped.
  const second = await zk.fetchPunches({ host: "1.2.3.4" }, { since: "2026-11-01", memory });
  assert.deepEqual(second.punches, []);
});

test("a connection test reports the machine's serial number and size", async () => {
  zk.setFactory(() => fakeMachine({ users: [{ uid: 1, userId: "1" }] }));
  const info = await zk.test({ host: "1.2.3.4" });
  assert.equal(info.serial, "SN-777");
  assert.match(info.detail, /1 users/);
});

test("enrollment adds the user, starts the capture, and succeeds when a fingerprint appears", async () => {
  const machine = fakeMachine({ users: [{ uid: 3, userId: "99" }] });
  zk.setFactory(() => machine);
  const messages = [];
  const result = await zk.enroll({ host: "1.2.3.4" }, { pin: "12", name: "Bilal", onProgress: (update) => messages.push(update.message), pollMs: 20, waitMs: 3000 });
  assert.equal(result.ok, true);
  const added = machine.state.users.find((item) => item.userId === "12");
  assert.ok(added);
  assert.equal(added.uid, 4);
  assert.equal(added.name, "Bilal");
  assert.ok(machine.log.some((entry) => entry.command === zk.CMD.STARTENROLL));
  assert.match(messages[0], /Place your finger/);
});

test("enrollment says try again when no fingerprint is captured in time", async () => {
  zk.setFactory(() => fakeMachine({ enrollWorks: false }));
  const result = await zk.enroll({ host: "1.2.3.4" }, { pin: "12", name: "Bilal", pollMs: 20, waitMs: 120 });
  assert.equal(result.ok, false);
  assert.match(result.message, /Try again/);
});

test("enrolling an ID that already exists replaces its old record so the new fingerprint is seen", async () => {
  const machine = fakeMachine({ users: [{ uid: 2, userId: "12" }], fingers: 1 });
  zk.setFactory(() => machine);
  const result = await zk.enroll({ host: "1.2.3.4" }, { pin: "12", name: "Bilal", pollMs: 20, waitMs: 3000 });
  assert.equal(result.ok, true);
  assert.equal(machine.state.users.filter((item) => item.userId === "12").length, 1);
  assert.ok(machine.log.some((entry) => entry.command === zk.CMD.DELETE_USER));
});

test("enrollment can be cancelled", async () => {
  zk.setFactory(() => fakeMachine({ enrollWorks: false }));
  let cancelled = false;
  setTimeout(() => (cancelled = true), 60);
  const result = await zk.enroll({ host: "1.2.3.4" }, { pin: "12", name: "Bilal", pollMs: 20, waitMs: 5000, isCancelled: () => cancelled });
  assert.equal(result.ok, false);
  assert.match(result.message, /cancelled/);
});

test("removing a user deletes it from the machine", async () => {
  const machine = fakeMachine({ users: [{ uid: 2, userId: "12" }] });
  zk.setFactory(() => machine);
  await zk.removeUser({ host: "1.2.3.4" }, { pin: "12" });
  assert.equal(machine.state.users.length, 0);
});

test("an unreachable machine gives an error, not a crash", async () => {
  zk.setFactory(() => ({
    createSocket: async () => {
      throw new Error("connect ECONNREFUSED");
    },
    disconnect: async () => {},
  }));
  await assert.rejects(() => zk.test({ host: "1.2.3.4" }), /ECONNREFUSED/);
});
