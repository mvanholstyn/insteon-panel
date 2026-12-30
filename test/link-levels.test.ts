import { describe, expect, it } from "vitest";

import type { ALDBRecord } from "../src/data/device";
import { levelText, responderRecord } from "../src/device/link-levels";
import { localize } from "../src/localize/localize";

const t = (key: string, replace?: Record<string, unknown>) => localize("en", key, replace);

const rec = (over: Partial<ALDBRecord>): ALDBRecord => ({
  mem_addr: 0x0fff,
  in_use: true,
  is_controller: false,
  highwater: false,
  group: 1,
  target: "11.11.11",
  target_name: "",
  data1: 255,
  data2: 28,
  data3: 1,
  dirty: false,
  ...over,
});

describe("levelText", () => {
  it("gives a dimmer's level and ramp", () => {
    expect(levelText(0x01, rec({ data1: 102, data2: 27 }), t)).toBe("40% · 2 s");
    expect(levelText(0x01, rec({ data1: 255, data2: 28 }), t)).toBe("100% · 0.5 s");
  });

  it("leaves out a ramp rate it doesn't know", () => {
    expect(levelText(0x01, rec({ data1: 0, data2: 0 }), t)).toBe("0%");
  });

  it("says whether an on/off device turns on or off", () => {
    expect(levelText(0x02, rec({ data1: 255 }), t)).toBe("Turns on");
    expect(levelText(0x02, rec({ data1: 0 }), t)).toBe("Turns off");
  });

  it("says nothing for other devices or without a record", () => {
    expect(levelText(0x07, rec({}), t)).toBeUndefined();
    expect(levelText(0x01, undefined, t)).toBeUndefined();
  });
});

describe("responderRecord", () => {
  it("finds the responder record for the controller and group, preferring the button", () => {
    const one = rec({ data3: 1 });
    const two = rec({ data3: 2 });
    const records = [
      rec({ is_controller: true }),
      rec({ group: 2 }),
      rec({ target: "22.22.22" }),
      rec({ in_use: false }),
      one,
      two,
    ];
    expect(responderRecord(records, "111111", 1, 2)).toBe(two);
    expect(responderRecord(records, "11.11.11", 1)).toBe(one);
    expect(responderRecord(undefined, "11.11.11", 1)).toBeUndefined();
  });
});
