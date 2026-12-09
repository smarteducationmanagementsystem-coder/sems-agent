const fs = require("fs");
const os = require("os");
const path = require("path");

const DEFAULTS = {
  // The address of the SEMS server this agent reports to. Filled in when the agent is linked from the SEMS page.
  apiUrl: "",
  agentKey: "",
  // The browser page talks to the agent on this port, on this PC only.
  port: 47800,
  // Machines in push mode (ADMS) send their punches to this port on this PC.
  pushPort: 8099,
  // Only these SEMS pages may control the agent from a browser.
  allowedOrigins: ["https://semspakistan.com", "https://www.semspakistan.com", "http://localhost:3000", "http://127.0.0.1:3000"],
};

function homeDir() {
  return process.env.SEMS_AGENT_HOME || path.join(os.homedir(), ".sems-agent");
}

function filePath(name) {
  return path.join(homeDir(), name);
}

function readJson(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath(name), "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(name, value) {
  fs.mkdirSync(homeDir(), { recursive: true });
  const target = filePath(name);
  const temp = `${target}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, target);
}

function loadConfig() {
  const saved = readJson("config.json", {});
  const extra = String(process.env.SEMS_ALLOWED_ORIGINS || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const config = { ...DEFAULTS, ...saved };
  if (process.env.SEMS_AGENT_PORT) config.port = Number(process.env.SEMS_AGENT_PORT);
  if (process.env.SEMS_PUSH_PORT) config.pushPort = Number(process.env.SEMS_PUSH_PORT);
  config.allowedOrigins = [...new Set([...DEFAULTS.allowedOrigins, ...(saved.allowedOrigins || []), ...extra])];
  return config;
}

function saveConfig(patch) {
  const saved = readJson("config.json", {});
  writeJson("config.json", { ...saved, ...patch });
}

module.exports = { loadConfig, saveConfig, readJson, writeJson, homeDir };
