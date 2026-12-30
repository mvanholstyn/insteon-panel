import type { ALDBRecord } from "../data/device";
import { RAMP_RATE_SECONDS } from "../data/device";
import { normalizeAddress } from "./registry-lookup";

const DIMMABLE_CAT = 0x01;
const SWITCHED_CAT = 0x02;

const SECONDS_BY_RATE = new Map(
  Object.entries(RAMP_RATE_SECONDS).map(([seconds, rate]) => [rate, seconds]),
);

type Localize = (key: string, replace?: Record<string, unknown>) => string;

// What a responder does when its controller turns on: a dimmer goes to a
// level at a ramp rate, an on/off device turns on or off.
export const levelText = (
  cat: number | undefined,
  record: ALDBRecord | undefined,
  localize: Localize,
): string | undefined => {
  if (!record) {
    return undefined;
  }
  if (cat === DIMMABLE_CAT) {
    const level = localize("device.overview.pane.level", {
      level: Math.round((record.data1 / 255) * 100),
    });
    const seconds = SECONDS_BY_RATE.get(record.data2);
    return seconds ? `${level} · ${localize("device.overview.pane.ramp", { seconds })}` : level;
  }
  if (cat === SWITCHED_CAT) {
    return localize(
      record.data1 ? "device.overview.pane.turns_on" : "device.overview.pane.turns_off",
    );
  }
  return undefined;
};

// The responder record for a link: on the device that responds, pointing at
// the controller, on the controller's group. A keypad has one per button
// (data3), so the one for the button shown is preferred.
export const responderRecord = (
  records: ALDBRecord[] | undefined,
  controller: string,
  group: number,
  button?: number,
): ALDBRecord | undefined => {
  const matches = (records ?? []).filter(
    (rec) =>
      rec.in_use &&
      !rec.is_controller &&
      rec.group === group &&
      normalizeAddress(rec.target) === normalizeAddress(controller),
  );
  return matches.find((rec) => rec.data3 === button) ?? matches[0];
};
