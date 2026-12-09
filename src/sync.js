const { keptSince } = require("./time");

const REFRESH_MS = 30000;

// Keeps every enabled machine of the institution in step with SEMS: reads punches, queues them, sends them,
// and tells SEMS whether each machine could be reached.
function createSyncer({ backend, outbox, drivers, log = () => {}, pollMs = 30000 }) {
  const state = { devices: [], backendError: "", refreshedAt: 0, pushSeen: new Map() };
  const memory = new Map();
  const status = new Map();
  const lastPoll = new Map();
  const locks = new Map();

  function memoryFor(id) {
    if (!memory.has(id)) memory.set(id, { logCounts: -1, skips: 0, serial: "" });
    return memory.get(id);
  }

  // One conversation with a machine at a time. A machine cannot talk to two programs at once.
  function exclusive(id, task) {
    const previous = locks.get(id) || Promise.resolve();
    const next = previous.catch(() => {}).then(task);
    locks.set(id, next);
    return next;
  }

  function setStatus(device, patch) {
    status.set(device.id, { ...(status.get(device.id) || {}), ...patch, at: Date.now() });
  }

  async function refreshDevices() {
    try {
      state.devices = await backend.devices();
      state.backendError = "";
      state.refreshedAt = Date.now();
    } catch (error) {
      state.backendError = error.message;
      throw error;
    }
    return state.devices;
  }

  async function report(items) {
    if (!items.length) return;
    try {
      await backend.status(items);
    } catch (error) {
      log(`Could not report machine status: ${error.message}`);
    }
  }

  async function poll(device) {
    const driver = drivers[device.driver];
    if (!driver) return { ok: false, error: "This brand has no live connection." };
    lastPoll.set(device.id, Date.now());
    return exclusive(device.id, async () => {
      try {
        const result = await driver.fetchPunches(device, { since: keptSince(), memory: memoryFor(device.id) });
        outbox.add(device.id, result.punches);
        setStatus(device, { status: "online", error: "", punches: result.punches.length });
        await report([{ id: device.id, status: "online", error: "", serial: result.serial || "" }]);
        return { ok: true, punches: result.punches.length, serial: result.serial || "" };
      } catch (error) {
        const message = String(error?.message || error).slice(0, 200);
        setStatus(device, { status: "offline", error: message });
        await report([{ id: device.id, status: "offline", error: message, serial: "" }]);
        return { ok: false, error: message };
      }
    });
  }

  async function flush() {
    if (outbox.size() === 0) return 0;
    try {
      return await outbox.flush(backend);
    } catch (error) {
      state.backendError = error.message;
      return 0;
    }
  }

  // The Connect button: reach the machine now, and pull its punches at once so attendance shows up straight away.
  async function connect(deviceId) {
    await refreshDevices();
    const device = state.devices.find((item) => item.id === deviceId);
    if (!device) return { ok: false, error: "That machine is not in your list. Save it first." };
    if (device.driver === "adms") {
      setStatus(device, { status: "unknown", error: "" });
      return { ok: true, waiting: true, message: "Set the machine's cloud server to this PC. SEMS connects as soon as the machine sends its first punch." };
    }
    const driver = drivers[device.driver];
    if (!driver) return { ok: false, error: "This brand has no live connection. Use the pen-drive import instead." };
    const outcome = await exclusive(device.id, async () => {
      try {
        const info = await driver.test(device);
        setStatus(device, { status: "online", error: "", detail: info.detail || "" });
        await report([{ id: device.id, status: "online", error: "", serial: info.serial || "" }]);
        return { ok: true, serial: info.serial || "", detail: info.detail || "" };
      } catch (error) {
        const message = String(error?.message || error).slice(0, 200);
        setStatus(device, { status: "offline", error: message });
        await report([{ id: device.id, status: "offline", error: message, serial: "" }]);
        return { ok: false, error: message };
      }
    });
    if (outcome.ok) {
      const pulled = await poll(device);
      await flush();
      return { ...outcome, punches: pulled.ok ? pulled.punches : 0 };
    }
    return outcome;
  }

  // A machine in push mode told us who it is. Match it to a saved machine, or claim the first one without a serial.
  async function acceptPush(serial, punches) {
    let device = state.devices.find((item) => item.driver === "adms" && item.serial === serial);
    if (!device) {
      try {
        await refreshDevices();
      } catch {
        return false;
      }
      device = state.devices.find((item) => item.driver === "adms" && item.serial === serial);
    }
    if (!device) {
      device = state.devices.find((item) => item.driver === "adms" && !item.serial);
      if (!device) return false;
      device.serial = serial;
    }
    outbox.add(device.id, punches);
    setStatus(device, { status: "online", error: "", punches: punches.length });
    await report([{ id: device.id, status: "online", error: "", serial }]);
    await flush();
    return true;
  }

  async function tick() {
    if (Date.now() - state.refreshedAt >= REFRESH_MS) {
      try {
        await refreshDevices();
      } catch {
        // The next tick tries again. Machines already known keep working.
      }
    }
    const due = state.devices.filter((device) => drivers[device.driver] && Date.now() - (lastPoll.get(device.id) || 0) >= pollMs);
    await Promise.allSettled(due.map((device) => poll(device)));
    await flush();
  }

  function snapshot() {
    return {
      backendError: state.backendError,
      pending: outbox.size(),
      devices: state.devices.map((device) => ({ id: device.id, name: device.name, driver: device.driver, ...(status.get(device.id) || { status: "unknown" }) })),
    };
  }

  return {
    refreshDevices,
    connect,
    poll,
    tick,
    flush,
    acceptPush,
    snapshot,
    exclusive,
    deviceById: (id) => state.devices.find((item) => item.id === id) || null,
    start(intervalMs = 5000) {
      const timer = setInterval(() => void tick(), intervalMs);
      timer.unref?.();
      void tick();
      return () => clearInterval(timer);
    },
  };
}

module.exports = { createSyncer };
