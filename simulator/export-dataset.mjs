import fs from 'node:fs';
import {
  buildTrainingRows,
  computeDatasetStats,
  formatDataset,
} from '../dashboard/src/utils/datasetExport.js';

function parseArgs(argv) {
  const opts = {
    source: 'influxdb', // 'influxdb' | 'api'
    influxUrl: 'http://localhost:8086',
    influxDb: 'lab',
    apiUrl: 'http://localhost:1880',
    range: '', // optional for influxdb (empty = entire DB), defaults to 24h for api
    format: 'csv', // 'csv' | 'jsonl' | 'json'
    missing: 'keep', // 'keep' | 'forward_fill' | 'drop_incomplete'
    timeFeatures: true,
    deltas: false,
    out: 'sensor-dataset.csv',
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--source' && next) { opts.source = next; i++; }
    else if (arg === '--influx-url' && next) { opts.influxUrl = next; i++; }
    else if (arg === '--db' && next) { opts.influxDb = next; i++; }
    else if (arg === '--api-url' && next) { opts.apiUrl = next; i++; }
    else if (arg === '--range' && next) { opts.range = next; i++; }
    else if (arg === '--format' && next) { opts.format = next; i++; }
    else if (arg === '--missing' && next) { opts.missing = next; i++; }
    else if (arg === '--no-time-features') { opts.timeFeatures = false; }
    else if (arg === '--deltas') { opts.deltas = true; }
    else if (arg === '--out' && next) { opts.out = next; i++; }
    else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node simulator/export-dataset.mjs [options]
  --source <influxdb|api>   Data source (default: influxdb — full DB export)
  --influx-url <url>        InfluxDB URL (default: http://localhost:8086)
  --db <name>               InfluxDB database (default: lab)
  --api-url <url>           Node-RED API URL (default: http://localhost:1880)
  --range <window>          Lookback window e.g. 24h, 7d (empty = all InfluxDB data)
  --format <csv|jsonl|json> Output format (default: csv)
  --missing <keep|forward_fill|drop_incomplete>  Missing sensor strategy (default: keep)
  --no-time-features        Omit derived unix/hour/cyclical features
  --deltas                  Include per-device dt_sec and delta columns
  --out <path>              Output file path (default: sensor-dataset.csv)`);
      process.exit(0);
    }
  }
  return opts;
}

async function fetchFromInflux(opts) {
  const base = opts.influxUrl.replace(/\/+$/, '');
  const batchSize = 5000;
  let offset = 0;
  const byDevice = {};
  const whereClause = opts.range ? `WHERE time >= now() - ${opts.range}` : '';

  while (true) {
    const q = `SELECT "device", "source", "temperature", "humidity", "co2" FROM "sensor_metrics" ${whereClause} ORDER BY time ASC LIMIT ${batchSize} OFFSET ${offset}`;
    const url = `${base}/query?db=${encodeURIComponent(opts.influxDb)}&q=${encodeURIComponent(q)}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`InfluxDB HTTP ${res.status}: ${await res.text()}`);
    const json = await res.json();
    const series = json?.results?.[0]?.series?.[0];
    if (!series || !series.values?.length) break;

    const cols = series.columns;
    const idxTime = cols.indexOf('time');
    const idxDevice = cols.indexOf('device');
    const idxSource = cols.indexOf('source');
    const idxTemp = cols.indexOf('temperature');
    const idxHum = cols.indexOf('humidity');
    const idxCo2 = cols.indexOf('co2');

    for (const row of series.values) {
      const deviceId = row[idxDevice] || 'unknown';
      if (!byDevice[deviceId]) byDevice[deviceId] = [];
      byDevice[deviceId].push({
        time: row[idxTime],
        source: row[idxSource] ?? null,
        temperature: row[idxTemp] ?? null,
        humidity: row[idxHum] ?? null,
        co2: row[idxCo2] ?? null,
      });
    }

    if (series.values.length < batchSize) break;
    offset += batchSize;
  }

  return byDevice;
}

async function fetchFromApi(opts) {
  const base = opts.apiUrl.replace(/\/+$/, '');
  const latestRes = await fetch(`${base}/api/devices/latest`);
  if (!latestRes.ok) throw new Error(`GET /api/devices/latest failed: ${latestRes.status}`);
  const latest = await latestRes.json();
  const ids = (latest.devices || []).map((d) => d.device_id).filter(Boolean);

  const range = opts.range || '24h';
  const byDevice = {};
  for (const id of ids) {
    const res = await fetch(
      `${base}/api/devices/${encodeURIComponent(id)}/history?range=${encodeURIComponent(range)}&limit=1000`
    );
    if (!res.ok) throw new Error(`History for ${id} failed: ${res.status}`);
    const data = await res.json();
    byDevice[id] = data.readings || [];
  }
  return byDevice;
}

const opts = parseArgs(process.argv.slice(2));
const rawByDevice =
  opts.source === 'api' ? await fetchFromApi(opts) : await fetchFromInflux(opts);

const rows = buildTrainingRows(rawByDevice, {
  sortOrder: 'asc',
  missingStrategy: opts.missing,
  includeTimeFeatures: opts.timeFeatures,
  includeDeltas: opts.deltas,
});

const stats = computeDatasetStats(rows);
const output = formatDataset(rows, opts.format, {
  source: opts.source,
  missing_strategy: opts.missing,
});

fs.writeFileSync(opts.out, output, 'utf8');
console.log(`Exported ${stats.rowCount} rows across ${stats.deviceCount} devices -> ${opts.out}`);
console.log(`Complete rows (all 3 sensors): ${stats.completeRows}`);
console.log(`Missing counts: temp=${stats.missing.temperature}, humidity=${stats.missing.humidity}, co2=${stats.missing.co2}`);
if (stats.minTime && stats.maxTime) {
  console.log(`Time span: ${stats.minTime} -> ${stats.maxTime}`);
}
