const fs = require("fs");
const os = require("os");
const path = require("path");

// Every test works in its own throwaway folder, never in the real ~/.sems-agent.
function tempHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sems-agent-test-"));
  process.env.SEMS_AGENT_HOME = dir;
  return dir;
}

module.exports = { tempHome };
