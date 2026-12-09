const test = require("node:test");
const assert = require("node:assert/strict");
const { tempHome } = require("./helpers");
tempHome();
const { createReceiver, parseAttLog } = require("../src/drivers/adms");

test("parses punch lines from a machine in push mode", () => {
  const punches = parseAttLog("12\t2026-12-05 08:01:02\t0\t1\t0\t0\n7\t2026-12-05 08:03:10\t0\t15\t0\t0\n\nnot a punch\n");
  assert.deepEqual(punches, [
    { pin: "12", time: "2026-12-05T08:01:02" },
    { pin: "7", time: "2026-12-05T08:03:10" },
  ]);
});

test("answers the machine's requests and hands over its punches", async () => {
  const received = [];
  const receiver = createReceiver({
    onPunches: async (serial, punches) => {
      received.push({ serial, punches });
      return true;
    },
  });
  const port = await receiver.start(0);
  try {
    const base = `http://127.0.0.1:${port}`;
    const options = await (await fetch(`${base}/iclock/cdata?SN=ABC123&options=all`)).text();
    assert.match(options, /GET OPTION FROM: ABC123/);
    assert.match(options, /ATTLOGStamp=None/);
    const reply = await fetch(`${base}/iclock/cdata?SN=ABC123&table=ATTLOG&Stamp=999`, { method: "POST", body: "5\t2026-12-05 08:00:00\t0\t1\n6\t2026-12-05 08:00:05\t0\t1\n" });
    assert.equal(await reply.text(), "OK: 2");
    assert.deepEqual(received[0].punches.map((item) => item.pin), ["5", "6"]);
    // The stamp the machine reported is handed back next time, so it does not resend old punches.
    const again = await (await fetch(`${base}/iclock/cdata?SN=ABC123&options=all`)).text();
    assert.match(again, /ATTLOGStamp=999/);
    assert.equal(await (await fetch(`${base}/iclock/getrequest?SN=ABC123`)).text(), "OK");
    assert.equal((await fetch(`${base}/other`)).status, 404);
    assert.equal((await fetch(`${base}/iclock/cdata`)).status, 400);
  } finally {
    await receiver.stop();
  }
});

test("a machine that belongs to nobody gets no stamp and no punches are kept", async () => {
  const receiver = createReceiver({ onPunches: async () => false });
  const port = await receiver.start(0);
  try {
    const reply = await fetch(`http://127.0.0.1:${port}/iclock/cdata?SN=STRANGER&table=ATTLOG&Stamp=5`, { method: "POST", body: "1\t2026-12-05 08:00:00\t0\t1\n" });
    assert.equal(await reply.text(), "OK: 0");
    const options = await (await fetch(`http://127.0.0.1:${port}/iclock/cdata?SN=STRANGER`)).text();
    assert.match(options, /ATTLOGStamp=None/);
  } finally {
    await receiver.stop();
  }
});
