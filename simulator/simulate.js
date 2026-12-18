import fs from 'node:fs';
import mqtt from 'mqtt';

const MQTT_URL = process.env.MQTT_URL || 'mqtt://mosquitto:1883';
const HTTP_URL = process.env.HTTP_URL || 'http://nodered:1880/api/sensors/data';
const CONFIG_PATH = process.env.DEVICES_CONFIG || new URL('./devices.config.json', import.meta.url);
const DEFAULT_INTERVAL_MS = Number(process.env.INTERVAL_MS || 5000);

const devices = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

const rnd = (min, max) => min + Math.random() * (max - min);
const clamp = (val, min, max) => Math.min(max, Math.max(min, val));
const round = (val, decimals = 1) => Math.round(val * 10 ** decimals) / 10 ** decimals;
const log = (who, msg) => console.log(`${new Date().toISOString()}  ${who.padEnd(20)} ${msg}`);

// Maintain realistic drifting state per simulated device
const stateMap = new Map(
  devices.map((dev) => [
    dev.device_id,
    {
      temperature: rnd(19.0, 24.5),
      humidity: rnd(40.0, 62.0),
      co2: rnd(450, 950),
    },
  ])
);

function nextPayload(dev) {
  const state = stateMap.get(dev.device_id);
  state.temperature = round(clamp(state.temperature + rnd(-0.35, 0.35), 15, 32), 1);
  state.humidity = round(clamp(state.humidity + rnd(-1.2, 1.2), 25, 85), 1);
  state.co2 = Math.round(clamp(state.co2 + rnd(-35, 40), 380, 1800));

  const enabled = new Set(dev.sensors || []);
  const payload = {
    device_id: dev.device_id,
    timestamp: new Date().toISOString(),
  };

  if (enabled.has('temperature')) {
    payload.temperature = state.temperature;
  } else if (dev.sendNullForMissing) {
    payload.temperature = null;
  }

  if (enabled.has('humidity')) {
    payload.humidity = state.humidity;
  } else if (dev.sendNullForMissing) {
    payload.humidity = null;
  }

  if (enabled.has('co2')) {
    const key = dev.useCarbonAlias ? 'carbon' : 'co2';
    payload[key] = state.co2;
  } else if (dev.sendNullForMissing) {
    payload.co2 = null;
  }

  return payload;
}

const client = mqtt.connect(MQTT_URL, {
  clientId: `sim-devices-${Math.random().toString(16).slice(2, 8)}`,
  reconnectPeriod: 3000,
});

client.on('connect', () => {
  log('mqtt', `connected to ${MQTT_URL}`);
});
client.on('reconnect', () => {
  log('mqtt', `reconnecting to ${MQTT_URL}...`);
});
client.on('error', (err) => {
  log('mqtt', `error: ${err.message}`);
});

async function emitReading(dev) {
  const payload = nextPayload(dev);
  const summary = JSON.stringify(payload);

  if (dev.protocol === 'mqtt') {
    if (!client.connected) {
      log(dev.device_id, 'skip MQTT publish (broker disconnected)');
      return;
    }
    const topic = `project/${dev.device_id}/sensor`;
    client.publish(topic, summary, (err) => {
      if (err) {
        log(dev.device_id, `MQTT error on ${topic}: ${err.message}`);
      } else {
        log(dev.device_id, `MQTT -> ${topic} ${summary}`);
      }
    });
    return;
  }

  try {
    const res = await fetch(HTTP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: summary,
    });
    if (!res.ok) {
      const body = await res.text();
      log(dev.device_id, `HTTP ${res.status} -> ${body}`);
    } else {
      log(dev.device_id, `HTTP ${res.status} -> ${summary}`);
    }
  } catch (err) {
    log(dev.device_id, `HTTP failed (${HTTP_URL}): ${err.cause?.code || err.message}`);
  }
}

log('simulator', `starting ${devices.length} simulated devices (${devices.map((d) => `${d.device_id}[${d.sensors.join(',')}]`).join(', ')})`);

const timers = devices.map((dev, idx) => {
  const intervalMs = Number(dev.intervalMs || DEFAULT_INTERVAL_MS);
  // Stagger initial burst slightly so Node-RED isn't hit all at the exact same millisecond
  setTimeout(() => emitReading(dev), 1500 + idx * 350);
  return setInterval(() => emitReading(dev), intervalMs);
});

function shutdown() {
  log('simulator', 'shutting down');
  timers.forEach((t) => clearInterval(t));
  client.end(false, () => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
