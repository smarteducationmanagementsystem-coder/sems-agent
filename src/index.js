#!/usr/bin/env node
const { loadConfig, saveConfig } = require("./config");
const { createBackend } = require("./api");
const { createOutbox } = require("./outbox");
const { createSyncer } = require("./sync");
const { createEnrollments } = require("./enroll");
const { createLocalServer } = require("./local-server");
const { createReceiver } = require("./drivers/adms");
const { drivers } = require("./drivers");
const { scanNetwork } = require("./scan");
const { createFingerprints } = require("./fingerprints");
const { applyStartup } = require("./startup");

const log = (message) => console.log(`${new Date().toLocaleString()}  ${message}`);

// `--allow https://your-sems-site` lets that page control the agent. It is remembered.
function readFlags() {
  const index = process.argv.indexOf("--allow");
  if (index === -1 || !process.argv[index + 1]) return;
  const origin = process.argv[index + 1].replace(/\/+$/, "");
  const current = loadConfig().allowedOrigins;
  if (!current.includes(origin)) saveConfig({ allowedOrigins: [...current, origin] });
}

async function main() {
  readFlags();
  const config = loadConfig();
  const backend = createBackend(() => loadConfig());
  const outbox = createOutbox();
  const syncer = createSyncer({ backend, outbox, drivers, log });
  const enrollments = createEnrollments({ syncer, drivers });
  const fingerprints = createFingerprints({ backend, outbox, syncer, log });

  let pushPort = 0;
  const receiver = createReceiver({ onPunches: (serial, punches) => syncer.acceptPush(serial, punches) });
  try {
    pushPort = await receiver.start(config.pushPort);
    log(`Waiting for machines in push mode on port ${pushPort}.`);
  } catch (error) {
    log(`Push mode is off (port ${config.pushPort} is busy: ${error.message}).`);
  }

  const local = createLocalServer({ getConfig: loadConfig, syncer, enrollments, scan: scanNetwork, getPushPort: () => pushPort, fingerprints });
  try {
    const port = await local.start(config.port);
    log(`SEMS Device Agent is running. Open Connected devices in SEMS and press Connect (port ${port}).`);
  } catch (error) {
    console.error(`Could not start: port ${config.port} is already in use. Is the agent already running?`);
    process.exit(1);
    return;
  }
  log(config.apiUrl && config.agentKey ? `Linked to ${config.apiUrl}.` : "Not linked yet. Open Connected devices in SEMS and press Connect.");

  await applyStartup(log);
  syncer.start();
  fingerprints.start();
  const stop = async () => {
    await receiver.stop();
    await local.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

main();
