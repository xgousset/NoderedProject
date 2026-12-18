import { performance } from 'node:perf_hooks';

function parseArgs(argv) {
  const opts = {
    url: 'http://localhost:1880',
    total: 500,
    concurrency: 50,
    devices: 5,
    prefix: 'stress-cli',
    mode: 'all', // all | partial | temp_only
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === '--url' && next) { opts.url = next; i++; }
    else if (arg === '--total' && next) { opts.total = Number(next); i++; }
    else if (arg === '--concurrency' && next) { opts.concurrency = Number(next); i++; }
    else if (arg === '--devices' && next) { opts.devices = Number(next); i++; }
    else if (arg === '--prefix' && next) { opts.prefix = next; i++; }
    else if (arg === '--mode' && next) { opts.mode = next; i++; }
    else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: node simulator/stress-test.mjs [options]
  --url <baseUrl>         Default: http://localhost:1880
  --total <count>         Total POST requests (default: 500)
  --concurrency <workers> Parallel workers (default: 50)
  --devices <poolSize>    Unique device_id pool size (default: 5)
  --prefix <name>         Device ID prefix (default: stress-cli)
  --mode <all|partial|temp_only>  Payload mode (default: all)`);
      process.exit(0);
    }
  }
  return opts;
}

function buildPayload(idx, opts) {
  const pool = Math.max(1, opts.devices);
  const slot = (idx % pool) + 1;
  const device_id = pool === 1 ? opts.prefix : `${opts.prefix}-${String(slot).padStart(2, '0')}`;
  const payload = { device_id, timestamp: new Date().toISOString() };
  const temp = Number((19 + Math.random() * 7).toFixed(1));
  const hum = Number((38 + Math.random() * 26).toFixed(1));
  const co2 = Math.round(420 + Math.random() * 900);

  if (opts.mode === 'all') {
    payload.temperature = temp;
    payload.humidity = hum;
    payload.co2 = co2;
  } else if (opts.mode === 'temp_only') {
    payload.temperature = temp;
  } else {
    const mask = (idx % 6) + 1;
    if (mask & 1) payload.temperature = temp;
    if (mask & 2) payload.humidity = hum;
    if (mask & 4) payload.co2 = co2;
  }
  return payload;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.max(0, Math.min(sorted.length - 1, idx))];
}

const opts = parseArgs(process.argv.slice(2));
const base = opts.url.replace(/\/+$/, '');
const latencies = [];
const statusCounts = {};
let okCount = 0;
let failCount = 0;
let nextIdx = 0;
let lastDeviceId = opts.prefix;

console.log(`Stress test -> ${base}/api/sensors/data`);
console.log(`total=${opts.total} concurrency=${opts.concurrency} devices=${opts.devices} mode=${opts.mode}`);

const tStart = performance.now();

async function worker() {
  while (true) {
    const idx = nextIdx++;
    if (idx >= opts.total) break;

    const payload = buildPayload(idx, opts);
    lastDeviceId = payload.device_id;

    const t0 = performance.now();
    try {
      const res = await fetch(`${base}/api/sensors/data`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      await res.text();
      const dt = performance.now() - t0;
      latencies.push(dt);
      const key = `HTTP ${res.status}`;
      statusCounts[key] = (statusCounts[key] || 0) + 1;
      if (res.ok) okCount++;
      else failCount++;
    } catch (err) {
      const dt = performance.now() - t0;
      latencies.push(dt);
      const key = err?.cause?.code || err?.message || 'ERR';
      statusCounts[key] = (statusCounts[key] || 0) + 1;
      failCount++;
    }
  }
}

await Promise.all(
  Array.from({ length: Math.min(opts.concurrency, opts.total) }, () => worker())
);

const elapsedMs = performance.now() - tStart;
const sorted = [...latencies].sort((a, b) => a - b);
const mean = sorted.reduce((a, b) => a + b, 0) / (sorted.length || 1);

console.log('\n--- Burst Results ---');
console.log(`Elapsed:     ${(elapsedMs / 1000).toFixed(2)} s`);
console.log(`Throughput:  ${(opts.total / (elapsedMs / 1000)).toFixed(1)} req/s`);
console.log(`Success:     ${okCount}/${opts.total} (${failCount} failed)`);
console.log(`Statuses:    ${JSON.stringify(statusCounts)}`);
console.log(`Min:         ${(sorted[0] || 0).toFixed(2)} ms`);
console.log(`Mean:        ${mean.toFixed(2)} ms`);
console.log(`p50:         ${percentile(sorted, 50).toFixed(2)} ms`);
console.log(`p90:         ${percentile(sorted, 90).toFixed(2)} ms`);
console.log(`p95:         ${percentile(sorted, 95).toFixed(2)} ms`);
console.log(`p99:         ${percentile(sorted, 99).toFixed(2)} ms`);
console.log(`Max:         ${(sorted[sorted.length - 1] || 0).toFixed(2)} ms`);

// Post-burst read latency check
console.log('\n--- Post-Burst Read Latency ---');
for (const path of [
  '/api/devices/latest',
  `/api/devices/${encodeURIComponent(lastDeviceId)}/latest`,
  `/api/devices/${encodeURIComponent(lastDeviceId)}/history?range=1h&limit=50`,
]) {
  const t0 = performance.now();
  try {
    const res = await fetch(`${base}${path}`);
    await res.text();
    console.log(`${path} -> HTTP ${res.status} (${(performance.now() - t0).toFixed(2)} ms)`);
  } catch (err) {
    console.log(`${path} -> ERROR ${err.message} (${(performance.now() - t0).toFixed(2)} ms)`);
  }
}
