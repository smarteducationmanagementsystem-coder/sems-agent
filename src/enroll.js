const crypto = require("crypto");

// A fingerprint enrollment started from the admission form. The form asks for it, then checks on it every moment.
function createEnrollments({ syncer, drivers }) {
  const jobs = new Map();

  function view(job) {
    return { id: job.id, state: job.state, message: job.message, pin: job.pin };
  }

  function prune() {
    for (const [id, job] of jobs) if (Date.now() - job.startedAt > 10 * 60 * 1000) jobs.delete(id);
  }

  async function start({ deviceId, pin, name }) {
    prune();
    await syncer.refreshDevices().catch(() => {});
    const device = syncer.deviceById(deviceId);
    if (!device) throw Object.assign(new Error("That machine is not in your list."), { status: 404 });
    const driver = drivers[device.driver];
    if (!driver?.enroll) throw Object.assign(new Error("This machine cannot enroll a fingerprint from SEMS. Enroll it on the machine with the ID shown."), { status: 400 });
    for (const job of jobs.values()) {
      if (job.deviceId === deviceId && job.state === "waiting") throw Object.assign(new Error("Another fingerprint is being enrolled on this machine."), { status: 409 });
    }
    const job = { id: crypto.randomUUID(), deviceId, pin: String(pin), state: "waiting", message: "Connecting to the machine...", cancelled: false, startedAt: Date.now() };
    jobs.set(job.id, job);
    syncer
      .exclusive(deviceId, () =>
        driver.enroll(device, {
          pin: job.pin,
          name,
          isCancelled: () => job.cancelled,
          onProgress: (update) => {
            job.state = update.state || job.state;
            job.message = update.message || job.message;
          },
        }),
      )
      .then((result) => {
        job.state = result.ok ? "done" : "failed";
        job.message = result.message;
      })
      .catch((error) => {
        job.state = "failed";
        job.message = `Could not reach the machine: ${String(error?.message || error).slice(0, 150)}`;
      });
    return view(job);
  }

  return {
    start,
    get(id) {
      const job = jobs.get(id);
      return job ? view(job) : null;
    },
    cancel(id) {
      const job = jobs.get(id);
      if (!job) return null;
      job.cancelled = true;
      return view(job);
    },
    async remove({ deviceId, pin }) {
      await syncer.refreshDevices().catch(() => {});
      const device = syncer.deviceById(deviceId);
      const driver = device && drivers[device.driver];
      if (!driver?.removeUser) return { ok: false };
      try {
        return await syncer.exclusive(deviceId, () => driver.removeUser(device, { pin: String(pin) }));
      } catch {
        return { ok: false };
      }
    },
  };
}

module.exports = { createEnrollments };
