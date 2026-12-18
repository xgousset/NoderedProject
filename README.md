# Node-RED lab files

Files for **Codelab 1 · Node-RED step by step** (Session 1).

## Contents

| File | What it is | When you use it |
|---|---|---|
| `docker-compose.yml` | Describes three services: **Mosquitto** (MQTT broker, port 1883), **Node-RED** (editor on port 1880) and **InfluxDB** (database `lab`, port 8086). Node-RED flows and InfluxDB data are kept in Docker volumes. | Step 2: `docker compose up -d` |
| `mosquitto/mosquitto.conf` | Configuration of the broker: listen on port 1883 and accept clients without a password (lab only). Mounted read-only into the Mosquitto container. | Read automatically by Mosquitto |
| `devices.js` | The simulated smart home: 3 room sensors and a smart plug (MQTT), a weather station (HTTP), and 3 heaters that obey MQTT commands. Every message sent and every command received is printed in the terminal. | Step 4: `node devices.js` |
| `package.json` | Declares the only dependency of `devices.js`: the `mqtt` library. | Step 4: `npm install` |

## Quick start

```bash
docker compose up -d          # start Mosquitto, Node-RED, InfluxDB
docker compose ps             # the three services must be "running"
npm install                   # once: installs the mqtt library
node devices.js               # start the simulated devices (Ctrl+C to stop)
```

Then open the Node-RED editor at http://localhost:1880 and follow the codelab.

## Messages exchanged

| Device | Protocol | Topic or URL | Payload |
|---|---|---|---|
| Room sensors (living-room, kitchen, bedroom) | MQTT, every 5 s | `lab/<room>/sensor/telemetry` | `{"deviceId":"sensor-kitchen","room":"kitchen","temperature":21.4,"humidity":48.2,"ts":...}` |
| Smart plug | MQTT, every 5 s | `lab/kitchen/plug/telemetry` | `{"deviceId":"plug-kitchen","room":"kitchen","watts":120,"ts":...}` |
| Weather station | HTTP POST, every 10 s | `http://localhost:1880/api/weather` | `{"station":"garden","temperature":9.8,"wind":14.2,"ts":...}` |
| Heaters (commands received) | MQTT | `lab/<room>/heater/set` | `on` or `off` |

## Settings of devices.js

| Variable | Default | Change it when |
|---|---|---|
| `MQTT_URL` | `mqtt://localhost:1883` | the broker runs on another machine, e.g. a Raspberry Pi: `MQTT_URL=mqtt://<pi-address>:1883 node devices.js` |
| `HTTP_URL` | `http://localhost:1880/api/weather` | Node-RED runs on another machine |

## Stop and clean up

```bash
docker compose down           # stop; flows and data are kept
docker compose down -v        # stop and delete flows and data
```
