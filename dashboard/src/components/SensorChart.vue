<script setup>
import { computed, ref, watch } from 'vue';

const props = defineProps({
  readings: {
    type: Array,
    default: () => [],
  },
  loading: {
    type: Boolean,
    default: false,
  },
});

const METRICS = [
  { key: 'temperature', label: 'Temperature', unit: '°C', color: '#c2410c', decimals: 1 },
  { key: 'humidity', label: 'Humidity', unit: '%', color: '#1d4ed8', decimals: 1 },
  { key: 'co2', label: 'CO₂', unit: 'ppm', color: '#15803d', decimals: 0 },
];

const activeMetricKey = ref('temperature');
const hoveredIndex = ref(null);

// Auto-switch to an available metric when switching to a partial-sensor device
watch(
  () => props.readings,
  (list) => {
    if (!Array.isArray(list) || !list.length) return;
    const hasNum = (key) =>
      list.some((r) => typeof r?.[key] === 'number' && !Number.isNaN(r[key]));
    if (!hasNum(activeMetricKey.value)) {
      const firstAvailable = METRICS.find((m) => hasNum(m.key));
      if (firstAvailable) {
        activeMetricKey.value = firstAvailable.key;
        hoveredIndex.value = null;
      }
    }
  },
  { immediate: true }
);

const activeMetric = computed(
  () => METRICS.find((m) => m.key === activeMetricKey.value) || METRICS[0]
);

const chronological = computed(() => {
  return [...props.readings]
    .filter((r) => r && r.time)
    .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());
});

const validPoints = computed(() => {
  const key = activeMetric.value.key;
  return chronological.value
    .map((r, idx) => ({
      idx,
      time: r.time,
      ts: new Date(r.time).getTime(),
      value: typeof r[key] === 'number' && !Number.isNaN(r[key]) ? r[key] : null,
      source: r.source || '—',
    }))
    .filter((p) => p.value !== null);
});

const stats = computed(() => {
  const vals = validPoints.value.map((p) => p.value);
  if (!vals.length) return null;
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const avg = vals.reduce((sum, v) => sum + v, 0) / vals.length;
  const latest = vals[vals.length - 1];
  return { min, max, avg, latest };
});

const W = 760;
const H = 240;
const PAD = { top: 16, right: 16, bottom: 30, left: 52 };
const PLOT_W = W - PAD.left - PAD.right;
const PLOT_H = H - PAD.top - PAD.bottom;

const yBounds = computed(() => {
  if (!stats.value) return { min: 0, max: 100 };
  const { min, max } = stats.value;
  if (min === max) {
    const pad = Math.max(1, Math.abs(min) * 0.1);
    return { min: min - pad, max: max + pad };
  }
  const span = max - min;
  return { min: min - span * 0.1, max: max + span * 0.1 };
});

const chartPoints = computed(() => {
  const pts = validPoints.value;
  if (!pts.length) return [];
  const tMin = pts[0].ts;
  const tMax = pts[pts.length - 1].ts;
  const tSpan = tMax - tMin || 1;
  const { min: yMin, max: yMax } = yBounds.value;
  const ySpan = yMax - yMin || 1;

  return pts.map((p, i) => {
    const x =
      pts.length === 1
        ? PAD.left + PLOT_W / 2
        : PAD.left + ((p.ts - tMin) / tSpan) * PLOT_W;
    const y = PAD.top + PLOT_H - ((p.value - yMin) / ySpan) * PLOT_H;
    return { ...p, x, y, i };
  });
});

const linePath = computed(() => {
  const pts = chartPoints.value;
  if (!pts.length) return '';
  return pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
});

const yTicks = computed(() => {
  const { min, max } = yBounds.value;
  const steps = 4;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const ratio = i / steps;
    const val = max - ratio * (max - min);
    const y = PAD.top + ratio * PLOT_H;
    return { val, y };
  });
});

const xTicks = computed(() => {
  const pts = chartPoints.value;
  if (!pts.length) return [];
  if (pts.length === 1) return [pts[0]];
  const mid = Math.floor(pts.length / 2);
  return [pts[0], pts[mid], pts[pts.length - 1]];
});

const hoveredPoint = computed(() => {
  if (hoveredIndex.value === null) return null;
  return chartPoints.value[hoveredIndex.value] || null;
});

function formatVal(val) {
  if (val === null || val === undefined || Number.isNaN(val)) return '—';
  return Number(val).toFixed(activeMetric.value.decimals);
}

function formatTimeShort(iso) {
  const d = new Date(iso);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatDateTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString([], {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function onPointerMove(e) {
  const pts = chartPoints.value;
  if (!pts.length) return;
  const rect = e.currentTarget.getBoundingClientRect();
  const relX = ((e.clientX - rect.left) / rect.width) * W;
  let nearest = 0;
  let minDist = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = Math.abs(pts[i].x - relX);
    if (d < minDist) {
      minDist = d;
      nearest = i;
    }
  }
  hoveredIndex.value = nearest;
}
</script>

<template>
  <div class="chart-card">
    <div class="chart-toolbar">
      <div class="metric-tabs">
        <button
          v-for="m in METRICS"
          :key="m.key"
          class="metric-tab"
          :class="{ active: activeMetricKey === m.key }"
          :style="activeMetricKey === m.key ? { borderColor: m.color, color: m.color, background: '#faf9f6' } : {}"
          @click="activeMetricKey = m.key; hoveredIndex = null"
        >
          <span class="swatch" :style="{ background: m.color }"></span>
          {{ m.label }} ({{ m.unit }})
        </button>
      </div>

      <div v-if="stats" class="stats-strip mono">
        <span>min <strong>{{ formatVal(stats.min) }}</strong></span>
        <span>avg <strong>{{ formatVal(stats.avg) }}</strong></span>
        <span>max <strong>{{ formatVal(stats.max) }}</strong></span>
        <span :style="{ color: activeMetric.color }">
          latest <strong>{{ formatVal(stats.latest) }} {{ activeMetric.unit }}</strong>
        </span>
      </div>
    </div>

    <div v-if="loading && !chartPoints.length" class="chart-empty">
      Loading InfluxDB time-series…
    </div>
    <div v-else-if="!chartPoints.length" class="chart-empty">
      No numeric {{ activeMetric.label.toLowerCase() }} points in this range.
    </div>
    <div v-else class="svg-wrap">
      <svg
        :viewBox="`0 0 ${W} ${H}`"
        preserveAspectRatio="none"
        class="chart-svg"
        @mousemove="onPointerMove"
        @mouseleave="hoveredIndex = null"
      >
        <g v-for="(tick, idx) in yTicks" :key="idx">
          <line
            :x1="PAD.left"
            :x2="W - PAD.right"
            :y1="tick.y"
            :y2="tick.y"
            stroke="#e8e5dc"
          />
          <text
            :x="PAD.left - 8"
            :y="tick.y + 4"
            text-anchor="end"
            class="axis-text mono"
          >
            {{ formatVal(tick.val) }}
          </text>
        </g>

        <line
          :x1="PAD.left"
          :x2="PAD.left"
          :y1="PAD.top"
          :y2="PAD.top + PLOT_H"
          stroke="#d2cdc1"
        />

        <path
          :d="linePath"
          fill="none"
          :stroke="activeMetric.color"
          stroke-width="2"
          stroke-linejoin="round"
          stroke-linecap="round"
        />

        <circle
          v-for="pt in chartPoints"
          :key="pt.idx"
          :cx="pt.x"
          :cy="pt.y"
          :r="chartPoints.length <= 45 ? 2.6 : 1.4"
          :fill="activeMetric.color"
        />

        <g v-for="(tick, idx) in xTicks" :key="`x-${idx}`">
          <text
            :x="tick.x"
            :y="H - 8"
            :text-anchor="idx === 0 ? 'start' : idx === xTicks.length - 1 ? 'end' : 'middle'"
            class="axis-text mono"
          >
            {{ formatTimeShort(tick.time) }}
          </text>
        </g>

        <g v-if="hoveredPoint">
          <line
            :x1="hoveredPoint.x"
            :x2="hoveredPoint.x"
            :y1="PAD.top"
            :y2="PAD.top + PLOT_H"
            stroke="#9a9589"
            stroke-dasharray="3 3"
          />
          <circle
            :cx="hoveredPoint.x"
            :cy="hoveredPoint.y"
            r="4.5"
            fill="#ffffff"
            :stroke="activeMetric.color"
            stroke-width="2"
          />
        </g>
      </svg>

      <div v-if="hoveredPoint" class="tooltip">
        <div class="tooltip-val mono" :style="{ color: activeMetric.color }">
          {{ formatVal(hoveredPoint.value) }} {{ activeMetric.unit }}
        </div>
        <div class="tooltip-meta mono">
          {{ formatDateTime(hoveredPoint.time) }} · {{ hoveredPoint.source }}
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.chart-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px 14px;
}

.chart-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}

.metric-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.metric-tab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 4px 10px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-muted);
  cursor: pointer;
}

.metric-tab:hover {
  color: var(--text);
  border-color: var(--border-strong);
}

.swatch {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}

.stats-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  font-size: 12px;
  color: var(--text-muted);
}

.stats-strip strong {
  color: var(--text);
}

.svg-wrap {
  position: relative;
  width: 100%;
  height: 240px;
}

.chart-svg {
  width: 100%;
  height: 100%;
  display: block;
  cursor: crosshair;
}

.axis-text {
  fill: var(--text-dim);
  font-size: 11px;
}

.chart-empty {
  height: 200px;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--text-muted);
  border: 1px dashed var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg);
}

.tooltip {
  position: absolute;
  top: 6px;
  right: 10px;
  background: rgba(255, 255, 255, 0.96);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-sm);
  padding: 6px 10px;
  pointer-events: none;
  box-shadow: 0 3px 12px rgba(0, 0, 0, 0.08);
}

.tooltip-val {
  font-size: 13.5px;
  font-weight: 700;
}

.tooltip-meta {
  font-size: 11px;
  color: var(--text-muted);
}
</style>
