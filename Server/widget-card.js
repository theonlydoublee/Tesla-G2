/**
 * Dashboard widget payload for the Even Hub phone app.
 * Text is already formatted. The manifest only binds fields.
 */

import zlib from 'node:zlib';

const MI_TO_KM = 1.609344;
const WIDGET_ENDPOINT = 'https://even.thedevcave.xyz/api/widget';
/**
 * Phone poll interval. Even Hub clamps this to at least 60 seconds.
 * The API server also throttles Tesla vehicle_data per VIN, so this can lag
 * behind a server interval change until the Even Hub app is updated.
 */
const WIDGET_INTERVAL_SECONDS = 3600;

function crc(buf) {
  return zlib.crc32(buf) >>> 0;
}

function chunk(tag, data) {
  const type = Buffer.from(tag);
  const body = Buffer.concat([type, data]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  type.copy(out, 4);
  data.copy(out, 8);
  out.writeUInt32BE(crc(body), 8 + data.length);
  return out;
}

/** Opaque white bar tile. Transparent pixels stay unlit on the glasses. */
export function barTilePng(width, height, fill, edge, tickRatio) {
  const rows = [];
  const innerLeft = edge === 'first' ? 3 : 0;
  const innerRight = edge === 'last' ? width - 3 : width;
  const fillWidth = Math.round((innerRight - innerLeft) * fill);
  const tickX = tickRatio == null ? -1 : Math.round(width * tickRatio);
  for (let y = 0; y < height; y++) {
    const row = Buffer.alloc(1 + width * 4);
    for (let x = 0; x < width; x++) {
      const rail = y < 2 || y >= height - 2 || (edge === 'first' && x < 2) || (edge === 'last' && x >= width - 2);
      const filled = x >= innerLeft && x < innerLeft + fillWidth && y >= 3 && y < height - 3;
      const tick = tickX >= 0 && x >= tickX && x < tickX + 2;
      if (rail || filled || tick) {
        const o = 1 + x * 4;
        row[o] = 255;
        row[o + 1] = 255;
        row[o + 2] = 255;
        row[o + 3] = 255;
      }
    }
    rows.push(row);
  }
  const raw = Buffer.concat(rows);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function tileFill(percent, index) {
  const start = index * 25;
  return Math.max(0, Math.min(1, (percent - start) / 25));
}

function tickRatio(limit, index) {
  if (limit == null || !Number.isFinite(limit)) return null;
  const clamped = Math.max(0, Math.min(100, limit));
  const start = index * 25;
  if (clamped < start || clamped >= start + 25) return null;
  return (clamped - start) / 25;
}

export function chargeBarImages(percent, limit, width) {
  const soc = Math.max(0, Math.min(100, Number(percent) || 0));
  const edges = ['first', 'mid', 'mid', 'last'];
  const images = {};
  for (let i = 0; i < 4; i++) {
    const png = barTilePng(width, 20, tileFill(soc, i), edges[i], width === 100 ? tickRatio(limit, i) : null);
    images[`bar${i + 1}`] = png.toString('base64');
  }
  return images;
}

function round(n) {
  return Math.round(Number(n));
}

function tempText(celsius, units) {
  if (celsius == null || !Number.isFinite(Number(celsius))) return null;
  const c = Number(celsius);
  if (units === 'metric') return `${round(c)} °C`;
  return `${round((c * 9) / 5 + 32)} °F`;
}

function rangeText(miles, units) {
  const mi = Number(miles) || 0;
  if (units === 'metric') return `${round(mi * MI_TO_KM)} km`;
  return `${round(mi)} mi`;
}

function rateText(milesPerHour, units) {
  const mi = Number(milesPerHour) || 0;
  if (units === 'metric') return `${round(mi * MI_TO_KM)} km/h`;
  return `${round(mi)} mi/hr`;
}

function duration(minutes) {
  const total = Math.round(Number(minutes) || 0);
  if (total <= 0) return '';
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h <= 0) return `${m}m`;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function driveWord(shift) {
  switch (shift) {
    case 'D':
      return 'Driving';
    case 'R':
      return 'Reversing';
    case 'N':
      return 'Neutral';
    default:
      return 'Parked';
  }
}

/** Drop blank and placeholder names. Keep a real Tesla display name, even "Tesla". */
export function cleanWidgetName(value) {
  const text = String(value ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!text || /^unnamed$/i.test(text)) return '';
  return text.slice(0, 24);
}

function modelFromVin(vin) {
  switch (String(vin ?? '')[3]?.toUpperCase()) {
    case 'S':
      return 'Model S';
    case '3':
      return 'Model 3';
    case 'X':
      return 'Model X';
    case 'Y':
      return 'Model Y';
    case 'C':
      return 'Cybertruck';
    case 'R':
      return 'Roadster';
    default:
      return '';
  }
}

function modelFromVehicle(vehicle, vin) {
  const type = String(vehicle?.vehicle_config?.car_type ?? '').toLowerCase();
  const known = {
    models: 'Model S',
    models2: 'Model S',
    modelx: 'Model X',
    model3: 'Model 3',
    modely: 'Model Y',
    cybertruck: 'Cybertruck',
    semi: 'Semi',
  };
  return known[type] || modelFromVin(vin || vehicle?.vin);
}

/** Name fields Tesla actually returns. Empty when the payload has no car name. */
export function explicitWidgetName(vehicle, hinted) {
  return (
    cleanWidgetName(hinted) ||
    cleanWidgetName(vehicle?.display_name) ||
    cleanWidgetName(vehicle?.vehicle_state?.vehicle_name)
  );
}

export function fallbackWidgetName(vehicle, vin) {
  return modelFromVehicle(vehicle, vin) || 'Tesla';
}

function titled(label, value) {
  return `${label}:\n${value || '—'}`;
}

export function buildWidgetResponse(vehicle, units = 'imperial', nameHint = '') {
  const charge = vehicle?.charge_state ?? {};
  const climate = vehicle?.climate_state ?? {};
  const drive = vehicle?.drive_state ?? {};
  const body = vehicle?.vehicle_state ?? {};
  const unit = units === 'metric' ? 'metric' : 'imperial';
  const name = explicitWidgetName(vehicle, nameHint) || fallbackWidgetName(vehicle);
  const soc = charge.battery_level ?? charge.usable_battery_level ?? 0;
  const range = charge.battery_range ?? charge.est_battery_range ?? charge.ideal_battery_range ?? 0;
  const locked = body.locked === true ? 'Locked' : body.locked === false ? 'Unlocked' : '';
  const gear = driveWord(drive.shift_state);
  const charging = charge.charging_state === 'Charging' || charge.charging_state === 'Starting';
  const status = charging && charge.fast_charger_present === true ? 'Supercharging' : charging ? 'Charging' : '';
  const limit = Number.isFinite(Number(charge.charge_limit_soc)) ? round(charge.charge_limit_soc) : null;
  const time = duration(charge.minutes_to_full_charge ?? (charge.time_to_full_charge || 0) * 60);
  const power = Number(charge.charger_power) || 0;
  const cabin = tempText(climate.inside_temp, unit);
  const outside = tempText(climate.outside_temp, unit);
  const setpoint = tempText(climate.driver_temp_setting, unit);
  const climateOn = climate.is_climate_on === true ? 'On' : 'Off';
  const cardBars = chargeBarImages(soc, limit, 80);
  const fullBars = chargeBarImages(soc, limit, 100);
  const limitTitle = limit != null ? `To ${limit}%` : 'Limit';

  return {
    name,
    lock: locked,
    battery: titled('Battery', `${round(soc)}%`),
    range: titled('Range', rangeText(range, unit)),
    meta: status,
    park: gear,
    cabin: `Cabin: ${cabin ?? '—'}`,
    charge: !charging ? '' : time ? `${time} · ${round(power)} kW` : `${round(power)} kW`,
    state: locked ? `${gear}\n${locked}` : gear,
    toLimit: titled(limitTitle, time),
    temps: `Cabin: ${cabin ?? '—'}\nOutside: ${outside ?? '—'}`,
    climate: `Climate: ${climateOn}\nTarget: ${setpoint ?? '—'}`,
    rate: charging ? `${round(power)} kW · ${rateText(charge.charge_rate, unit)}` : '',
    cbar1: cardBars.bar1,
    cbar2: cardBars.bar2,
    cbar3: cardBars.bar3,
    cbar4: cardBars.bar4,
    ebar1: fullBars.bar1,
    ebar2: fullBars.bar2,
    ebar3: fullBars.bar3,
    ebar4: fullBars.bar4,
  };
}

/** True when the payload has vehicle fields worth showing on the widget. */
export function isLiveVehicleSnapshot(vehicle) {
  if (!vehicle || typeof vehicle !== 'object') return false;
  return (
    vehicle.charge_state != null ||
    vehicle.climate_state != null ||
    vehicle.vehicle_state != null ||
    vehicle.drive_state != null
  );
}

/**
 * Tesla says the car is asleep or unreachable, so vehicle_data has no fresh numbers.
 * HTTP 408 is the usual asleep response.
 */
export function vehicleDataSuggestsAsleep(status, data) {
  if (status === 408) return true;
  if (!data || typeof data !== 'object') return false;
  const record = data;
  const nested = record.response && typeof record.response === 'object' ? record.response : null;
  const err = String(record.error ?? nested?.error ?? '').toLowerCase();
  const desc = String(record.error_description ?? nested?.error_description ?? '').toLowerCase();
  const reason = String(record.reason ?? nested?.reason ?? '').toLowerCase();
  const text = `${err} ${desc} ${reason}`;
  if (
    text.includes('asleep') ||
    text.includes('offline') ||
    (text.includes('vehicle') && text.includes('unavailable')) ||
    text.includes('could not wake')
  ) {
    return true;
  }
  const state = String((nested ?? record).state ?? '').toLowerCase();
  return state === 'asleep' || state === 'offline';
}

/**
 * Keep the last battery, range, climate, and charge figures.
 * Park and the expanded state line say Asleep. Lock stays on that state line.
 */
export function withAsleepStatus(response) {
  const lock = String(response?.lock ?? '').trim();
  return {
    ...response,
    park: 'Asleep',
    state: lock ? `Asleep\n${lock}` : 'Asleep',
  };
}

/** Last known card, with the status set to Asleep. Blank card only when nothing has been saved yet. */
export function widgetResponseWhenAsleep(vehicle, units, name) {
  if (!isLiveVehicleSnapshot(vehicle)) return asleepWidgetResponse(name);
  return withAsleepStatus(buildWidgetResponse(vehicle, units, name));
}

export function asleepWidgetResponse(name) {
  const blank = chargeBarImages(0, null, 80);
  const blankWide = chargeBarImages(0, null, 100);
  return {
    name: cleanWidgetName(name) || 'Tesla',
    lock: '',
    battery: titled('Battery', '—'),
    range: titled('Range', '—'),
    meta: '',
    park: 'Asleep',
    cabin: 'Cabin: —',
    charge: '',
    state: 'Asleep',
    toLimit: titled('Limit', '—'),
    temps: 'Cabin: —\nOutside: —',
    climate: 'Climate: —\nTarget: —',
    rate: '',
    cbar1: blank.bar1,
    cbar2: blank.bar2,
    cbar3: blank.bar3,
    cbar4: blank.bar4,
    ebar1: blankWide.bar1,
    ebar2: blankWide.bar2,
    ebar3: blankWide.bar3,
    ebar4: blankWide.bar4,
  };
}

export function sampleVehicle() {
  return {
    display_name: 'Model Y',
    charge_state: {
      battery_level: 64,
      battery_range: 168,
      charging_state: 'Charging',
      charge_limit_soc: 80,
      minutes_to_full_charge: 100,
      charger_power: 11,
      charge_rate: 24,
      fast_charger_present: false,
    },
    climate_state: {
      is_climate_on: true,
      inside_temp: 20,
      outside_temp: 5,
      driver_temp_setting: 22.222,
    },
    drive_state: { shift_state: 'P', speed: 0 },
    vehicle_state: { locked: true },
  };
}

const RESPONSE_FIELDS = [
  'name', 'lock', 'battery', 'range', 'meta', 'park', 'cabin', 'charge',
  'state', 'toLimit', 'temps', 'climate', 'rate',
  'cbar1', 'cbar2', 'cbar3', 'cbar4', 'ebar1', 'ebar2', 'ebar3', 'ebar4',
];

export function widgetManifest(response) {
  const responseMap = {};
  const bindings = {};
  for (const field of RESPONSE_FIELDS) {
    responseMap[field] = `$.${field}`;
    bindings[field] = { from: `data.${field}` };
  }
  return {
    layout: 'layout.json',
    config: {
      session: {
        type: 'string',
        source: { localStorage: 'tesla_session_id' },
        required: true,
      },
      vin: {
        type: 'string',
        source: { localStorage: 'tesla_widget_vin' },
        required: true,
      },
      units: {
        type: 'string',
        source: { localStorage: 'tesla_display_units' },
        required: false,
      },
      name: {
        type: 'string',
        source: { localStorage: 'tesla_widget_name' },
        required: false,
      },
    },
    interval: { seconds: WIDGET_INTERVAL_SECONDS },
    data: {
      interval: WIDGET_INTERVAL_SECONDS,
      endpoint: WIDGET_ENDPOINT,
      request: {
        method: 'GET',
        url: WIDGET_ENDPOINT,
        query: {
          session: { from: 'config.session' },
          vin: { from: 'config.vin' },
          units: { from: 'config.units' },
          name: { from: 'config.name' },
        },
      },
      responseMap,
    },
    defaultData: {
      config: {},
      response,
    },
    bindings,
  };
}

export function widgetFixture(response) {
  return {
    config: {
      session: 'preview',
      vin: '7SAYGDEF000000000',
      units: 'imperial',
      name: 'Model Y',
    },
    response,
  };
}

export const widgetLayout = {
  card: {
    containerTotalNum: 12,
    textObject: [
      { containerID: 1, containerName: 'name', xPosition: 16, yPosition: 12, width: 188, height: 28, content: '' },
      { containerID: 2, containerName: 'charge', xPosition: 208, yPosition: 12, width: 128, height: 28, content: '' },
      { containerID: 3, containerName: 'battery', xPosition: 16, yPosition: 48, width: 160, height: 56, content: '' },
      { containerID: 4, containerName: 'range', xPosition: 184, yPosition: 48, width: 152, height: 56, content: '' },
      { containerID: 5, containerName: 'meta', xPosition: 16, yPosition: 148, width: 320, height: 28, content: '' },
      { containerID: 6, containerName: 'cabin', xPosition: 16, yPosition: 204, width: 136, height: 28, content: '' },
      { containerID: 7, containerName: 'park', xPosition: 152, yPosition: 204, width: 92, height: 28, content: '' },
      { containerID: 8, containerName: 'lock', xPosition: 244, yPosition: 204, width: 92, height: 28, content: '' },
    ],
    imageObject: [0, 1, 2, 3].map((i) => ({
      containerID: 9 + i,
      containerName: `cbar${i + 1}`,
      xPosition: 16 + i * 80,
      yPosition: 116,
      width: 80,
      height: 20,
    })),
  },
  expanded: {
    containerTotalNum: 12,
    textObject: [
      { containerID: 1, containerName: 'name', xPosition: 16, yPosition: 12, width: 250, height: 28, content: '' },
      { containerID: 2, containerName: 'rate', xPosition: 280, yPosition: 12, width: 280, height: 28, content: '' },
      { containerID: 3, containerName: 'battery', xPosition: 16, yPosition: 52, width: 176, height: 56, content: '' },
      { containerID: 4, containerName: 'range', xPosition: 200, yPosition: 52, width: 176, height: 56, content: '' },
      { containerID: 5, containerName: 'toLimit', xPosition: 384, yPosition: 52, width: 176, height: 56, content: '' },
      { containerID: 6, containerName: 'temps', xPosition: 16, yPosition: 200, width: 180, height: 56, content: '' },
      { containerID: 7, containerName: 'climate', xPosition: 204, yPosition: 200, width: 176, height: 56, content: '' },
      { containerID: 8, containerName: 'state', xPosition: 388, yPosition: 200, width: 172, height: 56, content: '' },
    ],
    imageObject: [0, 1, 2, 3].map((i) => ({
      containerID: 9 + i,
      containerName: `ebar${i + 1}`,
      xPosition: 16 + i * 100,
      yPosition: 124,
      width: 100,
      height: 20,
    })),
  },
};

export function validateWidgetFiles(layout, manifest) {
  const errors = [];
  const views = [
    ['card', 352, 288],
    ['expanded', 576, 288],
  ];
  for (const [view, maxW, maxH] of views) {
    const page = layout[view];
    const texts = page?.textObject ?? [];
    const images = page?.imageObject ?? [];
    if (texts.length < 1 || texts.length > 8) errors.push(`${view} text count ${texts.length}`);
    if (images.length > 4) errors.push(`${view} image count ${images.length}`);
    if ((page?.containerTotalNum ?? 0) !== texts.length + images.length) {
      errors.push(`${view} containerTotalNum`);
    }
    const ids = new Set();
    const names = new Set();
    for (const item of [...texts, ...images]) {
      if (ids.has(item.containerID)) errors.push(`${view} duplicate id ${item.containerID}`);
      if (names.has(item.containerName)) errors.push(`${view} duplicate name ${item.containerName}`);
      ids.add(item.containerID);
      names.add(item.containerName);
      const x = item.xPosition ?? 0;
      const y = item.yPosition ?? 0;
      const w = item.width ?? 0;
      const h = item.height ?? 0;
      if (x < 0 || y < 0 || x + w > maxW || y + h > maxH) {
        errors.push(`${view} ${item.containerName} out of bounds`);
      }
      if (texts.includes(item)) {
        if (h % 28 !== 0) errors.push(`${view} ${item.containerName} height ${h}`);
        const bytes = Buffer.byteLength(String(item.content ?? ''), 'utf8');
        if (bytes > 32) errors.push(`${view} ${item.containerName} content ${bytes} bytes`);
      } else if (w < 1 || h < 1 || w > 100 || h > 100) {
        errors.push(`${view} ${item.containerName} image ${w}x${h}`);
      }
      if (!manifest.bindings?.[item.containerName]) {
        errors.push(`missing binding ${item.containerName}`);
      }
    }
  }
  if (manifest.data?.interval !== manifest.interval?.seconds) errors.push('interval mismatch');
  if (manifest.data?.endpoint !== manifest.data?.request?.url) errors.push('endpoint mismatch');
  if (manifest.data?.request?.method !== 'GET') errors.push('method');
  if (manifest.config?.session?.source?.localStorage !== 'tesla_session_id') errors.push('session key');
  if (manifest.config?.vin?.source?.localStorage !== 'tesla_widget_vin') errors.push('vin key');
  if (manifest.config?.name?.source?.localStorage !== 'tesla_widget_name') errors.push('name key');
  if (manifest.data?.request?.query?.name?.from !== 'config.name') errors.push('name query');
  return errors;
}
