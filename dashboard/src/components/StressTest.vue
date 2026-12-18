<script setup>
import { computed, onUnmounted, reactive, ref } from 'vue';
import { postSensorReadingTimed, timedGet } from '../api/sensorsApi';

const props = defineProps({
  apiBase: { type: String, required: true },
});

const emit = defineEmits(['completed']);

const cfg = reactive({
  totalRequests: 200,
  concurrency: 6,
  devicePrefix: 'stress-dev',
  devicePoolSize: 5,
  payloadMode: 'all', // 'all' | 'partial' | 'temp_only'
  verifyReads: true,
});

const running = ref(false);
const startedAt = ref(0);
const finishedAt = ref(0);
const liveElapsedMs = ref(0);
const samples = ref([]);
const readProbes = ref(null);
const statusCounts = ref({});

let abortController = null;
let ticker = null;

function buildPayload(index) {
  const pool = Math.max(1, Number(cfg.devicePoolSize) || 1);
  const slot = (index % pool) + 1;
  const deviceId =
    pool === 1
      ? cfg.devicePrefix.trim() || 'stress-dev'
      : `${cfg.devicePrefix.trim() || 'stress-dev'}-${String(slot).padStart(2, '0')}`;

  const payload = {
    device_id: deviceId,
    timestamp: new Date().toISOString(),
  };

  const temp = Number((19 + Math.random() * 7).toFixed(1));
  const hum = Number((38 + Math.random() * 26).toFixed(1));
  const co2 = Math.round(420 + Math.random() * 900);

  if (cfg.payloadMode === 'all') {
    payload.temperature = temp;
    payload.humidity = hum;
    payload.co2 = co2;
  } else if (cfg.payloadMode === 'temp_only') {
    payload.temperature = temp;
  } else {
    // partial: pick 1 or 2 sensors deterministically + randomly so all shapes occur
    const mask = (index % 6) + 1; // 1..6 (excludes 0 and 7)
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

const summary = computed(() => {
  const list = samples.value;
  const totalTarget = Math.max(1, Number(cfg.totalRequests) || 1);
  const completed = list.length;
  const okList = list.filter((s) => s.ok);
  const failList = list.filter((s) => !s.ok);

  const elapsedMs = running.value
    ? Math.max(1, liveElapsedMs.value)
    : Math.max(1, finishedAt.value - startedAt.value);

  const latencies = list.map((s) => s.latencyMs).sort((a, b) => a - b);
  const sum = latencies.reduce((a, b) => a + b, 0);

  return {
    totalTarget,
    completed,
    progressPct: Math.min(100, Math.round((completed / totalTarget) * 100)),
    okCount: okList.length,
    failCount: failList.length,
    successRate: completed ? ((okList.length / completed) * 100).toFixed(1) : '0.0',
    elapsedSec: (elapsedMs / 1000).toFixed(2),
    throughput: completed ? (completed / (elapsedMs / 1000)).toFixed(1) : '0.0',
    min: latencies.length ? latencies[0] : 0,
    mean: latencies.length ? sum / latencies.length : 0,
    p50: percentile(latencies, 50),
    p90: percentile(latencies, 90),
    p95: percentile(latencies, 95),
    p99: percentile(latencies, 99),
    max: latencies.length ? latencies[latencies.length - 1] : 0,
  };
});

const histogramBuckets = computed(() => {
  const list = samples.value;
  if (!list.length) return [];
  const vals = list.map((s) => s.latencyMs);
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const numBuckets = 10;

  if (max - min < 0.5) {
    return [
      {
        label: `${min.toFixed(1)} ms`,
        count: vals.length,
        pct: 100,
      },
    ];
  }

  const width = (max - min) / numBuckets;
  const counts = new Array(numBuckets).fill(0);
  for (const v of vals) {
    let b = Math.floor((v - min) / width);
    if (b >= numBuckets) b = numBuckets - 1;
    counts[b]++;
  }
  const maxCount = Math.max(...counts, 1);

  return counts.map((count, i) => {
    const lo = min + i * width;
    const hi = lo + width;
    return {
      label: `${lo.toFixed(0)}–${hi.toFixed(0)} ms`,
      count,
      barPct: Math.round((count / maxCount) * 100),
      sharePct: ((count / vals.length) * 100).toFixed(1),
    };
  });
});

// Latency sparkline SVG geometry
const W = 720;
const H = 190;
const PAD = { top: 14, right: 14, bottom: 24, left: 48 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

const timelineGeom = computed(() => {
  const list = samples.value;
  if (!list.length) return { points: [], maxY: 100, p50Y: 0, p95Y: 0 };
  const maxY = Math.max(...list.map((s) => s.latencyMs), 10) * 1.1;
  const denom = Math.max(1, list.length - 1);

  const toY = (v) => PAD.top + PLOT_H - (v / maxY) * PLOT_H;
  const points = list.map((s, idx) => ({
    x: list.length === 1 ? PAD.left + PLOT_W / 2 : PAD.left + (idx / denom) * PLOT_W,
    y: toY(s.latencyMs),
    ok: s.ok,
    latencyMs: s.latencyMs,
  }));

  return {
    points,
    maxY,
    p50Y: toY(summary.value.p50),
    p95Y: toY(summary.value.p95),
  };
});

const timelinePath = computed(() => {
  const pts = timelineGeom.value.points;
  if (!pts.length) return '';
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
});

const recentErrors = computed(() =>
  samples.value.filter((s) => !s.ok && !s.aborted).slice(0, 25)
);

async function runBurst() {
  if (running.value) return;

  const total = Math.max(1, Math.min(10000, Number(cfg.totalRequests) || 100));
  const conc = Math.max(1, Math.min(200, Number(cfg.concurrency) || 6));

  cfg.totalRequests = total;
  cfg.concurrency = conc;

  samples.value = [];
  statusCounts.value = {};
  readProbes.value = null;
  running.value = true;
  startedAt.value = performance.now();
  finishedAt.value = startedAt.value;
  liveElapsedMs.value = 0;

  abortController = new AbortController();
  ticker = setInterval(() => {
    liveElapsedMs.value = performance.now() - startedAt.value;
  }, 80);

  let nextIdx = 0;
  let lastDeviceId = cfg.devicePrefix.trim() || 'stress-dev';

  async function worker() {
    while (!abortController.signal.aborted) {
      const idx = nextIdx++;
      if (idx >= total) break;

      const payload = buildPayload(idx);
      lastDeviceId = payload.device_id;

      const res = await postSensorReadingTimed(
        payload,
        props.apiBase,
        abortController.signal
      );

      if (res.aborted) break;

      samples.value.push({
        index: idx,
        deviceId: payload.device_id,
        ...res,
      });

      const key = res.status ? `HTTP ${res.status}` : 'Network Error';
      statusCounts.value[key] = (statusCounts.value[key] || 0) + 1;
    }
  }

  const workers = Array.from({ length: Math.min(conc, total) }, () => worker());
  await Promise.all(workers);

  finishedAt.value = performance.now();
  liveElapsedMs.value = finishedAt.value - startedAt.value;
  clearInterval(ticker);
  ticker = null;
  running.value = false;

  if (cfg.verifyReads && !abortController.signal.aborted) {
    const [allLatest, oneLatest, oneHistory] = await Promise.all([
      timedGet('/api/devices/latest', props.apiBase),
      timedGet(`/api/devices/${encodeURIComponent(lastDeviceId)}/latest`, props.apiBase),
      timedGet(
        `/api/devices/${encodeURIComponent(lastDeviceId)}/history?range=1h&limit=50`,
        props.apiBase
      ),
    ]);
    readProbes.value = {
      deviceId: lastDeviceId,
      allLatest,
      oneLatest,
      oneHistory,
    };
  }

  emit('completed');
}

function stopBurst() {
  if (abortController) {
    abortController.abort();
  }
}

function formatMs(val) {
  return Number(val || 0).toFixed(1);
}

onUnmounted(() => {
  stopBurst();
  if (ticker) clearInterval(ticker);
});
</script>

<template>
  <div class="stress-wrap">
    <!-- Config Bar -->
    <section class="panel">
      <div class="panel-head">
        <div>
          <h2>Burst Load &amp; Latency Test</h2>
          <p class="sub">
            Fires concurrent <span class="mono">POST {{ apiBase }}/api/sensors/data</span> requests and measures client round-trip latency.
          </p>
        </div>
        <div class="run-actions">
          <button v-if="!running" class="btn btn-primary" @click="runBurst">
            Run Burst ({{ cfg.totalRequests }} reqs)
          </button>
          <button v-else class="btn btn-danger" @click="stopBurst">
            Stop Test
          </button>
        </div>
      </div>

      <div class="config-grid">
        <label class="field">
          <span>Total Requests</span>
          <div class="preset-input">
            <input
              v-model.number="cfg.totalRequests"
              type="number"
              min="1"
              max="10000"
              class="input mono"
              :disabled="running"
            />
            <div class="quick-btns">
              <button
                v-for="n in [50, 200, 500, 1000]"
                :key="n"
                type="button"
                class="btn btn-sm"
                :disabled="running"
                @click="cfg.totalRequests = n"
              >
                {{ n }}
              </button>
            </div>
          </div>
        </label>

        <label class="field">
          <span>Concurrency (workers)</span>
          <div class="preset-input">
            <input
              v-model.number="cfg.concurrency"
              type="number"
              min="1"
              max="200"
              class="input mono"
              :disabled="running"
            />
            <div class="quick-btns">
              <button
                v-for="c in [1, 6, 12, 24, 50]"
                :key="c"
                type="button"
                class="btn btn-sm"
                :disabled="running"
                @click="cfg.concurrency = c"
              >
                {{ c }}
              </button>
            </div>
          </div>
        </label>

        <label class="field">
          <span>Device Prefix</span>
          <input
            v-model="cfg.devicePrefix"
            class="input mono"
            placeholder="stress-dev"
            :disabled="running"
          />
        </label>

        <label class="field">
          <span>Device Pool Size</span>
          <select v-model.number="cfg.devicePoolSize" class="select mono" :disabled="running">
            <option :value="1">1 device (single-row contention)</option>
            <option :value="5">5 devices</option>
            <option :value="10">10 devices</option>
            <option :value="25">25 devices</option>
          </select>
        </label>

        <label class="field">
          <span>Sensor Payload Mode</span>
          <select v-model="cfg.payloadMode" class="select" :disabled="running">
            <option value="all">All 3 sensors (temp, humidity, co2)</option>
            <option value="partial">Mixed partial sensors (1–2 fields)</option>
            <option value="temp_only">Temperature only</option>
          </select>
        </label>

        <label class="field check-row">
          <input v-model="cfg.verifyReads" type="checkbox" :disabled="running" />
          <span>Probe PostgreSQL &amp; InfluxDB read latency after burst</span>
        </label>
      </div>

      <p class="browser-note">
        Note: Browsers cap HTTP/1.1 connections per origin at ~6 sockets (higher concurrency queues inside the browser). For unthrottled 50–200 socket bursts, run
        <code class="mono">node simulator/stress-test.mjs --total {{ cfg.totalRequests }} --concurrency {{ cfg.concurrency }}</code>.
      </p>
    </section>

    <!-- Progress & Summary -->
    <section v-if="samples.length || running" class="panel">
      <div class="progress-row">
        <div class="progress-track">
          <div class="progress-fill" :style="{ width: `${summary.progressPct}%` }"></div>
        </div>
        <span class="mono progress-label">
          {{ summary.completed }} / {{ summary.totalTarget }} ({{ summary.progressPct }}%)
        </span>
      </div>

      <div class="metrics-strip">
        <div class="stat-box">
          <span class="stat-label">Throughput</span>
          <span class="stat-val mono">{{ summary.throughput }} <small>req/s</small></span>
        </div>
        <div class="stat-box">
          <span class="stat-label">Elapsed</span>
          <span class="stat-val mono">{{ summary.elapsedSec }} <small>s</small></span>
        </div>
        <div class="stat-box">
          <span class="stat-label">Success Rate</span>
          <span class="stat-val mono" :class="summary.failCount ? 'warn-text' : 'ok-text'">
            {{ summary.successRate }}%
          </span>
          <span class="stat-sub mono">{{ summary.okCount }} ok · {{ summary.failCount }} err</span>
        </div>
        <div class="stat-box">
          <span class="stat-label">Min / Mean</span>
          <span class="stat-val mono">
            {{ formatMs(summary.min) }} / {{ formatMs(summary.mean) }} <small>ms</small>
          </span>
        </div>
        <div class="stat-box">
          <span class="stat-label">p50 (Median)</span>
          <span class="stat-val mono">{{ formatMs(summary.p50) }} <small>ms</small></span>
        </div>
        <div class="stat-box">
          <span class="stat-label">p95 / p99</span>
          <span class="stat-val mono">
            {{ formatMs(summary.p95) }} / {{ formatMs(summary.p99) }} <small>ms</small>
          </span>
        </div>
        <div class="stat-box">
          <span class="stat-label">Max</span>
          <span class="stat-val mono">{{ formatMs(summary.max) }} <small>ms</small></span>
        </div>
      </div>

      <!-- Charts Row -->
      <div class="charts-grid">
        <!-- Request Latency Timeline -->
        <div class="sub-card">
          <div class="sub-head">
            <h3>Latency per Request (ms)</h3>
            <span class="mono legend">
              <span>--- p50 ({{ formatMs(summary.p50) }} ms)</span>
              <span style="color: var(--temp)">--- p95 ({{ formatMs(summary.p95) }} ms)</span>
            </span>
          </div>
          <svg :viewBox="`0 0 ${W} ${H}`" preserveAspectRatio="none" class="timeline-svg">
            <line :x1="PAD.left" :x2="W - PAD.right" :y1="PAD.top" :y2="PAD.top" stroke="#e8e5dc" />
            <line
              :x1="PAD.left"
              :x2="W - PAD.right"
              :y1="PAD.top + PLOT_H / 2"
              :y2="PAD.top + PLOT_H / 2"
              stroke="#e8e5dc"
            />
            <line
              :x1="PAD.left"
              :x2="W - PAD.right"
              :y1="PAD.top + PLOT_H"
              :y2="PAD.top + PLOT_H"
              stroke="#d2cdc1"
            />
            <text :x="PAD.left - 6" :y="PAD.top + 4" text-anchor="end" class="ax mono">
              {{ timelineGeom.maxY.toFixed(0) }}
            </text>
            <text
              :x="PAD.left - 6"
              :y="PAD.top + PLOT_H / 2 + 4"
              text-anchor="end"
              class="ax mono"
            >
              {{ (timelineGeom.maxY / 2).toFixed(0) }}
            </text>
            <text :x="PAD.left - 6" :y="PAD.top + PLOT_H" text-anchor="end" class="ax mono">
              0
            </text>

            <line
              :x1="PAD.left"
              :x2="W - PAD.right"
              :y1="timelineGeom.p50Y"
              :y2="timelineGeom.p50Y"
              stroke="#5c5952"
              stroke-dasharray="4 3"
            />
            <line
              :x1="PAD.left"
              :x2="W - PAD.right"
              :y1="timelineGeom.p95Y"
              :y2="timelineGeom.p95Y"
              stroke="#c2410c"
              stroke-dasharray="4 3"
            />

            <path
              v-if="timelinePath"
              :d="timelinePath"
              fill="none"
              stroke="#1d4ed8"
              stroke-width="1.4"
            />
            <circle
              v-for="(pt, i) in timelineGeom.points"
              :key="i"
              :cx="pt.x"
              :cy="pt.y"
              :r="timelineGeom.points.length <= 150 ? 2.2 : 1.3"
              :fill="pt.ok ? '#1d4ed8' : '#b91c1c'"
            />

            <text :x="PAD.left" :y="H - 6" class="ax mono">#1</text>
            <text :x="W - PAD.right" :y="H - 6" text-anchor="end" class="ax mono">
              #{{ samples.length }}
            </text>
          </svg>
        </div>

        <!-- Latency Distribution Histogram -->
        <div class="sub-card">
          <div class="sub-head">
            <h3>Latency Distribution</h3>
            <span class="mono legend">{{ Object.entries(statusCounts).map(([k, v]) => `${k}: ${v}`).join(' · ') }}</span>
          </div>
          <div class="hist-list">
            <div v-for="(b, idx) in histogramBuckets" :key="idx" class="hist-row">
              <span class="hist-label mono">{{ b.label }}</span>
              <div class="hist-track">
                <div class="hist-bar" :style="{ width: `${b.barPct}%` }"></div>
              </div>
              <span class="hist-count mono">{{ b.count }} ({{ b.sharePct }}%)</span>
            </div>
          </div>
        </div>
      </div>

      <!-- Post-Burst Query Latency -->
      <div v-if="readProbes" class="sub-card read-probes">
        <div class="sub-head">
          <h3>Post-Burst Read Latency</h3>
          <span class="mono legend">Probed for {{ readProbes.deviceId }}</span>
        </div>
        <div class="probe-grid">
          <div class="probe-item">
            <span class="mono probe-path">GET /api/devices/latest (PostgreSQL)</span>
            <span class="mono probe-ms">
              {{ formatMs(readProbes.allLatest.latencyMs) }} ms ·
              HTTP {{ readProbes.allLatest.status || 'ERR' }}
              <template v-if="readProbes.allLatest.data">
                ({{ readProbes.allLatest.data.count }} devices)
              </template>
            </span>
          </div>
          <div class="probe-item">
            <span class="mono probe-path">GET /api/devices/:id/latest (PostgreSQL)</span>
            <span class="mono probe-ms">
              {{ formatMs(readProbes.oneLatest.latencyMs) }} ms ·
              HTTP {{ readProbes.oneLatest.status || 'ERR' }}
            </span>
          </div>
          <div class="probe-item">
            <span class="mono probe-path">GET /api/devices/:id/history?range=1h&amp;limit=50 (InfluxDB)</span>
            <span class="mono probe-ms">
              {{ formatMs(readProbes.oneHistory.latencyMs) }} ms ·
              HTTP {{ readProbes.oneHistory.status || 'ERR' }}
              <template v-if="readProbes.oneHistory.data">
                ({{ readProbes.oneHistory.data.count }} pts)
              </template>
            </span>
          </div>
        </div>
      </div>

      <!-- Errors if any -->
      <div v-if="recentErrors.length" class="sub-card errors-card">
        <div class="sub-head">
          <h3>Failed Requests (first {{ recentErrors.length }})</h3>
        </div>
        <div class="err-list mono">
          <div v-for="err in recentErrors" :key="err.index" class="err-line">
            #{{ err.index + 1 }} [{{ err.deviceId }}] → {{ err.error }} ({{ formatMs(err.latencyMs) }} ms)
          </div>
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped>
.stress-wrap {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 16px 18px;
}

.panel-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border);
  margin-bottom: 14px;
}

.panel-head h2 {
  margin: 0;
  font-size: 16px;
}

.sub {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: var(--text-muted);
}

.config-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px 16px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.preset-input {
  display: flex;
  gap: 6px;
  align-items: center;
}

.preset-input .input {
  width: 90px;
}

.quick-btns {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.check-row {
  flex-direction: row;
  align-items: center;
  align-self: end;
  padding-bottom: 6px;
  gap: 8px;
  color: var(--text);
  cursor: pointer;
}

.browser-note {
  margin: 12px 0 0;
  padding: 8px 10px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--text-muted);
}

.browser-note code {
  background: var(--surface);
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: 3px;
  color: var(--text);
}

.progress-row {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.progress-track {
  flex: 1;
  height: 8px;
  background: var(--bg-recessed);
  border-radius: 99px;
  overflow: hidden;
  border: 1px solid var(--border);
}

.progress-fill {
  height: 100%;
  background: #1c1b18;
  transition: width 0.08s linear;
}

.progress-label {
  font-size: 12px;
  color: var(--text-muted);
  min-width: 130px;
  text-align: right;
}

.metrics-strip {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 14px;
}

.stat-box {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stat-label {
  font-size: 11px;
  color: var(--text-muted);
}

.stat-val {
  font-size: 16px;
  font-weight: 700;
}

.stat-val small {
  font-size: 11px;
  font-weight: 400;
  color: var(--text-muted);
}

.stat-sub {
  font-size: 11px;
  color: var(--text-dim);
}

.ok-text {
  color: var(--ok);
}

.warn-text {
  color: var(--danger);
}

.charts-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 14px;
}

.sub-card {
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
  background: var(--surface);
}

.sub-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.sub-head h3 {
  margin: 0;
  font-size: 13.5px;
}

.legend {
  display: flex;
  gap: 10px;
  font-size: 11.5px;
  color: var(--text-muted);
}

.timeline-svg {
  width: 100%;
  height: 190px;
  display: block;
}

.ax {
  fill: var(--text-dim);
  font-size: 10.5px;
}

.hist-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.hist-row {
  display: grid;
  grid-template-columns: 90px 1fr 90px;
  align-items: center;
  gap: 8px;
  font-size: 11.5px;
}

.hist-label {
  color: var(--text-muted);
  text-align: right;
}

.hist-track {
  height: 10px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 2px;
  overflow: hidden;
}

.hist-bar {
  height: 100%;
  background: #1d4ed8;
}

.hist-count {
  color: var(--text);
}

.read-probes {
  margin-top: 14px;
}

.probe-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.probe-item {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.probe-path {
  font-size: 11.5px;
  color: var(--text-muted);
}

.probe-ms {
  font-size: 13px;
  font-weight: 600;
}

.errors-card {
  margin-top: 14px;
  border-color: #fecaca;
  background: #fef2f2;
}

.err-list {
  max-height: 140px;
  overflow-y: auto;
  font-size: 12px;
  color: #991b1b;
}

@media (max-width: 1080px) {
  .config-grid,
  .charts-grid,
  .probe-grid {
    grid-template-columns: 1fr;
  }
  .metrics-strip {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
