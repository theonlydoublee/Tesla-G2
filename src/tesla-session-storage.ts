/** Bridge localStorage key: server session UUID (tokens live on server only). */
export const STORAGE_KEY_SESSION_ID = 'tesla_session_id';

/** Mirror of server session region (e.g. eu, na) for debugging/UI. */
export const STORAGE_KEY_FLEET_REGION = 'tesla_fleet_region';

/** Mirror of resolved Fleet API origin for this session. */
export const STORAGE_KEY_FLEET_API_BASE = 'tesla_fleet_api_base';

/** JSON `{ "order": string[] }` — enabled glasses command ids in display order (`ControlAction.id`). */
export const STORAGE_KEY_GLASSES_COMMAND_ORDER = 'tesla_glasses_command_order';

/** `imperial` | `metric` — distance/temp display on glasses main pane. */
export const STORAGE_KEY_DISPLAY_UNITS = 'tesla_display_units';

/** Plain VIN for the dashboard widget query. The widget cannot read the JSON vehicle record. */
export const STORAGE_KEY_WIDGET_VIN = 'tesla_widget_vin';

/** Plain car name for the dashboard widget. The widget cannot read the JSON vehicle record. */
export const STORAGE_KEY_WIDGET_NAME = 'tesla_widget_name';

type WidgetStorage = { setLocalStorage: (key: string, value: string) => Promise<boolean> };

export async function writeWidgetVin(
  bridge: WidgetStorage,
  vin: string | null | undefined,
): Promise<void> {
  try {
    const ok = await bridge.setLocalStorage(STORAGE_KEY_WIDGET_VIN, vin?.trim() ?? '');
    if (!ok) console.warn('[Tesla] widget VIN was not saved');
  } catch {
    // ignore
  }
}

export async function writeWidgetName(
  bridge: WidgetStorage,
  name: string | null | undefined,
): Promise<void> {
  const trimmed = name?.replace(/\s+/g, ' ').trim() ?? '';
  if (!trimmed || /^unnamed$/i.test(trimmed)) return;
  try {
    const ok = await bridge.setLocalStorage(STORAGE_KEY_WIDGET_NAME, trimmed.slice(0, 24));
    if (!ok) console.warn('[Tesla] widget name was not saved');
  } catch {
    // ignore
  }
}

export async function writeWidgetIdentity(
  bridge: WidgetStorage,
  vin: string | null | undefined,
  name: string | null | undefined,
): Promise<void> {
  await writeWidgetVin(bridge, vin);
  await writeWidgetName(bridge, name);
}

export async function clearWidgetIdentity(bridge: WidgetStorage): Promise<void> {
  await writeWidgetVin(bridge, '');
  try {
    await bridge.setLocalStorage(STORAGE_KEY_WIDGET_NAME, '');
  } catch {
    // ignore
  }
}

/** `1` = commands list expanded, `0` = collapsed — dashboard Glasses Commands section. */
export const STORAGE_KEY_GLASSES_COMMANDS_LIST_VISIBLE = 'tesla_glasses_commands_list_visible';
