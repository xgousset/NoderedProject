<script setup>
import { computed, reactive, ref } from 'vue';
import { fetchAllDevices, fetchDeviceHistory } from '../api/sensorsApi';
import {
  buildTrainingRows,
  computeDatasetStats,
  formatDataset,
} from '../utils/datasetExport';

const props = defineProps({
  apiBase: { type: String, required: true },
  devices: { type: Array, default: () => [] },
  selectedDeviceId: { type: String, default: '' },
});

const RANGE_REGEX = /^\d+[smhdw]$/;

const queryCfg = reactive({
  scope: 'all', // 'all' | 'single'
  singleDeviceId: props.selectedDeviceId || '',
  range: '24h',
  limitPerDevice: 1000,
});

const prepCfg = reactive({
  format: 'csv', // 'csv' | 'jsonl' | 'json'
  sortOrder: 'asc',
  missingStrategy: 'keep', // 'keep' | 'forward_fill' | 'drop_incomplete'
  includeTimeFeatures: true,
  includeDeltas: false,
});

const loading = ref(false);
const errorMsg = ref('');
const rawByDevice = ref({});
const fetchedAt = ref(null);
const copied = ref(false);

const rangeValid = computed(() => RANGE_REGEX.test(queryCfg.range.trim()));

const availableDeviceIds = computed(() =>
  props.devices.map((d) => d.device_id).filter(Boolean)
);

const processedRows = computed(() =>
  buildTrainingRows(rawByDevice.value, {
    sortOrder: prepCfg.sortOrder,
    missingStrategy: prepCfg.missingStrategy,
    includeTimeFeatures: prepCfg.includeTimeFeatures,
    includeDeltas: prepCfg.includeDeltas,
  })
);

const stats = computed(() => computeDatasetStats(processedRows.value));

const columns = computed(() =>
  processedRows.value.length ? Object.keys(processedRows.value[0]) : []
);

const previewText = computed(() => {
  const sample = processedRows.value.slice(0, 10);
  if (!sample.length) return '';
  return formatDataset(sample, prepCfg.format, {
    preview: true,
    total_rows_in_export: processedRows.value.length,
  });
});

async function fetchDataset() {
  if (!rangeValid.value) {
    errorMsg.value = 'Range must match ^\\d+[smhdw]$ (e.g. 6h, 24h, 7d, 30d).';
    return;
  }

  loading.value = true;
  errorMsg.value = '';
  try {
    let targetIds = [];
    if (queryCfg.scope === 'single') {
      const chosen = queryCfg.singleDeviceId || availableDeviceIds.value[0];
      if (!chosen) throw new Error('Select a device first.');
      targetIds = [chosen];
    } else {
      const latest = await fetchAllDevices(props.apiBase);
      const list = Array.isArray(latest?.devices) ? latest.devices : [];
      targetIds = list.map((d) => d.device_id).filter(Boolean);
      if (!targetIds.length) throw new Error('No registered devices found.');
    }

    const results = await Promise.all(
      targetIds.map(async (id) => {
        const res = await fetchDeviceHistory(
          id,
          { range: queryCfg.range.trim(), limit: queryCfg.limitPerDevice },
          props.apiBase
        );
        return [id, Array.isArray(res?.readings) ? res.readings : []];
      })
    );

    rawByDevice.value = Object.fromEntries(results);
    fetchedAt.value = new Date().toISOString();
  } catch (err) {
    errorMsg.value = err.message || 'Failed to export dataset.';
  } finally {
    loading.value = false;
  }
}

function downloadFile() {
  if (!processedRows.value.length) return;
  const content = formatDataset(processedRows.value, prepCfg.format, {
    range: queryCfg.range.trim(),
    scope: queryCfg.scope === 'all' ? 'all_devices' : queryCfg.singleDeviceId,
    missing_strategy: prepCfg.missingStrategy,
  });

  const mimeMap = {
    csv: 'text/csv;charset=utf-8',
    jsonl: 'application/x-ndjson;charset=utf-8',
    json: 'application/json;charset=utf-8',
  };

  const scopeSlug =
    queryCfg.scope === 'all'
      ? 'all-devices'
      : (queryCfg.singleDeviceId || 'device').replace(/[^a-zA-Z0-9_-]/g, '_');
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const filename = `sensor-dataset-${scopeSlug}-${queryCfg.range.trim()}-${stamp}.${prepCfg.format}`;

  const blob = new Blob([content], { type: mimeMap[prepCfg.format] || 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

async function copyPreview() {
  if (!previewText.value) return;
  try {
    await navigator.clipboard.writeText(previewText.value);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    // ignore clipboard errors
  }
}

function formatShortTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString([], {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
</script>

<template>
  <div class="export-wrap">
    <!-- Step 1: Query & Preprocessing Controls -->
    <section class="panel">
      <div class="panel-head">
        <div>
          <h2>Export Dataset</h2>
        </div>
        <div class="head-actions">
          <button class="btn btn-primary" :disabled="loading" @click="fetchDataset">
            {{ loading ? 'Fetching…' : 'Fetch Dataset' }}
          </button>
          <button
            class="btn"
            :disabled="!processedRows.length"
            @click="downloadFile"
          >
            Download .{{ prepCfg.format }} ({{ stats.rowCount }} rows)
          </button>
        </div>
      </div>

      <div class="cols">
        <!-- Query Source -->
        <div class="group-box">
          <h3>1. Source Query</h3>
          <div class="form-stack">
            <label class="field">
              <span>Device Scope</span>
              <select v-model="queryCfg.scope" class="select">
                <option value="all">All registered devices</option>
                <option value="single">Single device</option>
              </select>
            </label>

            <label v-if="queryCfg.scope === 'single'" class="field">
              <span>Target Device</span>
              <select v-model="queryCfg.singleDeviceId" class="select mono">
                <option v-for="id in availableDeviceIds" :key="id" :value="id">
                  {{ id }}
                </option>
              </select>
            </label>

            <div class="two-col">
              <label class="field">
                <span>Lookback Range</span>
                <div class="inline-row">
                  <input
                    v-model="queryCfg.range"
                    class="input mono"
                    :class="{ invalid: !rangeValid }"
                    placeholder="24h"
                  />
                  <div class="quick-btns">
                    <button
                      v-for="r in ['1h', '6h', '24h', '7d', '30d']"
                      :key="r"
                      type="button"
                      class="btn btn-sm"
                      @click="queryCfg.range = r"
                    >
                      {{ r }}
                    </button>
                  </div>
                </div>
              </label>

              <label class="field">
                <span>Max Rows / Device</span>
                <select v-model.number="queryCfg.limitPerDevice" class="select mono">
                  <option :value="100">100</option>
                  <option :value="500">500</option>
                  <option :value="1000">1000 (API max)</option>
                </select>
              </label>
            </div>
          </div>
        </div>

        <!-- ML Formatting & Features -->
        <div class="group-box">
          <h3>2. Formatting &amp; Feature Engineering</h3>
          <div class="form-stack">
            <div class="two-col">
              <label class="field">
                <span>File Format</span>
                <select v-model="prepCfg.format" class="select">
                  <option value="csv">CSV (tabular: pandas / sklearn / PyTorch)</option>
                  <option value="jsonl">JSONL (streaming / HuggingFace / LLM fine-tune)</option>
                  <option value="json">JSON (records + schema metadata)</option>
                </select>
              </label>

              <label class="field">
                <span>Sort Order</span>
                <select v-model="prepCfg.sortOrder" class="select">
                  <option value="asc">Chronological (oldest first)</option>
                  <option value="desc">Newest first</option>
                </select>
              </label>
            </div>

            <label class="field">
              <span>Missing Sensor Values (partial devices)</span>
              <select v-model="prepCfg.missingStrategy" class="select">
                <option value="keep">Keep null / empty</option>
                <option value="forward_fill">Forward-fill last known value per device</option>
                <option value="drop_incomplete">Drop rows missing temperature, humidity, or co2</option>
              </select>
            </label>

            <div class="checks">
              <label class="check-item">
                <input v-model="prepCfg.includeTimeFeatures" type="checkbox" />
                <span>Add time features (<code class="mono">timestamp_unix_ms</code>, <code class="mono">hour_utc</code>, <code class="mono">day_of_week</code>, <code class="mono">hour_sin</code>, <code class="mono">hour_cos</code>)</span>
              </label>
              <label class="check-item">
                <input v-model="prepCfg.includeDeltas" type="checkbox" />
                <span>Add per-device delta features (<code class="mono">dt_sec</code>, <code class="mono">temp_delta</code>, <code class="mono">humidity_delta</code>, <code class="mono">co2_delta</code>)</span>
              </label>
            </div>
          </div>
        </div>
      </div>

      <p class="cli-note">
        Need more than 1,000 rows per device? Export directly from InfluxDB with no API row cap:
        <code class="mono">node simulator/export-dataset.mjs --source influxdb --format {{ prepCfg.format }} --out dataset.{{ prepCfg.format }}</code>
      </p>

      <div v-if="errorMsg" class="alert-err">{{ errorMsg }}</div>
    </section>

    <!-- Dataset Summary & Preview -->
    <section v-if="fetchedAt" class="panel">
      <div class="stats-bar">
        <div class="stat-item">
          <span class="stat-label">Export Rows</span>
          <span class="stat-val mono">{{ stats.rowCount }}</span>
        </div>
        <div class="stat-item">
          <span class="stat-label">Devices</span>
          <span class="stat-val mono">{{ stats.deviceCount }}</span>
        </div>
        <div class="stat-item">
          <span class="stat-label">Complete Rows (all 3)</span>
          <span class="stat-val mono">{{ stats.completeRows }}</span>
        </div>
        <div class="stat-item">
          <span class="stat-label">Null Counts (T / H / CO₂)</span>
          <span class="stat-val mono">
            {{ stats.missing.temperature }} / {{ stats.missing.humidity }} / {{ stats.missing.co2 }}
          </span>
        </div>
        <div class="stat-item">
          <span class="stat-label">Time Window</span>
          <span class="stat-val mono small">
            {{ formatShortTime(stats.minTime) }} → {{ formatShortTime(stats.maxTime) }}
          </span>
        </div>
      </div>

      <div class="schema-row">
        <span class="schema-label">Columns ({{ columns.length }}):</span>
        <span v-for="col in columns" :key="col" class="col-chip mono">{{ col }}</span>
      </div>

      <div class="preview-head">
        <h3>Preview (first {{ Math.min(10, processedRows.length) }} rows as {{ prepCfg.format.toUpperCase() }})</h3>
        <button class="btn btn-sm" :disabled="!previewText" @click="copyPreview">
          {{ copied ? 'Copied' : 'Copy Preview' }}
        </button>
      </div>

      <div v-if="!processedRows.length" class="empty-state">
        0 rows match your current range or missing-value filter.
      </div>
      <pre v-else class="preview-box mono">{{ previewText }}</pre>
    </section>
  </div>
</template>

<style scoped>
.export-wrap {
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

.head-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.cols {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.group-box {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 12px 14px;
}

.group-box h3 {
  margin: 0 0 10px;
  font-size: 13px;
  color: var(--text);
}

.form-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.two-col {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--text-muted);
}

.inline-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.inline-row .input {
  width: 68px;
}

.input.invalid {
  border-color: var(--danger);
}

.quick-btns {
  display: flex;
  gap: 4px;
  flex-wrap: wrap;
}

.checks {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 2px;
}

.check-item {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  font-size: 12.5px;
  color: var(--text);
  cursor: pointer;
}

.check-item code {
  font-size: 11.5px;
  background: var(--surface);
  border: 1px solid var(--border);
  padding: 0 4px;
  border-radius: 3px;
}

.cli-note {
  margin: 12px 0 0;
  padding: 8px 10px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 12px;
  color: var(--text-muted);
}

.cli-note code {
  background: var(--surface);
  padding: 1px 5px;
  border: 1px solid var(--border);
  border-radius: 3px;
  color: var(--text);
}

.alert-err {
  margin-top: 12px;
  padding: 9px 12px;
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  border-radius: var(--radius-sm);
  font-size: 13px;
}

.stats-bar {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 10px;
  margin-bottom: 12px;
}

.stat-item {
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.stat-label {
  font-size: 11px;
  color: var(--text-muted);
}

.stat-val {
  font-size: 15px;
  font-weight: 700;
}

.stat-val.small {
  font-size: 12px;
  font-weight: 600;
}

.schema-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-bottom: 12px;
}

.schema-label {
  font-size: 12px;
  color: var(--text-muted);
  margin-right: 4px;
}

.col-chip {
  font-size: 11.5px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 3px;
  padding: 1px 6px;
}

.preview-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 8px;
}

.preview-head h3 {
  margin: 0;
  font-size: 13.5px;
  color: var(--text-muted);
}

.preview-box {
  margin: 0;
  padding: 12px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  font-size: 12px;
  line-height: 1.45;
  max-height: 320px;
  overflow: auto;
}

.empty-state {
  padding: 28px;
  text-align: center;
  color: var(--text-muted);
  background: var(--bg);
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
}

@media (max-width: 980px) {
  .cols,
  .two-col,
  .stats-bar {
    grid-template-columns: 1fr;
  }
}
</style>
