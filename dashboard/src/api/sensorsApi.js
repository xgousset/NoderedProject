const DEFAULT_API_BASE = 'http://localhost:1880';

export function normalizeBaseUrl(url) {
  return (url || DEFAULT_API_BASE).trim().replace(/\/+$/, '');
}

async function parseJsonResponse(response) {
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!response.ok) {
    const message = data?.error || `HTTP ${response.status} ${response.statusText}`;
    const err = new Error(message);
    err.status = response.status;
    err.payload = data;
    throw err;
  }
  return data;
}

/**
 * GET /api/devices/latest
 * Queries PostgreSQL `devices` table for all registered devices.
 */
export async function fetchAllDevices(apiBase = DEFAULT_API_BASE) {
  const base = normalizeBaseUrl(apiBase);
  const response = await fetch(`${base}/api/devices/latest`);
  return parseJsonResponse(response);
}

/**
 * GET /api/devices/:id/latest
 * Queries PostgreSQL `devices` table for a single device.
 */
export async function fetchDeviceLatest(deviceId, apiBase = DEFAULT_API_BASE) {
  const base = normalizeBaseUrl(apiBase);
  const response = await fetch(
    `${base}/api/devices/${encodeURIComponent(deviceId)}/latest`
  );
  return parseJsonResponse(response);
}

/**
 * GET /api/devices/:id/history?range=...&limit=...
 * Queries InfluxDB `sensor_metrics` measurement for historical readings.
 */
export async function fetchDeviceHistory(
  deviceId,
  { range = '24h', limit = 100 } = {},
  apiBase = DEFAULT_API_BASE
) {
  const base = normalizeBaseUrl(apiBase);
  const clampedLimit = Math.min(1000, Math.max(1, Number(limit) || 100));
  const params = new URLSearchParams({
    range: String(range || '24h'),
    limit: String(clampedLimit),
  });
  const response = await fetch(
    `${base}/api/devices/${encodeURIComponent(deviceId)}/history?${params}`
  );
  return parseJsonResponse(response);
}

/**
 * POST /api/sensors/data
 * Ingests a sensor reading into PostgreSQL + InfluxDB.
 */
export async function postSensorReading(payload, apiBase = DEFAULT_API_BASE) {
  const base = normalizeBaseUrl(apiBase);
  const response = await fetch(`${base}/api/sensors/data`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return parseJsonResponse(response);
}

/**
 * Timed POST /api/sensors/data for stress testing.
 * Returns { ok, status, latencyMs, error } without throwing on HTTP errors.
 */
export async function postSensorReadingTimed(
  payload,
  apiBase = DEFAULT_API_BASE,
  signal
) {
  const base = normalizeBaseUrl(apiBase);
  const t0 = performance.now();
  try {
    const response = await fetch(`${base}/api/sensors/data`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    await response.text();
    const latencyMs = performance.now() - t0;
    return {
      ok: response.ok,
      status: response.status,
      latencyMs,
      error: response.ok ? null : `HTTP ${response.status}`,
    };
  } catch (err) {
    const latencyMs = performance.now() - t0;
    return {
      ok: false,
      status: 0,
      latencyMs,
      aborted: err?.name === 'AbortError',
      error: err?.message || 'Network error',
    };
  }
}

/**
 * Timed GET probe for measuring read query latency under/after load.
 */
export async function timedGet(path, apiBase = DEFAULT_API_BASE) {
  const base = normalizeBaseUrl(apiBase);
  const t0 = performance.now();
  try {
    const response = await fetch(`${base}${path}`);
    const text = await response.text();
    const latencyMs = performance.now() - t0;
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    return {
      ok: response.ok,
      status: response.status,
      latencyMs,
      data,
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      latencyMs: performance.now() - t0,
      error: err?.message || 'Network error',
    };
  }
}
