import type { HomeAssistant } from "@ha/types";
import type { DeviceChanges, DeviceResult } from "../config/broken-link-batch";
import { changeDevice, checkDevice, isChangeInPlace } from "../config/broken-link-batch";
import type { ALDBRecord } from "../data/device";
import {
  changeALDBRecord,
  createALDBRecord,
  fetchInsteonALDB,
  resetALDB,
  writeALDB,
} from "../data/device";

export type RunResult = DeviceResult | { outcome: "queued" };

export type RunResults = Map<DeviceChanges, RunResult>;

// A battery device sleeps, so its changes are left with the backend, which
// writes them when the device next wakes. Nothing can be read back to check.
const queueChanges = async (hass: HomeAssistant, changes: DeviceChanges): Promise<RunResult> => {
  try {
    const records: ALDBRecord[] = await fetchInsteonALDB(hass, changes.address);
    if (records.some((record) => record.dirty)) {
      return { outcome: "pending" };
    }
    for (const record of changes.records) {
      const change =
        record.in_use && !isChangeInPlace(record) ? createALDBRecord : changeALDBRecord;
      // eslint-disable-next-line no-await-in-loop
      await change(hass, changes.address, record);
    }
    await writeALDB(hass, changes.address);
    return { outcome: "queued" };
  } catch (_err) {
    await resetALDB(hass, changes.address).catch(() => undefined);
    return { outcome: "failed", written: 0 };
  }
};

type Localize = (key: string, replace?: Record<string, unknown>) => string;

// Writes a link's devices one after the other. Every device is checked first,
// and nothing is written if one can't be changed now; the run stops at the
// first device that isn't written, so a link is never left half done by
// more than one device.
//
// With queueBattery, a battery device's changes are queued for when it wakes
// instead of refusing it; put such a device last in the plan.
export const runLinkChanges = async (
  hass: HomeAssistant,
  plan: DeviceChanges[],
  queueBattery = false,
): Promise<RunResults> => {
  const results: RunResults = new Map();
  const reasons = await Promise.all(plan.map((changes) => checkDevice(hass, changes)));
  const queued = (index: number) => queueBattery && reasons[index] === "battery";
  const skipped = plan.findIndex((_changes, index) => reasons[index] && !queued(index));
  if (skipped >= 0) {
    results.set(plan[skipped], { outcome: reasons[skipped]! });
    return results;
  }
  for (const [index, changes] of plan.entries()) {
    const result = queued(index)
      ? // eslint-disable-next-line no-await-in-loop
        await queueChanges(hass, changes)
      : // eslint-disable-next-line no-await-in-loop
        await changeDevice(hass, changes);
    results.set(changes, result);
    if (result.outcome !== "written" && result.outcome !== "queued") {
      break;
    }
  }
  return results;
};

// What happened on one device, for the summary shown after a run.
export const runResultText = (
  localize: Localize,
  changes: DeviceChanges,
  result: RunResult | undefined,
  written: "create" | "delete" | "written",
): string => {
  if (!result) {
    return localize("utils.broken_links.batch.result.not_started");
  }
  if (result.outcome === "written") {
    return localize("utils.broken_links.batch.result." + written, { count: result.written });
  }
  return localize("utils.broken_links.batch.result." + result.outcome, {
    written: "written" in result ? result.written : 0,
    total: changes.records.length,
  });
};
