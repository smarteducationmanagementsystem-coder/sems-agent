const http = require("http");
const https = require("https");
const crypto = require("crypto");

// One HTTP call with a timeout. Machines on a LAN often use a self-signed certificate, so `insecure` accepts it.
function send({ url, method = "GET", headers = {}, body, insecure = false, timeout = 10000 }) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const client = target.protocol === "https:" ? https : http;
    const payload = body === undefined ? null : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
    const request = client.request(
      target,
      {
        method,
        headers: { ...(payload ? { "Content-Length": payload.length } : {}), ...headers },
        rejectUnauthorized: !insecure,
        timeout,
      },
      (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => resolve({ status: response.statusCode || 0, headers: response.headers, text: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    request.on("timeout", () => request.destroy(new Error("The machine did not answer in time.")));
    request.on("error", reject);
    if (payload) request.write(payload);
    request.end();
  });
}

function md5(value) {
  return crypto.createHash("md5").update(value).digest("hex");
}

function parseChallenge(header) {
  const fields = {};
  for (const match of String(header).replace(/^Digest\s+/i, "").matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)) fields[match[1]] = match[2] ?? match[3];
  return fields;
}

// Many machines (Hikvision and others) ask for HTTP digest sign-in. This answers the challenge and repeats the call.
async function sendWithDigest(options, username, password) {
  const first = await send(options);
  if (first.status !== 401 || !/^Digest/i.test(String(first.headers["www-authenticate"] || ""))) return first;
  const challenge = parseChallenge(first.headers["www-authenticate"]);
  const target = new URL(options.url);
  const uri = `${target.pathname}${target.search}`;
  const nonceCount = "00000001";
  const cnonce = crypto.randomBytes(8).toString("hex");
  const ha1 = md5(`${username}:${challenge.realm}:${password}`);
  const ha2 = md5(`${options.method || "GET"}:${uri}`);
  const qop = String(challenge.qop || "").split(",")[0].trim();
  const response = qop ? md5(`${ha1}:${challenge.nonce}:${nonceCount}:${cnonce}:${qop}:${ha2}`) : md5(`${ha1}:${challenge.nonce}:${ha2}`);
  const parts = [`username="${username}"`, `realm="${challenge.realm}"`, `nonce="${challenge.nonce}"`, `uri="${uri}"`, `response="${response}"`];
  if (challenge.opaque) parts.push(`opaque="${challenge.opaque}"`);
  if (qop) parts.push(`qop=${qop}`, `nc=${nonceCount}`, `cnonce="${cnonce}"`);
  parts.push("algorithm=MD5");
  return send({ ...options, headers: { ...(options.headers || {}), Authorization: `Digest ${parts.join(", ")}` } });
}

module.exports = { send, sendWithDigest };
