<script setup>
import { computed, onMounted, onUnmounted, ref, watch } from 'vue';
import {
  fetchAllDevices,
  fetchDeviceHistory,
  fetchDeviceLatest,
} from './api/sensorsApi';
import SensorChart from './components/SensorChart.vue';
import IngestModal from './components/IngestModal.vue';
import StressTest from './components/StressTest.vue';
import DatasetExport from './components/DatasetExport.vue';

const RANGE_PRESETS = ['30m', '6h', '24h', '7d'];
const LIMIT_OPTIONS = [50, 100, 250, 500, 1000];
const RANGE_REGEX = /^\d+[smhdw]$/;

const activeTab = ref('monitor'); // 'monitor' | 'stress'
const apiBase = ref('http://localhost:1880');
const searchQuery = ref('');
const deviceView = ref('list'); // 'list' | 'table'
const autoRefreshMs = ref(5000);
const showIngestModal = ref(false);

const devices = ref([]);
const totalCount = ref(0);
const devicesLoading = ref(false);
const devicesError = ref('');
const lastSyncedAt = ref(null);
const usingSampleData = ref(false);

const selectedDeviceId = ref('');
const selectedLatest = ref(null);
const historyReadings = ref([]);
const historyCount = ref(0);
const historyLoading = ref(false);
const historyError = ref('');
const rangeInput = ref('24h');
const limitInput = ref(100);

let pollTimer = null;

const rangeValid = computed(() => RANGE_REGEX.test(rangeInput.value.trim()));

const filteredDevices = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  if (!q) return devices.value;
  return devices.value.filter((d) =>
    String(d.device_id || '').toLowerCase().includes(q)
  );
});

const summaryStats = computed(() => {
  const list = devices.value;
  const avg = (key, decimals) => {
    const vals = list
      .map((d) => d[key])
      .filter((v) => typeof v === 'number' && !Number.isNaN(v));
    if (!vals.length) return '—';
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    return mean.toFixed(decimals);
  };
  return {
    count: totalCount.value || list.length,
    avgTemp: avg('temperature', 1),
    avgHumidity: avg('humidity', 1),
    avgCo2: avg('co2', 0),
  };
});

function formatNum(val, decimals = 1) {
  if (val === null || val === undefined || Number.isNaN(Number(val))) return '—';
  return Number(val).toFixed(decimals);
}

function formatTimestamp(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString([], {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function relativeTime(iso) {
  if (!iso) return '';
  const diffSec = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(diffSec)) return '';
  if (diffSec < 5) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}

function co2Badge(co2) {
  if (co2 === null || co2 === undefined || Number.isNaN(Number(co2))) {
    return null;
  }
  if (co2 < 800) return { label: 'OK', cls: 'tag-ok' };
  if (co2 <= 1200) return { label: 'Moderate', cls: 'tag-warn' };
  return { label: 'High CO₂', cls: 'tag-danger' };
}

function generateSampleData() {
  const now = Date.now();
  return [
    {
      device_id: 'sensor-01',
      temperature: 22.4,
      humidity: 51.0,
      co2: 640,
      updated_at: new Date(now - 5000).toISOString(),
    },
    {
      device_id: 'sensor-02',
      temperature: 19.8,
      humidity: 60.2,
      co2: 510,
      updated_at: new Date(now - 20000).toISOString(),
    },
    {
      device_id: 'sensor-air-quality',
      temperature: 23.7,
      humidity: null,
      co2: 538,
      updated_at: new Date(now - 12000).toISOString(),
    },
  ];
}

function generateSampleHistory(deviceId) {
  const base = devices.value.find((d) => d.device_id === deviceId) || {
    temperature: 21.5,
    humidity: 50,
    co2: 600,
  };
  const now = Date.now();
  return Array.from({ length: 24 }, (_, idx) => {
    const t = new Date(now - idx * 5 * 60 * 1000).toISOString();
    const wave = Math.sin(idx * 0.45);
    return {
      time: t,
      temperature:
        base.temperature !== null
          ? Number((base.temperature + wave * 0.8).toFixed(1))
          : null,
      humidity:
        base.humidity !== null
          ? Number((base.humidity - wave * 1.9).toFixed(1))
          : null,
      co2: base.co2 !== null ? Math.round(base.co2 + wave * 45) : null,
      source: idx % 4 === 0 ? 'http' : 'mqtt',
    };
  });
}

function enableSamplePreview() {
  usingSampleData.value = true;
  devicesError.value = '';
  historyError.value = '';
  const sample = generateSampleData();
  devices.value = sample;
  totalCount.value = sample.length;
  lastSyncedAt.value = new Date().toISOString();
  if (!selectedDeviceId.value && sample.length) {
    selectedDeviceId.value = sample[0].device_id;
  }
  if (selectedDeviceId.value) {
    selectedLatest.value =
      sample.find((d) => d.device_id === selectedDeviceId.value) || sample[0];
    const readings = generateSampleHistory(selectedDeviceId.value);
    historyReadings.value = readings;
    historyCount.value = readings.length;
  }
}

async function loadDevices() {
  if (usingSampleData.value) return;
  devicesLoading.value = true;
  devicesError.value = '';
  try {
    const data = await fetchAllDevices(apiBase.value);
    const list = Array.isArray(data?.devices) ? data.devices : [];
    devices.value = list;
    totalCount.value = typeof data?.count === 'number' ? data.count : list.length;
    lastSyncedAt.value = new Date().toISOString();

    if (list.length > 0 && !list.some((d) => d.device_id === selectedDeviceId.value)) {
      selectedDeviceId.value = list[0].device_id;
    } else if (selectedDeviceId.value) {
      const match = list.find((d) => d.device_id === selectedDeviceId.value);
      if (match) selectedLatest.value = match;
    }
  } catch (err) {
    devicesError.value = err.message || 'Unable to fetch /api/devices/latest';
  } finally {
    devicesLoading.value = false;
  }
}

async function loadDeviceDetails(deviceId) {
  if (!deviceId) return;
  if (usingSampleData.value) {
    selectedLatest.value =
      devices.value.find((d) => d.device_id === deviceId) || null;
    const readings = generateSampleHistory(deviceId);
    historyReadings.value = readings;
    historyCount.value = readings.length;
    return;
  }

  if (!rangeValid.value) {
    historyError.value = 'Range must match ^\\d+[smhdw]$ (e.g. 30m, 6h, 24h, 7d)';
    return;
  }

  historyLoading.value = true;
  historyError.value = '';
  try {
    const [latestRes, historyRes] = await Promise.all([
      fetchDeviceLatest(deviceId, apiBase.value).catch(() => null),
      fetchDeviceHistory(
        deviceId,
        { range: rangeInput.value.trim(), limit: limitInput.value },
        apiBase.value
      ),
    ]);

    if (latestRes) {
      selectedLatest.value = latestRes;
    }
    const readings = Array.isArray(historyRes?.readings) ? historyRes.readings : [];
    historyReadings.value = readings;
    historyCount.value =
      typeof historyRes?.count === 'number' ? historyRes.count : readings.length;
  } catch (err) {
    historyError.value = err.message || 'Unable to fetch device history';
  } finally {
    historyLoading.value = false;
  }
}

async function refreshAll() {
  usingSampleData.value = false;
  await loadDevices();
  if (selectedDeviceId.value) {
    await loadDeviceDetails(selectedDeviceId.value);
  }
}

function selectDevice(deviceId) {
  selectedDeviceId.value = deviceId;
}

function resetPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (autoRefreshMs.value > 0 && !usingSampleData.value && activeTab.value === 'monitor') {
    pollTimer = setInterval(async () => {
      await loadDevices();
      if (selectedDeviceId.value) {
        await loadDeviceDetails(selectedDeviceId.value);
      }
    }, autoRefreshMs.value);
  }
}

watch(selectedDeviceId, (id) => {
  if (id) loadDeviceDetails(id);
});

watch([rangeInput, limitInput], () => {
  if (selectedDeviceId.value && rangeValid.value) {
    loadDeviceDetails(selectedDeviceId.value);
  }
});

watch([autoRefreshMs, usingSampleData, activeTab], () => {
  resetPolling();
});

onMounted(async () => {
  await refreshAll();
  resetPolling();
});

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer);
});
</script>

<template>
  <div class="app-shell">
    <!-- Header -->
    <header class="topbar">
      <div class="brand-row">
        <div>
          <h1>Sensors data</h1>
          <p class="brand-sub">
            Dashboard
          </p>
        </div>

        <nav class="main-nav">
          <button
            class="nav-tab"
            :class="{ active: activeTab === 'monitor' }"
            @click="activeTab = 'monitor'"
          >
            Monitor
          </button>
          <button
            class="nav-tab"
            :class="{ active: activeTab === 'stress' }"
            @click="activeTab = 'stress'"
          >
            Stress Test
          </button>
          <button
            class="nav-tab"
            :class="{ active: activeTab === 'export' }"
            @click="activeTab = 'export'"
          >
            Export Dataset
          </button>
        </nav>
      </div>

      <div class="controls">
        <label class="control-group">
          <span class="control-label">Endpoint</span>
          <input
            v-model="apiBase"
            class="input mono base-input"
            placeholder="http://localhost:1880"
            @keyup.enter="refreshAll"
          />
        </label>

        <label v-if="activeTab === 'monitor'" class="control-group">
          <span class="control-label">Poll</span>
          <select v-model.number="autoRefreshMs" class="select">
            <option :value="0">Manual</option>
            <option :value="5000">5s</option>
            <option :value="10000">10s</option>
            <option :value="30000">30s</option>
          </select>
        </label>

        <button
          v-if="activeTab === 'monitor'"
          class="btn"
          :disabled="devicesLoading || historyLoading"
          @click="refreshAll"
        >
          {{ devicesLoading ? 'Syncing…' : 'Refresh' }}
        </button>

        <button class="btn btn-primary" @click="showIngestModal = true">
          + Send Reading
        </button>
      </div>
    </header>

    <!-- Stress Test View -->
    <main v-if="activeTab === 'stress'" class="stress-container">
      <StressTest :api-base="apiBase" @completed="refreshAll" />
    </main>

    <!-- Export Dataset View -->
    <main v-else-if="activeTab === 'export'" class="stress-container">
      <DatasetExport
        :api-base="apiBase"
        :devices="devices"
        :selected-device-id="selectedDeviceId"
      />
    </main>

    <!-- Monitor View -->
    <template v-else>
      <div v-if="usingSampleData" class="banner banner-info">
        <div>
          <strong>Sample Preview Mode</strong> — Showing simulated records. Start Node-RED on
          <span class="mono">{{ apiBase }}</span> and click <strong>Refresh</strong> for live data.
        </div>
        <button class="btn btn-sm" @click="refreshAll">Connect Live</button>
      </div>

      <div v-else-if="devicesError" class="banner banner-error">
        <div>
          <strong>Cannot reach {{ apiBase }}/api/devices/latest:</strong> {{ devicesError }}
        </div>
        <div class="banner-actions">
          <button class="btn btn-sm" @click="refreshAll">Retry</button>
          <button class="btn btn-sm" @click="enableSamplePreview">Load Sample Data</button>
        </div>
      </div>

      <!-- Compact Summary Strip -->
      <div class="summary-bar mono">
        <span><strong>{{ summaryStats.count }}</strong> devices</span>
        <span class="sep">·</span>
        <span>avg temp <strong style="color: var(--temp)">{{ summaryStats.avgTemp }} °C</strong></span>
        <span class="sep">·</span>
        <span>avg humidity <strong style="color: var(--humidity)">{{ summaryStats.avgHumidity }} %</strong></span>
        <span class="sep">·</span>
        <span>avg CO₂ <strong style="color: var(--co2)">{{ summaryStats.avgCo2 }} ppm</strong></span>
        <span class="sync-note">
          {{ lastSyncedAt ? `synced ${relativeTime(lastSyncedAt)}` : 'not synced' }}
        </span>
      </div>

      <main class="workspace">
        <!-- Left Column: PostgreSQL Devices -->
        <section class="panel">
          <div class="panel-header">
            <div>
              <h2>Devices</h2>
              <p class="panel-sub mono">GET /api/devices/latest</p>
            </div>

            <div class="segmented">
              <button :class="{ active: deviceView === 'list' }" @click="deviceView = 'list'">
                Rows
              </button>
              <button :class="{ active: deviceView === 'table' }" @click="deviceView = 'table'">
                Table
              </button>
            </div>
          </div>

          <div class="search-row">
            <input
              v-model="searchQuery"
              class="input search-input"
              placeholder="Filter by device_id…"
            />
          </div>

          <div v-if="devicesLoading && !devices.length" class="empty-state">
            Loading devices from PostgreSQL…
          </div>
          <div v-else-if="!filteredDevices.length" class="empty-state">
            {{ devices.length ? 'No matching devices.' : 'No devices in database yet.' }}
          </div>

          <!-- Compact Rows View -->
          <div v-else-if="deviceView === 'list'" class="device-list">
            <article
              v-for="dev in filteredDevices"
              :key="dev.device_id"
              class="device-row"
              :class="{ selected: dev.device_id === selectedDeviceId }"
              @click="selectDevice(dev.device_id)"
            >
              <div class="row-top">
                <span class="device-id mono">{{ dev.device_id }}</span>
                <div class="row-right">
                  <span v-if="co2Badge(dev.co2)" class="tag" :class="co2Badge(dev.co2).cls">
                    {{ co2Badge(dev.co2).label }}
                  </span>
                  <span class="age mono">{{ relativeTime(dev.updated_at) }}</span>
                </div>
              </div>

              <div class="row-vals mono">
                <span>
                  <em class="k">T</em>
                  <strong style="color: var(--temp)">{{ formatNum(dev.temperature, 1) }}</strong>°C
                </span>
                <span>
                  <em class="k">H</em>
                  <strong style="color: var(--humidity)">{{ formatNum(dev.humidity, 1) }}</strong>%
                </span>
                <span>
                  <em class="k">CO₂</em>
                  <strong style="color: var(--co2)">{{ formatNum(dev.co2, 0) }}</strong>ppm
                </span>
              </div>
            </article>
          </div>

          <!-- Compact Table View -->
          <div v-else class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>device_id</th>
                  <th>Temp</th>
                  <th>Hum</th>
                  <th>CO₂</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="dev in filteredDevices"
                  :key="dev.device_id"
                  :class="{ selected: dev.device_id === selectedDeviceId }"
                  @click="selectDevice(dev.device_id)"
                >
                  <td class="mono strong">{{ dev.device_id }}</td>
                  <td class="mono">{{ formatNum(dev.temperature, 1) }}°C</td>
                  <td class="mono">{{ formatNum(dev.humidity, 1) }}%</td>
                  <td class="mono">{{ formatNum(dev.co2, 0) }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <!-- Right Column: Single Device & History -->
        <section class="panel detail-panel">
          <div class="panel-header">
            <div>
              <h2>
                Telemetry
                <span v-if="selectedDeviceId" class="mono muted-id">/ {{ selectedDeviceId }}</span>
              </h2>
              <p class="panel-sub mono">
                InfluxDB sensor_metrics · {{ historyCount }} points
              </p>
            </div>

            <div v-if="selectedDeviceId" class="history-controls">
              <div class="segmented">
                <button
                  v-for="preset in RANGE_PRESETS"
                  :key="preset"
                  :class="{ active: rangeInput === preset }"
                  @click="rangeInput = preset"
                >
                  {{ preset }}
                </button>
              </div>

              <input
                v-model="rangeInput"
                class="input mono range-input"
                :class="{ invalid: !rangeValid }"
                title="Lookback window matching ^\d+[smhdw]$"
                placeholder="24h"
              />

              <select v-model.number="limitInput" class="select mono" title="Max points (1–1000)">
                <option v-for="lim in LIMIT_OPTIONS" :key="lim" :value="lim">
                  limit {{ lim }}
                </option>
              </select>

              <button
                class="btn btn-sm"
                :disabled="historyLoading"
                @click="loadDeviceDetails(selectedDeviceId)"
              >
                {{ historyLoading ? 'Loading…' : 'Query' }}
              </button>
            </div>
          </div>

          <div v-if="!selectedDeviceId" class="empty-state">
            Select a device from the list to inspect its latest state and time-series history.
          </div>

          <template v-else>
            <div v-if="selectedLatest" class="snapshot-bar">
              <div class="snap-item">
                <span class="snap-label">device_id</span>
                <span class="snap-val mono">{{ selectedLatest.device_id }}</span>
              </div>
              <div class="snap-item">
                <span class="snap-label">temperature</span>
                <span class="snap-val mono" style="color: var(--temp)">
                  {{ formatNum(selectedLatest.temperature, 1) }} °C
                </span>
              </div>
              <div class="snap-item">
                <span class="snap-label">humidity</span>
                <span class="snap-val mono" style="color: var(--humidity)">
                  {{ formatNum(selectedLatest.humidity, 1) }} %
                </span>
              </div>
              <div class="snap-item">
                <span class="snap-label">co2</span>
                <span class="snap-val mono" style="color: var(--co2)">
                  {{ formatNum(selectedLatest.co2, 0) }} ppm
                </span>
              </div>
              <div class="snap-item">
                <span class="snap-label">updated_at</span>
                <span class="snap-val mono muted">{{ formatTimestamp(selectedLatest.updated_at) }}</span>
              </div>
            </div>

            <div v-if="historyError" class="inline-error">{{ historyError }}</div>

            <SensorChart :readings="historyReadings" :loading="historyLoading" />

            <div class="history-table-block">
              <div class="sub-header">
                <h3>Historical Readings (newest first)</h3>
                <span class="mono muted">{{ historyReadings.length }} rows</span>
              </div>

              <div v-if="!historyReadings.length && !historyLoading" class="empty-state compact">
                No InfluxDB readings for <span class="mono">{{ selectedDeviceId }}</span> in
                <span class="mono">{{ rangeInput }}</span>.
              </div>

              <div v-else class="table-wrap history-scroll">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>time</th>
                      <th>temperature (°C)</th>
                      <th>humidity (%)</th>
                      <th>co2 (ppm)</th>
                      <th>source</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(r, idx) in historyReadings" :key="`${r.time}-${idx}`">
                      <td class="mono">{{ formatTimestamp(r.time) }}</td>
                      <td class="mono">{{ formatNum(r.temperature, 1) }}</td>
                      <td class="mono">{{ formatNum(r.humidity, 1) }}</td>
                      <td class="mono">{{ formatNum(r.co2, 0) }}</td>
                      <td>
                        <span
                          class="tag"
                          :class="r.source === 'mqtt' ? 'tag-info' : 'tag-muted'"
                        >
                          {{ r.source || '—' }}
                        </span>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </template>
        </section>
      </main>
    </template>

    <IngestModal
      v-if="showIngestModal"
      :api-base="apiBase"
      :default-device-id="selectedDeviceId || 'sensor-01'"
      @close="showIngestModal = false"
      @ingested="refreshAll"
    />
  </div>
</template>

<style scoped>
.app-shell {
  max-width: 1360px;
  margin: 0 auto;
  padding: 18px 20px 36px;
}

.topbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-end;
  gap: 14px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--border-strong);
}

.brand-row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 28px;
}

.topbar h1 {
  margin: 0;
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.01em;
}

.brand-sub {
  margin: 2px 0 0;
  color: var(--text-muted);
  font-size: 12px;
}

.main-nav {
  display: flex;
  gap: 4px;
}

.nav-tab {
  background: transparent;
  border: none;
  border-bottom: 2px solid transparent;
  padding: 6px 12px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-muted);
  cursor: pointer;
  margin-bottom: -13px;
}

.nav-tab:hover {
  color: var(--text);
}

.nav-tab.active {
  color: var(--text);
  border-bottom-color: var(--text);
}

.controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.control-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.control-label {
  font-size: 12px;
  color: var(--text-muted);
}

.base-input {
  width: 182px;
}

.stress-container {
  margin-top: 16px;
}

.banner {
  margin-top: 14px;
  padding: 10px 13px;
  border-radius: var(--radius-sm);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}

.banner-error {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
}

.banner-info {
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  color: #1e40af;
}

.banner-actions {
  display: flex;
  gap: 8px;
}

.summary-bar {
  margin-top: 14px;
  padding: 9px 14px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.summary-bar strong {
  color: var(--text);
}

.sep {
  color: var(--border-strong);
}

.sync-note {
  margin-left: auto;
  color: var(--text-dim);
}

.workspace {
  display: grid;
  grid-template-columns: 360px minmax(0, 1fr);
  gap: 14px;
  margin-top: 14px;
  align-items: start;
}

.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
}

.panel-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
  margin-bottom: 12px;
}

.panel-header h2 {
  margin: 0;
  font-size: 15.5px;
}

.panel-sub {
  margin: 2px 0 0;
  font-size: 11.5px;
  color: var(--text-muted);
}

.muted-id {
  color: var(--text-muted);
  font-weight: 500;
}

.search-row {
  margin-bottom: 10px;
}

.search-input {
  width: 100%;
}

.segmented {
  display: inline-flex;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 2px;
}

.segmented button {
  background: transparent;
  border: none;
  color: var(--text-muted);
  padding: 3px 9px;
  border-radius: 3px;
  font-size: 12px;
  cursor: pointer;
}

.segmented button.active {
  background: var(--surface);
  color: var(--text);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}

.device-list {
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  max-height: 640px;
  overflow-y: auto;
}

.device-row {
  padding: 10px 12px;
  border-bottom: 1px solid var(--border);
  border-left: 3px solid transparent;
  cursor: pointer;
  background: var(--surface);
  transition: background 0.1s ease;
}

.device-row:last-child {
  border-bottom: none;
}

.device-row:hover {
  background: var(--surface-hover);
}

.device-row.selected {
  background: var(--bg);
  border-left-color: var(--text);
}

.row-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 5px;
}

.device-id {
  font-weight: 700;
  font-size: 13.5px;
}

.row-right {
  display: flex;
  align-items: center;
  gap: 6px;
}

.age {
  font-size: 11px;
  color: var(--text-dim);
}

.row-vals {
  display: flex;
  gap: 14px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.row-vals .k {
  font-style: normal;
  color: var(--text-dim);
  margin-right: 3px;
}

.history-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.range-input {
  width: 64px;
  text-align: center;
}

.range-input.invalid {
  border-color: var(--danger);
}

.snapshot-bar {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 9px 12px;
  margin-bottom: 12px;
}

.snap-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.snap-label {
  font-size: 11px;
  color: var(--text-dim);
}

.snap-val {
  font-size: 13px;
  font-weight: 600;
}

.inline-error {
  margin-bottom: 12px;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  font-size: 13px;
}

.history-table-block {
  margin-top: 14px;
}

.sub-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 6px;
}

.sub-header h3 {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
}

.table-wrap {
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  overflow: auto;
}

.history-scroll {
  max-height: 280px;
}

.data-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
}

.data-table th {
  position: sticky;
  top: 0;
  background: var(--bg);
  color: var(--text-muted);
  text-align: left;
  font-weight: 600;
  padding: 8px 10px;
  border-bottom: 1px solid var(--border);
}

.data-table td {
  padding: 7px 10px;
  border-bottom: 1px solid var(--border);
}

.data-table tbody tr:hover {
  background: var(--surface-hover);
}

.data-table tbody tr.selected {
  background: var(--bg);
}

.strong {
  font-weight: 600;
}

.muted {
  color: var(--text-muted);
}

.empty-state {
  padding: 36px 16px;
  text-align: center;
  color: var(--text-muted);
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
}

.empty-state.compact {
  padding: 20px 14px;
}

@media (max-width: 1080px) {
  .workspace {
    grid-template-columns: 1fr;
  }
  .snapshot-bar {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .sync-note {
    margin-left: 0;
  }
}
</style>
