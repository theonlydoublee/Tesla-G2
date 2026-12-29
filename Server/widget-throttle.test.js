import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sampleVehicle, widgetManifest } from './widget-card.js';

process.env.TESLA_SESSIONS_DB = join(mkdtempSync(join(tmpdir(), 'widget-throttle-')), 'sessions.sqlite');
process.env.TESLA_AUTH_API_LISTEN = '0';

const vin = '5YJYGDEE0LF000001';
const otherVin = '5YJ3E1EA0KF000002';
const sessionHint = '11111111-1111-1111-1111-111111111111';

test('widget manifest asks the phone for data every two hours', () => {
  const manifest = widgetManifest({});
  assert.equal(manifest.interval.seconds, 7200);
  assert.equal(manifest.data.interval, 7200);
});

test('Tesla widget interval defaults to two hours and can be changed on the server', async () => {
  const {
    widgetTeslaIntervalSeconds,
    isWidgetTeslaFetchFresh,
    saveWidgetVehicle,
    markWidgetTeslaFetch,
    readWidgetCacheState,
    deleteSession,
  } = await import('./tesla-sessions.js');

  delete process.env.WIDGET_TESLA_INTERVAL_SECONDS;
  assert.equal(widgetTeslaIntervalSeconds(), 7200);

  process.env.WIDGET_TESLA_INTERVAL_SECONDS = '900';
  assert.equal(widgetTeslaIntervalSeconds(), 900);
  assert.equal(isWidgetTeslaFetchFresh(Date.now() - 800_000, Date.now(), 900_000), true);
  assert.equal(isWidgetTeslaFetchFresh(Date.now() - 901_000, Date.now(), 900_000), false);

  saveWidgetVehicle(sessionHint, vin.toLowerCase(), sampleVehicle());
  const fresh = readWidgetCacheState(sessionHint, vin);
  assert.equal(fresh.vehicle.display_name, 'Model Y');
  assert.equal(fresh.lastAsleep, false);
  assert.equal(isWidgetTeslaFetchFresh(fresh.lastTeslaFetchAt), true);

  markWidgetTeslaFetch(sessionHint, vin, true);
  const asleep = readWidgetCacheState(sessionHint, vin);
  assert.equal(asleep.lastAsleep, true);
  assert.equal(asleep.vehicle.charge_state.battery_level, 64);

  saveWidgetVehicle(sessionHint, otherVin, { ...sampleVehicle(), display_name: 'Model 3' });
  const firstVin = readWidgetCacheState(sessionHint, vin);
  const secondVin = readWidgetCacheState(sessionHint, otherVin);
  assert.equal(firstVin.lastAsleep, true);
  assert.equal(secondVin.lastAsleep, false);
  assert.equal(secondVin.vehicle.display_name, 'Model 3');

  const staleAt = Date.now() - 901_000;
  assert.equal(isWidgetTeslaFetchFresh(staleAt, Date.now(), widgetTeslaIntervalSeconds() * 1000), false);

  deleteSession(sessionHint);
  assert.equal(readWidgetCacheState(sessionHint, vin), null);
  delete process.env.WIDGET_TESLA_INTERVAL_SECONDS;
});

test('widget endpoint reaches Tesla once per VIN until the server interval elapses', async () => {
  process.env.WIDGET_TESLA_INTERVAL_SECONDS = '1';
  const { insertSession, deleteSession } = await import('./tesla-sessions.js');
  const { app } = await import('./server.js');

  const sessionId = insertSession({
    access_token: 'access-token',
    refresh_token: 'refresh-token',
    expires_in: 3600,
    region: 'na',
    fleet_api_base: 'https://fleet-api.prd.na.vn.cloud.tesla.com',
  });

  let teslaHits = 0;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    const href = String(url);
    if (href.includes('/vehicle_data')) {
      teslaHits += 1;
      return new Response(JSON.stringify({ response: sampleVehicle() }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (href.includes('/api/1/vehicles')) {
      return new Response(JSON.stringify({ response: [{ vin, display_name: 'Model Y' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return originalFetch(url, opts);
  };

  const server = await new Promise((resolve) => {
    const started = app.listen(0, '127.0.0.1', () => resolve(started));
  });
  const { port } = server.address();

  try {
    const first = await originalFetch(
      `http://127.0.0.1:${port}/api/widget?session=${sessionId}&vin=${vin}&units=imperial&name=Model%20Y`,
    );
    const firstBody = await first.json();
    assert.equal(first.status, 200);
    assert.equal(firstBody.battery, 'Battery:\n64%');
    assert.equal(teslaHits, 1);

    const second = await originalFetch(
      `http://127.0.0.1:${port}/api/widget?session=${sessionId}&vin=${vin}&units=imperial&name=Model%20Y`,
    );
    const secondBody = await second.json();
    assert.equal(second.status, 200);
    assert.equal(secondBody.battery, 'Battery:\n64%');
    assert.equal(teslaHits, 1);

    await new Promise((resolve) => setTimeout(resolve, 1100));

    const third = await originalFetch(
      `http://127.0.0.1:${port}/api/widget?session=${sessionId}&vin=${vin}&units=imperial&name=Model%20Y`,
    );
    assert.equal(third.status, 200);
    assert.equal(teslaHits, 2);
  } finally {
    globalThis.fetch = originalFetch;
    deleteSession(sessionId);
    delete process.env.WIDGET_TESLA_INTERVAL_SECONDS;
    await new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
