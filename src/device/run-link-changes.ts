import type { HomeAssistant } from "@ha/types";
import type { DeviceChanges, DeviceResult } from "../config/broken-link-batch";
import { changeDevice, checkDevice } from "../config/broken-link-batch";

export type RunResults = Map<DeviceChanges, DeviceResult>;

type Localize = (key: string, replace?: Record<string, unknown>) => string;

// Writes a link's devices one after the other. Every device is checked first,
// and nothing is written if one can't be changed now; the run stops at the
// first device that isn't written, so a link is never left half done by
// more than one device.
export const runLinkChanges = async (
  hass: HomeAssistant,
  plan: DeviceChanges[],
): Promise<RunResults> => {
  const results: RunResults = new Map();
  const reasons = await Promise.all(plan.map((changes) => checkDevice(hass, changes)));
  const skipped = plan.findIndex((_changes, index) => reasons[index]);
  if (skipped >= 0) {
    results.set(plan[skipped], { outcome: reasons[skipped]! });
    return results;
  }
  for (const changes of plan) {
    // eslint-disable-next-line no-await-in-loop
    const result = await changeDevice(hass, changes);
    results.set(changes, result);
    if (result.outcome !== "written") {
      break;
    }
  }
  return results;
};

// What happened on one device, for the summary shown after a run.
export const runResultText = (
  localize: Localize,
  changes: DeviceChanges,
  result: DeviceResult | undefined,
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
