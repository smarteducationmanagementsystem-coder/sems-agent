const { FingerprintImage, FingerprintTemplate, FingerprintMatcher } = require("../vendor/nodeafis");
const { localIso } = require("./time");

// SourceAFIS scores: 40 means about one wrong match in 10,000 comparisons. Scans taken one after the other at
// enrollment only need to look like the same finger as each other.
const MATCH_SCORE = 40;
const SAME_FINGER_SCORE = 25;
// A scan with fewer ridge endings and splits than this is too faint or too small to tell people apart.
const MIN_MINUTIAE = 10;
// U.are.U readers scan at about 500 dots per inch.
const DPI = 500;
const REFRESH_MS = 5 * 60 * 1000;
const ENROLL_REFRESH_MS = 60 * 1000;

function fail(status, message) {
  return Object.assign(new Error(message), { status });
}

// The browser sends the reader's PNG image as base64, sometimes in the URL-safe alphabet.
function decodeSample(sample) {
  const text = String(sample ?? "")
    .replace(/^data:image\/\w+;base64,/, "")
    .replace(/\s+/g, "")
    .replace(/-/g, "+")
    .replace(/_/g, "/");
  if (!text || !/^[A-Za-z0-9+/]+={0,2}$/.test(text)) throw fail(400, "The scan could not be read. Place the finger again.");
  return Buffer.from(text, "base64");
}

/** The fingerprint features of one scan, or null when the scan is too unclear to use. */
function extract(sample) {
  let image;
  try {
    image = FingerprintImage.decode(decodeSample(sample), { dpi: DPI });
  } catch (error) {
    if (error.status) throw error;
    throw fail(400, "The scan could not be read. Place the finger again.");
  }
  const template = FingerprintTemplate.fromImage(image);
  return template.inner.minutiae.length >= MIN_MINUTIAE ? template : null;
}

const encode = (template) => Buffer.from(template.toByteArray()).toString("base64");

/**
 * Recognises people by the finger they place on a USB reader. SEMS keeps the fingerprints taken at admission; the
 * agent keeps a copy in memory only, compares each new scan with them, and sends a punch for the person it finds,
 * exactly like an attendance machine would.
 */
function createFingerprints({ backend, outbox, syncer, log = () => {} }) {
  let people = new Map();
  let deviceId = "";
  let loadedAt = 0;
  let error = "";
  let refreshing = null;
  const seenOn = new Map();

  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const data = await backend.fingerprints();
        const next = new Map();
        for (const person of data.people || []) {
          const templates = [];
          for (const item of person.templates || []) {
            try {
              templates.push(new FingerprintTemplate(Buffer.from(item, "base64")));
            } catch {
              // A damaged scan is skipped. The other scans of the finger still work.
            }
          }
          if (templates.length) next.set(person.pin, { pin: person.pin, name: person.name, kind: person.kind, className: person.className || "", section: person.section || "", templates, pending: false });
        }
        // A finger enrolled a moment ago whose admission form is still open stays known until the next refresh.
        for (const [pin, person] of people) if (person.pending && !next.has(pin)) next.set(pin, person);
        people = next;
        deviceId = data.deviceId || "";
        loadedAt = Date.now();
        error = "";
      } catch (problem) {
        error = problem.message;
        throw problem;
      } finally {
        refreshing = null;
      }
    })();
    return refreshing;
  }

  function closest(probe, { exceptPin = "", savedOnly = false } = {}) {
    const matcher = new FingerprintMatcher(probe);
    let found = null;
    let score = 0;
    for (const person of people.values()) {
      if (person.pin === exceptPin || (savedOnly && person.pending)) continue;
      for (const candidate of person.templates) {
        const value = matcher.match(candidate);
        if (value > score) {
          score = value;
          found = person;
        }
      }
    }
    return { person: found, score };
  }

  async function enroll({ pin, name, samples }) {
    const scans = samples.map(extract).filter(Boolean);
    if (scans.length < 2) return { ok: false, message: "The scans were not clear enough. Wipe the finger and the reader glass, then try again." };
    const kept = scans.filter((scan, index) => {
      const matcher = new FingerprintMatcher(scan);
      return scans.some((other, otherIndex) => otherIndex !== index && matcher.match(other) >= SAME_FINGER_SCORE);
    });
    if (kept.length < 2) return { ok: false, message: "The scans did not look like the same finger. Place the same finger each time." };
    if (Date.now() - loadedAt > ENROLL_REFRESH_MS) await refresh().catch(() => {});
    for (const scan of kept) {
      const { person, score } = closest(scan, { exceptPin: pin, savedOnly: true });
      if (person && score >= MATCH_SCORE) return { ok: false, message: `This finger is already saved for ${person.name}. Use another finger, or remove the fingerprint from that profile first.` };
    }
    try {
      await backend.saveFingerprint(pin, kept.map(encode));
    } catch (problem) {
      return { ok: false, message: problem.message || "Could not save the fingerprint in SEMS." };
    }
    const before = people.get(pin);
    people.set(pin, { pin, name: name || before?.name || "", kind: before?.kind || "", className: before?.className || "", section: before?.section || "", templates: kept, pending: !before || before.pending });
    log(`Fingerprint saved for ID ${pin}.`);
    return { ok: true, message: "Fingerprint saved." };
  }

  async function identify({ sample }) {
    if (!loadedAt || Date.now() - loadedAt > REFRESH_MS) await refresh().catch(() => {});
    if (!loadedAt) return { matched: false, message: error || "Could not load the fingerprints from SEMS. Check the internet." };
    if (!deviceId) return { matched: false, message: "Add the DigitalPersona reader in Connected devices first." };
    if (people.size === 0) return { matched: false, message: "No fingerprints are saved yet. Take them from the admission forms first." };
    const probe = extract(sample);
    if (!probe) return { matched: false, message: "The scan was not clear. Place the finger again." };
    const { person, score } = closest(probe);
    if (!person || score < MATCH_SCORE) return { matched: false, message: "Fingerprint not recognised. Place the finger again." };
    const time = localIso(new Date());
    const date = time.slice(0, 10);
    const again = seenOn.get(person.pin) === date;
    seenOn.set(person.pin, date);
    outbox.add(deviceId, [{ pin: person.pin, time }]);
    await syncer.flush();
    return { matched: true, pin: person.pin, name: person.name, kind: person.kind, className: person.className, section: person.section, time, again, saved: outbox.size() === 0 };
  }

  return {
    refresh,
    enroll,
    identify,
    status: () => ({ loaded: Boolean(loadedAt), people: [...people.values()].filter((person) => !person.pending).length, readerSaved: Boolean(deviceId), error }),
    start() {
      const timer = setInterval(() => void refresh().catch(() => {}), REFRESH_MS);
      timer.unref?.();
      void refresh().catch(() => {});
      return () => clearInterval(timer);
    },
  };
}

module.exports = { createFingerprints, MATCH_SCORE };
