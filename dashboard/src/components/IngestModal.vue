<script setup>
import { reactive, ref } from 'vue';
import { postSensorReading } from '../api/sensorsApi';

const props = defineProps({
  apiBase: { type: String, required: true },
  defaultDeviceId: { type: String, default: 'sensor-01' },
});

const emit = defineEmits(['close', 'ingested']);

const form = reactive({
  device_id: props.defaultDeviceId || 'sensor-01',
  temperature: '22.4',
  humidity: '51.0',
  co2: '640',
  useCarbonAlias: false,
});

const submitting = ref(false);
const result = ref(null);
const errorMsg = ref('');

async function submit() {
  errorMsg.value = '';
  result.value = null;

  const payload = {
    device_id: form.device_id.trim(),
  };

  if (form.temperature !== '' && form.temperature !== null) {
    payload.temperature = Number(form.temperature);
  }
  if (form.humidity !== '' && form.humidity !== null) {
    payload.humidity = Number(form.humidity);
  }
  if (form.co2 !== '' && form.co2 !== null) {
    if (form.useCarbonAlias) {
      payload.carbon = Number(form.co2);
    } else {
      payload.co2 = Number(form.co2);
    }
  }

  submitting.value = true;
  try {
    const res = await postSensorReading(payload, props.apiBase);
    result.value = res;
    emit('ingested', res);
  } catch (err) {
    errorMsg.value = err.message || 'Failed to send reading';
    if (err.payload) {
      result.value = err.payload;
    }
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="modal-backdrop" @click.self="emit('close')">
    <div class="modal">
      <div class="modal-header">
        <div>
          <h3>Send Single Reading</h3>
          <p class="subtitle mono">POST {{ apiBase }}/api/sensors/data</p>
        </div>
        <button class="btn btn-sm" @click="emit('close')">Close</button>
      </div>

      <form class="form-grid" @submit.prevent="submit">
        <label class="field full">
          <span>device_id *</span>
          <input v-model="form.device_id" class="input mono" placeholder="sensor-01" required />
        </label>

        <label class="field">
          <span>temperature (°C)</span>
          <input v-model="form.temperature" type="number" step="0.1" class="input mono" placeholder="22.4" />
        </label>

        <label class="field">
          <span>humidity (%)</span>
          <input v-model="form.humidity" type="number" step="0.1" class="input mono" placeholder="51.0" />
        </label>

        <label class="field">
          <span>{{ form.useCarbonAlias ? 'carbon (ppm)' : 'co2 (ppm)' }}</span>
          <input v-model="form.co2" type="number" step="1" class="input mono" placeholder="640" />
        </label>

        <label class="field checkbox-field">
          <input v-model="form.useCarbonAlias" type="checkbox" />
          <span>Use <code>carbon</code> alias</span>
        </label>

        <div class="actions full">
          <button type="submit" class="btn btn-primary" :disabled="submitting">
            {{ submitting ? 'Sending…' : 'POST Reading' }}
          </button>
        </div>
      </form>

      <div v-if="errorMsg" class="alert alert-err">{{ errorMsg }}</div>
      <pre v-if="result" class="json-box mono">{{ JSON.stringify(result, null, 2) }}</pre>
    </div>
  </div>
</template>

<style scoped>
.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(28, 27, 24, 0.42);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  z-index: 50;
}

.modal {
  width: 100%;
  max-width: 480px;
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  padding: 18px 20px;
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.16);
}

.modal-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 14px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}

.modal-header h3 {
  margin: 0;
  font-size: 16px;
}

.subtitle {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.form-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12.5px;
  color: var(--text-muted);
}

.field.full,
.actions.full {
  grid-column: 1 / -1;
}

.checkbox-field {
  flex-direction: row;
  align-items: center;
  align-self: end;
  padding-bottom: 6px;
  gap: 8px;
  cursor: pointer;
}

.actions {
  display: flex;
  justify-content: flex-end;
  margin-top: 4px;
}

.alert {
  margin-top: 12px;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  font-size: 13px;
}

.alert-err {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
}

.json-box {
  margin: 12px 0 0;
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  background: var(--bg);
  border: 1px solid var(--border);
  font-size: 12px;
  overflow-x: auto;
  color: var(--text);
}
</style>
