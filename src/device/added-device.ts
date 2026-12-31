import type { DeviceRegistryEntry } from "@ha/data/device_registry";
import type { HomeAssistant } from "@ha/types";
import { hasModemLinkGaps, modemLinkGaps } from "../config/modem-links";
import { fetchInsteonALDB, fetchInsteonDevice } from "../data/device";
import { insteonDeviceByAddress, MODEM_CAT, modemAddress } from "./registry-lookup";
import { modemLinkNeeds } from "./reporting-groups";

// Where a newly added device stands: not in Home Assistant yet, its
// settings and links still being read (or waiting for a battery device to
// wake), ready, or ready but missing links with Home Assistant.
export type AddedStatus = "registering" | "reading" | "asleep" | "ready" | "missing_links";

export interface AddedDevice {
  address: string;
  id?: string;
  name?: string;
  status: AddedStatus;
}

const fetchRegistry = async (hass: HomeAssistant): Promise<Record<string, DeviceRegistryEntry>> => {
  const entries: DeviceRegistryEntry[] = await hass.callWS({ type: "config/device_registry/list" });
  return Object.fromEntries(entries.map((entry) => [entry.id, entry]));
};

export const addedDeviceStatus = async (
  hass: HomeAssistant,
  address: string,
): Promise<AddedDevice> => {
  const registry = await fetchRegistry(hass);
  const entry = insteonDeviceByAddress(registry, address);
  if (!entry) {
    return { address, status: "registering" };
  }
  const found = { address, id: entry.id, name: entry.name_by_user || entry.name || address };
  const device = await fetchInsteonDevice(hass, entry.id);
  if (device.aldb_status !== "loaded") {
    return { ...found, status: device.is_battery ? "asleep" : "reading" };
  }
  const modem = modemAddress(registry, entry);
  if (!modem || device.cat === MODEM_CAT) {
    return { ...found, status: "ready" };
  }
  const records = await fetchInsteonALDB(hass, address);
  const gaps = modemLinkGaps(records, modemLinkNeeds(device), modem);
  return { ...found, status: hasModemLinkGaps(gaps) ? "missing_links" : "ready" };
};
