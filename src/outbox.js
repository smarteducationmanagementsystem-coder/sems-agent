const { readJson, writeJson } = require("./config");

const BATCH = 500;

// Punches wait here until the SEMS server has accepted them, so a lost internet connection loses nothing.
function createOutbox() {
  let queue = readJson("outbox.json", []);
  if (!Array.isArray(queue)) queue = [];

  function save() {
    writeJson("outbox.json", queue);
  }

  return {
    size: () => queue.reduce((sum, item) => sum + item.punches.length, 0),
    add(deviceId, punches) {
      if (!punches.length) return;
      queue.push({ deviceId, punches });
      save();
    },
    // Sends everything waiting. Returns how many punches the server accepted.
    async flush(backend) {
      let sent = 0;
      while (queue.length) {
        const item = queue[0];
        const batch = item.punches.slice(0, BATCH);
        try {
          await backend.punches(item.deviceId, batch);
          sent += batch.length;
        } catch (error) {
          // 4xx means the server will never accept this batch (for example the machine was deleted). Drop it.
          if (error.status >= 400 && error.status < 500 && error.status !== 401 && error.status !== 429) {
            queue.shift();
            save();
            continue;
          }
          throw error;
        }
        item.punches = item.punches.slice(BATCH);
        if (item.punches.length === 0) queue.shift();
        save();
      }
      return sent;
    },
  };
}

module.exports = { createOutbox };
