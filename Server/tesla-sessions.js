/**
 * SQLite-backed Tesla OAuth sessions: UUID on client, tokens on server.
 */

import Database from 'better-sqlite3';
import { randomUUID } from 'crypto';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { discoverFleetRegion, normalizeFleetApiBase, DEFAULT_FLEET_API_BASE } from './tesla-region.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TESLA_TOKEN_URL = 'https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token';
const DEFAULT_DB_PATH = join(__dirname, 'tesla-sessions.sqlite');
const REFRESH_SKEW_MS = 5 * 60 * 1000;

const dbPath = process.env.TESLA_SESSIONS_DB || DEFAULT_DB_PATH;
const db = new Database(dbPath);

db.exec(`
  CREATE TABLE IF NOT EXISTS tesla_sessions (
    id TEXT PRIMARY KEY NOT NULL,
    refresh_token TEXT NOT NULL,
    access_token TEXT,
    access_expires_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

function migrateSessionColumns() {
  const cols = db.prepare('PRAGMA table_info(tesla_sessions)').all();
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('region')) {
    db.exec('ALTER TABLE tesla_sessions ADD COLUMN region TEXT');
  }
  if (!names.has('fleet_api_base')) {
    db.exec('ALTER TABLE tesla_sessions ADD COLUMN fleet_api_base TEXT');
  }
}

migrateSessionColumns();

db.exec(`
  CREATE TABLE IF NOT EXISTS widget_vehicle_cache (
    session_id TEXT NOT NULL,
    vin TEXT NOT NULL,
    vehicle_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    last_tesla_fetch_at INTEGER,
    last_asleep INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (session_id, vin)
  );
`);

function migrateWidgetCacheColumns() {
  const cols = db.prepare('PRAGMA table_info(widget_vehicle_cache)').all();
  const names = new Set(cols.map((c) => c.name));
  if (!names.has('last_tesla_fetch_at')) {
    db.exec('ALTER TABLE widget_vehicle_cache ADD COLUMN last_tesla_fetch_at INTEGER');
  }
  if (!names.has('last_asleep')) {
    db.exec('ALTER TABLE widget_vehicle_cache ADD COLUMN last_asleep INTEGER NOT NULL DEFAULT 0');
  }
}

migrateWidgetCacheColumns();

const DEFAULT_WIDGET_TESLA_INTERVAL_SECONDS = 3600;

/** Seconds between Tesla vehicle_data calls from the widget for one VIN. */
export function widgetTeslaIntervalSeconds() {
  const raw = Number(process.env.WIDGET_TESLA_INTERVAL_SECONDS);
  if (Number.isFinite(raw) && raw > 0) return raw;
  return DEFAULT_WIDGET_TESLA_INTERVAL_SECONDS;
}

export function widgetTeslaIntervalMs() {
  return widgetTeslaIntervalSeconds() * 1000;
}

export function isWidgetTeslaFetchFresh(lastTeslaFetchAt, now = Date.now(), intervalMs = widgetTeslaIntervalMs()) {
  const last = Number(lastTeslaFetchAt);
  if (!Number.isFinite(last) || last <= 0) return false;
  return now - last < intervalMs;
}

function vinKey(vin) {
  return String(vin).toUpperCase();
}

function createQueue() {
  let p = Promise.resolve();
  return (fn) => {
    const result = p.then(() => fn());
    p = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}

const sessionQueues = new Map();

function getSessionQueue(sessionId) {
  if (!sessionQueues.has(sessionId)) {
    sessionQueues.set(sessionId, createQueue());
  }
  return sessionQueues.get(sessionId);
}

function getRow(sessionId) {
  return db.prepare('SELECT * FROM tesla_sessions WHERE id = ?').get(sessionId);
}

function updateSessionAfterRefresh(sessionId, access_token, refresh_token, expires_in) {
  const now = Date.now();
  const access_expires_at = now + (Number(expires_in) || 0) * 1000;
  db.prepare(
    `UPDATE tesla_sessions SET refresh_token = ?, access_token = ?, access_expires_at = ?, updated_at = ? WHERE id = ?`,
  ).run(refresh_token, access_token, access_expires_at, now, sessionId);
}

/**
 * @param {{
 *   access_token: string,
 *   refresh_token: string,
 *   expires_in?: number,
 *   region?: string | null,
 *   fleet_api_base?: string | null,
 * }} tokens
 * @returns {string} session id (UUID)
 */
export function insertSession(tokens) {
  const id = randomUUID();
  const now = Date.now();
  const access_expires_at = now + (Number(tokens.expires_in) || 0) * 1000;
  const region = tokens.region != null ? tokens.region : null;
  const fleet_api_base = tokens.fleet_api_base != null ? tokens.fleet_api_base : null;
  db.prepare(
    `INSERT INTO tesla_sessions (id, refresh_token, access_token, access_expires_at, created_at, updated_at, region, fleet_api_base)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    tokens.refresh_token,
    tokens.access_token,
    access_expires_at,
    now,
    now,
    region,
    fleet_api_base,
  );
  return id;
}

export function deleteSession(sessionId) {
  const r = db.prepare('DELETE FROM tesla_sessions WHERE id = ?').run(sessionId);
  db.prepare('DELETE FROM widget_vehicle_cache WHERE session_id = ?').run(sessionId);
  sessionQueues.delete(sessionId);
  return r.changes > 0;
}

function parseVehicleJson(vehicleJson) {
  if (!vehicleJson) return null;
  try {
    const vehicle = JSON.parse(vehicleJson);
    return vehicle && typeof vehicle === 'object' ? vehicle : null;
  } catch {
    return null;
  }
}

function readWidgetCacheRow(sessionId, vin) {
  if (!sessionId || !vin) return null;
  return (
    db
      .prepare(
        `SELECT vehicle_json, updated_at, last_tesla_fetch_at, last_asleep
         FROM widget_vehicle_cache WHERE session_id = ? AND vin = ?`,
      )
      .get(sessionId, vinKey(vin)) ?? null
  );
}

/** Last successful vehicle_data payload for this session and VIN. */
export function saveWidgetVehicle(sessionId, vin, vehicle) {
  if (!sessionId || !vin || !vehicle || typeof vehicle !== 'object') return;
  const now = Date.now();
  db.prepare(
    `INSERT INTO widget_vehicle_cache (session_id, vin, vehicle_json, updated_at, last_tesla_fetch_at, last_asleep)
     VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(session_id, vin) DO UPDATE SET
       vehicle_json = excluded.vehicle_json,
       updated_at = excluded.updated_at,
       last_tesla_fetch_at = excluded.last_tesla_fetch_at,
       last_asleep = 0`,
  ).run(sessionId, vinKey(vin), JSON.stringify(vehicle), now, now);
}

export function readWidgetVehicle(sessionId, vin) {
  const row = readWidgetCacheRow(sessionId, vin);
  return parseVehicleJson(row?.vehicle_json);
}

/**
 * Last widget Tesla fetch for this session and VIN.
 * `lastTeslaFetchAt` falls back to `updated_at` for rows saved before the fetch clock existed.
 */
export function readWidgetCacheState(sessionId, vin) {
  const row = readWidgetCacheRow(sessionId, vin);
  if (!row) return null;
  const lastTeslaFetchAt = Number(row.last_tesla_fetch_at) || Number(row.updated_at) || 0;
  return {
    vehicle: parseVehicleJson(row.vehicle_json),
    updatedAt: Number(row.updated_at) || 0,
    lastTeslaFetchAt,
    lastAsleep: Number(row.last_asleep) === 1,
  };
}

/** Record that the widget reached Tesla for this VIN, even when the car is asleep or the snapshot is empty. */
export function markWidgetTeslaFetch(sessionId, vin, asleep = false) {
  if (!sessionId || !vin) return;
  const now = Date.now();
  const existing = readWidgetCacheRow(sessionId, vin);
  db.prepare(
    `INSERT INTO widget_vehicle_cache (session_id, vin, vehicle_json, updated_at, last_tesla_fetch_at, last_asleep)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(session_id, vin) DO UPDATE SET
       last_tesla_fetch_at = excluded.last_tesla_fetch_at,
       last_asleep = excluded.last_asleep`,
  ).run(
    sessionId,
    vinKey(vin),
    existing?.vehicle_json ?? '{}',
    existing?.updated_at ?? now,
    now,
    asleep ? 1 : 0,
  );
}

async function callTeslaRefresh(refreshToken) {
  const clientId = process.env.TESLA_CLIENT_ID;
  if (!clientId) {
    const err = new Error('TESLA_CLIENT_ID not configured');
    err.status = 500;
    throw err;
  }

  const response = await fetch(TESLA_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: clientId,
      refresh_token: refreshToken,
    }),
  });
  const data = await response.json();
  if (!response.ok) {
    const err = new Error(data.error_description || data.error || 'Token refresh failed');
    err.status = response.status === 401 ? 401 : response.status;
    err.teslaBody = data;
    throw err;
  }
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || refreshToken,
    expires_in: data.expires_in,
  };
}

/**
 * @param {string} sessionId
 * @param {boolean} [forceRefresh]
 * @returns {Promise<string>} Tesla access token
 */
export async function getAccessTokenForSession(sessionId, forceRefresh = false) {
  return getSessionQueue(sessionId)(async () => {
    const row = getRow(sessionId);
    if (!row) {
      const err = new Error('Invalid or expired session');
      err.code = 'INVALID_SESSION';
      err.status = 401;
      throw err;
    }

    const now = Date.now();
    if (
      !forceRefresh &&
      row.access_token &&
      row.access_expires_at &&
      row.access_expires_at > now + REFRESH_SKEW_MS
    ) {
      return row.access_token;
    }

    try {
      const out = await callTeslaRefresh(row.refresh_token);
      updateSessionAfterRefresh(sessionId, out.access_token, out.refresh_token, out.expires_in);
      return out.access_token;
    } catch (e) {
      if (e.status === 401) {
        deleteSession(sessionId);
      }
      throw e;
    }
  });
}

/**
 * Fleet API origin for this session (per-user region). Lazy backfill for legacy DB rows.
 * Not run inside getAccessTokenForSession queue to avoid deadlock.
 *
 * @param {string} sessionId
 * @returns {Promise<string>} Normalized https origin without trailing slash
 */
export async function getFleetApiBaseForSession(sessionId) {
  const row = getRow(sessionId);
  if (!row) {
    const err = new Error('Invalid or expired session');
    err.code = 'INVALID_SESSION';
    err.status = 401;
    throw err;
  }
  if (row.fleet_api_base) {
    return normalizeFleetApiBase(row.fleet_api_base);
  }

  const accessToken = await getAccessTokenForSession(sessionId);
  const discovered = await discoverFleetRegion(accessToken);
  const base = discovered?.fleet_api_base
    ? normalizeFleetApiBase(discovered.fleet_api_base)
    : DEFAULT_FLEET_API_BASE;
  const region = discovered?.region ?? 'unknown';
  if (!discovered) {
    console.warn('[tesla-sessions] Region discovery failed; using NA Fleet base for session', sessionId);
  }
  const now = Date.now();
  db.prepare(
    `UPDATE tesla_sessions SET region = ?, fleet_api_base = ?, updated_at = ? WHERE id = ?`,
  ).run(region, base, now, sessionId);
  return base;
}

/** Daily job: refresh every stored session (serialized per id). */
export async function refreshAllSessionsScheduled() {
  const rows = db.prepare('SELECT id FROM tesla_sessions').all();
  for (const { id } of rows) {
    try {
      await getAccessTokenForSession(id, true);
    } catch (e) {
      console.error(`[tesla-sessions] Scheduled refresh failed for session ${id}:`, e.message || e);
    }
  }
}
