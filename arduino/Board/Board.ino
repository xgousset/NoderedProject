#include <WiFi.h>
#include <PubSubClient.h>
#include <DHT.h>

// Wi-Fi credentials
const char* ssid = "hotspot";
const char* password = "12345678";

// MQTT broker (host running Mosquitto on port 1883)
const char* mqttServer = "192.168.137.1";
const uint16_t mqttPort = 1883;
const char* deviceId = "esp32-dht11";

// Optional MQTT credentials (leave empty if Mosquitto allows anonymous access)
const char* mqttUser = "";
const char* mqttPassword = "";

#define DHTPIN 19
#define DHTTYPE DHT11

DHT dht(DHTPIN, DHTTYPE);
WiFiClient wifiClient;
PubSubClient mqttClient(wifiClient);

String getMqttTopic() {
  return String("project/") + deviceId + "/sensor";
}

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) {
    return;
  }

  Serial.print("Connecting to WiFi: ");
  Serial.println(ssid);
  Serial.println(password);
  WiFi.begin(ssid, password);

  unsigned long startAttempt = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startAttempt < 20000) {
    delay(500);
    Serial.print(".");
  }

  if (WiFi.status() == WL_CONNECTED) {
    Serial.println("\nWiFi connected!");
    Serial.print("ESP32 IP Address: ");
    Serial.println(WiFi.localIP());
  } else {
    Serial.println("\nWiFi connection timed out. Will retry.");
  }
}

void connectMQTT() {
  if (mqttClient.connected()) {
    return;
  }

  while (!mqttClient.connected()) {
    if (WiFi.status() != WL_CONNECTED) {
      connectWiFi();
      if (WiFi.status() != WL_CONNECTED) {
        return;
      }
    }

    Serial.print("Connecting to MQTT broker... ");
    String clientId = String(deviceId) + "-" + String(random(0x1000, 0xFFFF), HEX);

    bool connected = false;
    if (strlen(mqttUser) > 0) {
      connected = mqttClient.connect(clientId.c_str(), mqttUser, mqttPassword);
    } else {
      connected = mqttClient.connect(clientId.c_str());
    }

    if (connected) {
      Serial.println("Connected!");
    } else {
      Serial.print("Failed (rc=");
      Serial.print(mqttClient.state());
      Serial.println("). Retrying in 2s...");
      delay(2000);
    }
  }
}

void publishSensorData(float temperature, float humidity) {
  connectMQTT();
  if (!mqttClient.connected()) {
    Serial.println("MQTT not connected; skipping publish.");
    return;
  }

  String topic = getMqttTopic();
  String payload = "{\"device_id\": \"" + String(deviceId) +
                   "\", \"temperature\": " + String(temperature, 1) +
                   ", \"humidity\": " + String(humidity, 1) + "}";

  bool ok = mqttClient.publish(topic.c_str(), payload.c_str());
  if (ok) {
    Serial.println("Published to [" + topic + "]: " + payload);
  } else {
    Serial.println("Failed to publish MQTT message.");
  }
}

void setup() {
  Serial.begin(115200);
  dht.begin();

  mqttClient.setServer(mqttServer, mqttPort);
  connectWiFi();
  connectMQTT();
}

void loop() {
  mqttClient.loop();

  static unsigned long lastRead = 0;
  const unsigned long intervalMs = 5000;

  if (millis() - lastRead >= intervalMs) {
    lastRead = millis();

    float humidity = dht.readHumidity();
    float temperature = dht.readTemperature();

    if (isnan(humidity) || isnan(temperature)) {
      Serial.println("Failed to read from DHT sensor! Check wiring.");
      return;
    }

    Serial.printf("Readings -> Temp: %.1f°C, Humidity: %.1f%%\n", temperature, humidity);
    publishSensorData(temperature, humidity);
  }
}