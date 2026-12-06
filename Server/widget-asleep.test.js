import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  isLiveVehicleSnapshot,
  sampleVehicle,
  vehicleDataSuggestsAsleep,
  widgetResponseWhenAsleep,
} from './widget-card.js';

const vin = '5YJYGDEE0LF000001';

test('asleep widget keeps the last battery and range and marks the status asleep', () => {
  const card = widgetResponseWhenAsleep(sampleVehicle(), 'imperial');
  assert.equal(card.name, 'Model Y');
  assert.equal(card.battery, 'Battery:\n64%');
  assert.equal(card.range, 'Range:\n168 mi');
  assert.equal(card.cabin, 'Cabin: 68 °F');
  assert.equal(card.lock, 'Locked');
  assert.equal(card.park, 'Asleep');
  assert.equal(card.state, 'Asleep\nLocked');
  assert.equal(card.meta, 'Charging');
  assert.match(card.charge, /11 kW/);
  assert.ok(card.cbar1.length > 20);
});

test('parked car keeps the last numbers and only the status says Asleep', () => {
  const parked = widgetResponseWhenAsleep(
    {
      ...sampleVehicle(),
      charge_state: { ...sampleVehicle().charge_state, charging_state: 'Disconnected', charger_power: 0 },
    },
    'imperial',
  );
  assert.equal(parked.meta, '');
  assert.equal(parked.park, 'Asleep');
  assert.equal(parked.state, 'Asleep\nLocked');
  assert.equal(parked.battery, 'Battery:\n64%');
  assert.equal(parked.range, 'Range:\n168 mi');
});

test('no saved vehicle still says Asleep', () => {
  const card = widgetResponseWhenAsleep(null, 'imperial', 'Model Y');
  assert.equal(card.name, 'Model Y');
  assert.equal(card.park, 'Asleep');
  assert.equal(card.state, 'Asleep');
  assert.equal(card.battery, 'Battery:\n—');
  assert.equal(isLiveVehicleSnapshot(null), false);
});

test('asleep detection matches Tesla 408 and does not flag a live car', () => {
  assert.equal(vehicleDataSuggestsAsleep(408, { error: 'vehicle unavailable: vehicle is asleep' }), true);
  assert.equal(vehicleDataSuggestsAsleep(200, { response: { state: 'asleep' } }), true);
  assert.equal(vehicleDataSuggestsAsleep(200, { response: sampleVehicle() }), false);
  assert.equal(vehicleDataSuggestsAsleep(500, { error: 'upstream' }), false);
});

test('last vehicle snapshot is stored per session and VIN', async () => {
  process.env.TESLA_SESSIONS_DB = join(mkdtempSync(join(tmpdir(), 'widget-cache-')), 'sessions.sqlite');
  const { saveWidgetVehicle, readWidgetVehicle, deleteSession } = await import('./tesla-sessions.js');
  const sessionId = '11111111-1111-1111-1111-111111111111';
  saveWidgetVehicle(sessionId, vin.toLowerCase(), sampleVehicle());
  const stored = readWidgetVehicle(sessionId, vin);
  assert.equal(stored.display_name, 'Model Y');
  assert.equal(stored.charge_state.battery_level, 64);
  deleteSession(sessionId);
  assert.equal(readWidgetVehicle(sessionId, vin), null);
});
