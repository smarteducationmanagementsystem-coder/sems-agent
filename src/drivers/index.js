const zk = require("./zk");
const hikvision = require("./hikvision");
const suprema = require("./suprema");

// Drivers the agent can poll. Push mode (adms) is handled by the receiver instead.
const drivers = { zk, hikvision, suprema };

module.exports = { drivers };
