import type { ALDBRecord } from "../data/device";
import { RAMP_RATE_SECONDS } from "../data/device";
import type { PlateLayout } from "./plate-layout";
import { plateGroups } from "./plate-layout";
import { normalizeAddress } from "./registry-lookup";

const DIMMABLE_CAT = 0x01;
const SWITCHED_CAT = 0x02;

const SECONDS_BY_RATE = new Map(
  Object.entries(RAMP_RATE_SECONDS).map(([seconds, rate]) => [rate, seconds]),
);

type Localize = (key: string, replace?: Record<string, unknown>) => string;

export type LinkData = Pick<ALDBRecord, "data1" | "data2" | "data3">;

// The button a responder record acts on; 0 means the first.
const responderButton = (data: LinkData): number => data.data3 || 1;

// Whether a responder record drives the device's load. On a keypad or a
// FanLinc only one button does; the others light an LED or run the fan, so
// their level and ramp don't mean what they say.
export const drivesLoad = (
  data: LinkData,
  layout: PlateLayout | undefined,
  loadButton = 1,
): boolean => {
  if (!layout || plateGroups(layout).length < 2) {
    return true;
  }
  if (layout.startsWith("keypad") || layout === "fanlinc") {
    return responderButton(data) === loadButton;
  }
  return true;
};

// What a responder does when its controller turns on: a dimmer goes to a
// level at a ramp rate, an on/off device turns on or off.
export const levelText = (
  cat: number | undefined,
  data: LinkData | undefined,
  localize: Localize,
): string | undefined => {
  if (!data) {
    return undefined;
  }
  if (cat === DIMMABLE_CAT) {
    const level = localize("device.overview.pane.level", {
      level: Math.round((data.data1 / 255) * 100),
    });
    const seconds = SECONDS_BY_RATE.get(data.data2);
    if (!seconds) {
      return level;
    }
    // The slowest rates are whole minutes.
    const ramp =
      Number(seconds) >= 60
        ? localize("device.overview.pane.ramp_minutes", { minutes: Number(seconds) / 60 })
        : localize("device.overview.pane.ramp", { seconds });
    return `${level} · ${ramp}`;
  }
  if (cat === SWITCHED_CAT) {
    return localize(
      data.data1 ? "device.overview.pane.turns_on" : "device.overview.pane.turns_off",
    );
  }
  return undefined;
};

// The responder record that drives the load, among those a device holds for
// a controller and group.
export const loadRecord = (
  records: ALDBRecord[] | undefined,
  controller: string,
  group: number,
  layout: PlateLayout | undefined,
): ALDBRecord | undefined =>
  (records ?? []).find(
    (rec) =>
      rec.in_use &&
      !rec.is_controller &&
      rec.group === group &&
      normalizeAddress(rec.target) === normalizeAddress(controller) &&
      drivesLoad(rec, layout),
  );
