const { execFile } = require("child_process");

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const VALUE = "SEMS Device Agent";

// Only the packaged sems-agent.exe registers itself. `npm start` from source never touches Windows settings.
function isPackagedWindows() {
  return process.platform === "win32" && Boolean(process.pkg);
}

function reg(args) {
  return new Promise((resolve) => execFile("reg", args, { windowsHide: true }, (error) => resolve(!error)));
}

/**
 * Starts the agent by itself whenever this Windows user signs in. Uses the user's own startup list, so no
 * administrator password is needed. `--no-startup` takes it off the list again.
 */
async function applyStartup(log = () => {}) {
  if (!isPackagedWindows()) return;
  if (process.argv.includes("--no-startup")) {
    if (await reg(["delete", RUN_KEY, "/v", VALUE, "/f"])) log("The agent will no longer start with Windows.");
    return;
  }
  const ok = await reg(["add", RUN_KEY, "/v", VALUE, "/t", "REG_SZ", "/d", `"${process.execPath}"`, "/f"]);
  log(ok ? "The agent starts by itself when Windows starts." : "Could not add the agent to Windows startup. Start it by hand after a restart.");
}

module.exports = { applyStartup };
