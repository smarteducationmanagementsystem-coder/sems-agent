class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// The agent's side of the conversation with the SEMS server. It signs in with the agent key only.
function createBackend(getConfig, fetchImpl = fetch) {
  async function call(path, { method = "GET", body } = {}) {
    const { apiUrl, agentKey } = getConfig();
    if (!apiUrl || !agentKey) throw new ApiError(0, "This agent is not linked to SEMS yet.");
    let response;
    try {
      response = await fetchImpl(`${apiUrl.replace(/\/+$/, "")}/api/agent${path}`, {
        method,
        headers: { "Content-Type": "application/json", "x-agent-key": agentKey },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
    } catch {
      throw new ApiError(0, "Could not reach the SEMS server.");
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new ApiError(response.status, payload.message || "The SEMS server refused the request.");
    return payload.data;
  }

  return {
    devices: () => call("/devices"),
    punches: (deviceId, punches) => call("/punches", { method: "POST", body: { deviceId, punches } }),
    status: (devices) => call("/status", { method: "POST", body: { devices } }),
    fingerprints: () => call("/fingerprints"),
    saveFingerprint: (pin, templates) => call(`/fingerprints/${encodeURIComponent(pin)}`, { method: "PUT", body: { templates } }),
  };
}

module.exports = { createBackend, ApiError };
