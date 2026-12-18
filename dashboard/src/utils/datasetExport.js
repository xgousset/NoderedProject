const NUM_FIELDS = ['temperature', 'humidity', 'co2'];

function isValidNum(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

function roundTo(v, decimals = 4) {
  const factor = 10 ** decimals;
  return Math.round(v * factor) / factor;
}

/**
 * Normalizes and enriches raw per-device readings into ML-ready tabular rows.
 */
export function buildTrainingRows(readingsByDevice, options = {}) {
  const {
    sortOrder = 'asc', // 'asc' | 'desc'
    missingStrategy = 'keep', // 'keep' | 'forward_fill' | 'drop_incomplete'
    includeTimeFeatures = true,
    includeDeltas = false,
  } = options;

  const allRows = [];

  for (const [deviceId, rawList] of Object.entries(readingsByDevice || {})) {
    // Always process chronologically per device first for forward-fill and deltas
    const sorted = [...(rawList || [])]
      .filter((r) => r && r.time && !Number.isNaN(Date.parse(r.time)))
      .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

    const lastSeenValues = { temperature: null, humidity: null, co2: null };
    let prevRow = null;

    for (const item of sorted) {
      const tsMs = new Date(item.time).getTime();
      let temperature = isValidNum(item.temperature) ? item.temperature : null;
      let humidity = isValidNum(item.humidity) ? item.humidity : null;
      let co2 = isValidNum(item.co2) ? item.co2 : null;

      if (missingStrategy === 'forward_fill') {
        if (temperature === null) temperature = lastSeenValues.temperature;
        if (humidity === null) humidity = lastSeenValues.humidity;
        if (co2 === null) co2 = lastSeenValues.co2;
      }

      if (temperature !== null) lastSeenValues.temperature = temperature;
      if (humidity !== null) lastSeenValues.humidity = humidity;
      if (co2 !== null) lastSeenValues.co2 = co2;

      if (
        missingStrategy === 'drop_incomplete' &&
        (temperature === null || humidity === null || co2 === null)
      ) {
        continue;
      }

      const row = {
        device_id: deviceId,
        time: new Date(tsMs).toISOString(),
        source: item.source ?? null,
        temperature,
        humidity,
        co2,
      };

      if (includeTimeFeatures) {
        const d = new Date(tsMs);
        const hourFrac =
          d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600;
        const angle = (2 * Math.PI * hourFrac) / 24;
        row.timestamp_unix_ms = tsMs;
        row.hour_utc = d.getUTCHours();
        row.day_of_week = d.getUTCDay();
        row.hour_sin = roundTo(Math.sin(angle), 5);
        row.hour_cos = roundTo(Math.cos(angle), 5);
      }

      if (includeDeltas) {
        row.dt_sec = prevRow ? roundTo((tsMs - prevRow.tsMs) / 1000, 2) : null;
        row.temp_delta =
          prevRow && temperature !== null && prevRow.temperature !== null
            ? roundTo(temperature - prevRow.temperature, 3)
            : null;
        row.humidity_delta =
          prevRow && humidity !== null && prevRow.humidity !== null
            ? roundTo(humidity - prevRow.humidity, 3)
            : null;
        row.co2_delta =
          prevRow && co2 !== null && prevRow.co2 !== null
            ? roundTo(co2 - prevRow.co2, 3)
            : null;
      }

      prevRow = { tsMs, temperature, humidity, co2 };
      allRows.push(row);
    }
  }

  allRows.sort((a, b) => {
    const da = new Date(a.time).getTime();
    const db = new Date(b.time).getTime();
    if (da !== db) return sortOrder === 'asc' ? da - db : db - da;
    return String(a.device_id).localeCompare(String(b.device_id));
  });

  return allRows;
}

export function computeDatasetStats(rows) {
  if (!rows.length) {
    return {
      rowCount: 0,
      deviceCount: 0,
      minTime: null,
      maxTime: null,
      missing: { temperature: 0, humidity: 0, co2: 0 },
      completeRows: 0,
    };
  }

  const devices = new Set();
  const missing = { temperature: 0, humidity: 0, co2: 0 };
  let completeRows = 0;
  let minTs = Infinity;
  let maxTs = -Infinity;

  for (const r of rows) {
    devices.add(r.device_id);
    const ts = new Date(r.time).getTime();
    if (ts < minTs) minTs = ts;
    if (ts > maxTs) maxTs = ts;

    let rowComplete = true;
    for (const k of NUM_FIELDS) {
      if (r[k] === null || r[k] === undefined) {
        missing[k]++;
        rowComplete = false;
      }
    }
    if (rowComplete) completeRows++;
  }

  return {
    rowCount: rows.length,
    deviceCount: devices.size,
    minTime: Number.isFinite(minTs) ? new Date(minTs).toISOString() : null,
    maxTime: Number.isFinite(maxTs) ? new Date(maxTs).toISOString() : null,
    missing,
    completeRows,
  };
}

function escapeCsvCell(val) {
  if (val === null || val === undefined) return '';
  const str = String(val);
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatDataset(rows, format = 'csv', meta = {}) {
  if (format === 'jsonl') {
    return rows.map((r) => JSON.stringify(r)).join('\n');
  }

  if (format === 'json') {
    const columns = rows.length ? Object.keys(rows[0]) : [];
    return JSON.stringify(
      {
        exported_at: new Date().toISOString(),
        row_count: rows.length,
        columns,
        ...meta,
        records: rows,
      },
      null,
      2
    );
  }

  // CSV
  if (!rows.length) return '';
  const headers = Object.keys(rows[0]);
  const lines = [headers.join(',')];
  for (const row of rows) {
    lines.push(headers.map((h) => escapeCsvCell(row[h])).join(','));
  }
  return lines.join('\n');
}
