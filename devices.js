// Simulated devices for the Node-RED codelab.
//
//   - 3 room sensors (living-room, kitchen, bedroom) publish temperature and humidity over MQTT every 5 s
//       topic   lab/<room>/sensor/telemetry
//       payload {"deviceId":"sensor-kitchen","room":"kitchen","temperature":21.4,"humidity":48.2,"ts":1794258330349}
//   - 1 smart plug publishes its power over MQTT every 5 s
//       topic   lab/kitchen/plug/telemetry      payload {"deviceId":"plug-kitchen","room":"kitchen","watts":120,"ts":...}
//   - 1 weather station sends its readings over HTTP every 10 s (POST, JSON body)
//       url     http://localhost:1880/api/weather   body {"station":"garden","temperature":9.8,"wind":14.2,"ts":...}
//   - 3 heaters, one per room, obey MQTT commands
//       topic   lab/<room>/heater/set           payload "on" or "off"
//     A heater that is on warms its room; the sensor of that room reports it.
//
// Run:  npm install   then   node devices.js
// Settings (environment variables): MQTT_URL (default mqtt://localhost:1883),
//                                   HTTP_URL (default http://localhost:1880/api/weather)
import mqtt from 'mqtt';

const MQTT_URL = process.env.MQTT_URL || 'mqtt://localhost:1883';
const HTTP_URL = process.env.HTTP_URL || 'http://localhost:1880/api/weather';
const ROOMS = ['living-room', 'kitchen', 'bedroom'];

const rnd = (a, b) => a + Math.random() * (b - a);
const round = (x, d = 1) => Math.round(x * 10 ** d) / 10 ** d;
const time = () => new Date().toLocaleTimeString('en-GB');
const log = (who, text) => console.log(`${time()}  ${who.padEnd(16)} ${text}`);

// State of each room: the heater warms it, otherwise it slowly cools down.
const rooms = Object.fromEntries(ROOMS.map((r) => [r, { temperature: rnd(18.5, 21.5), humidity: rnd(40, 55), heater: 'off' }]));
let watts = 90;
let outdoor = rnd(6, 12);

const client = mqtt.connect(MQTT_URL, { clientId: `lab-devices-${Math.random().toString(16).slice(2, 6)}`, reconnectPeriod: 2000 });

client.on('connect', () => {
  log('devices', `connected to the MQTT broker ${MQTT_URL}`);
  client.subscribe('lab/+/heater/set');
});
client.on('reconnect', () => log('devices', `broker not reachable at ${MQTT_URL}, retrying… (is "docker compose up -d" running?)`));
client.on('error', (err) => log('devices', `MQTT error: ${err.message}`));

// Commands: lab/<room>/heater/set with "on" or "off" (or {"state":"on"})
client.on('message', (topic, buf) => {
  const room = topic.split('/')[1];
  if (!rooms[room]) return;
  let value = buf.toString().trim();
  try { const j = JSON.parse(value); value = j.state ?? j; } catch { /* plain text */ }
  if (value !== 'on' && value !== 'off') return log(`heater-${room}`, `ignored command "${buf}" (expected "on" or "off")`);
  if (rooms[room].heater !== value) log(`heater-${room}`, `>>> command received: heater ${value.toUpperCase()}`);
  rooms[room].heater = value;
});

// Room sensors and smart plug: MQTT, every 5 seconds
setInterval(() => {
  if (!client.connected) return;
  for (const room of ROOMS) {
    const r = rooms[room];
    // The room drifts towards 23 °C with the heater on, towards 17 °C with it off.
    r.temperature += ((r.heater === 'on' ? 23 : 17) - r.temperature) * 0.04 + rnd(-0.05, 0.05);
    r.humidity = Math.min(80, Math.max(25, r.humidity + rnd(-0.8, 0.8)));
    const msg = { deviceId: `sensor-${room}`, room, temperature: round(r.temperature), humidity: round(r.humidity), ts: Date.now() };
    client.publish(`lab/${room}/sensor/telemetry`, JSON.stringify(msg));
    log(`sensor-${room}`, `MQTT  lab/${room}/sensor/telemetry  ${msg.temperature} °C  ${msg.humidity} %  (heater ${r.heater})`);
  }
  watts = Math.random() < 0.15 ? rnd(900, 2100) : 60 + rnd(0, 80);
  const plug = { deviceId: 'plug-kitchen', room: 'kitchen', watts: Math.round(watts), ts: Date.now() };
  client.publish('lab/kitchen/plug/telemetry', JSON.stringify(plug));
  log('plug-kitchen', `MQTT  lab/kitchen/plug/telemetry  ${plug.watts} W`);
}, 5000);

// Weather station: HTTP POST, every 10 seconds
setInterval(async () => {
  outdoor += rnd(-0.3, 0.3);
  const body = { station: 'garden', temperature: round(outdoor), wind: round(rnd(2, 25)), ts: Date.now() };
  try {
    const res = await fetch(HTTP_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 404) return log('weather-garden', `HTTP  POST ${HTTP_URL} -> 404: no "http in" node listens on /api/weather yet`);
    log('weather-garden', `HTTP  POST ${HTTP_URL} -> ${res.status}  ${body.temperature} °C  wind ${body.wind} km/h`);
  } catch (err) {
    log('weather-garden', `HTTP  POST ${HTTP_URL} failed: ${err.cause?.code || err.message} (is Node-RED running?)`);
  }
}, 10000);

process.on('SIGINT', () => { log('devices', 'stopping'); client.end(false, () => process.exit(0)); });
