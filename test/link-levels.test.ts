import { describe, expect, it } from "vitest";

import type { ALDBRecord } from "../src/data/device";
import { drivesLoad, levelText, loadRecord } from "../src/device/link-levels";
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

  it("gives slow ramps in minutes", () => {
    expect(levelText(0x01, rec({ data1: 255, data2: 1 }), t)).toBe("100% · 8 min");
    expect(levelText(0x01, rec({ data1: 255, data2: 11 }), t)).toBe("100% · 1.5 min");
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

describe("drivesLoad", () => {
  it("counts every record on a single-load device", () => {
    expect(drivesLoad(rec({ data3: 0 }), "paddle_bar")).toBe(true);
    expect(drivesLoad(rec({ data3: 3 }), undefined)).toBe(true);
  });

  it("on a keypad, counts only the load button, with 0 meaning button 1", () => {
    expect(drivesLoad(rec({ data3: 0 }), "keypad_6")).toBe(true);
    expect(drivesLoad(rec({ data3: 1 }), "keypad_8")).toBe(true);
    expect(drivesLoad(rec({ data3: 3 }), "keypad_8")).toBe(false);
    expect(drivesLoad(rec({ data3: 3 }), "keypad_i3_4", 3)).toBe(true);
    expect(drivesLoad(rec({ data3: 1 }), "keypad_i3_4", 3)).toBe(false);
  });

  it("on a FanLinc, counts the light, not the fan", () => {
    expect(drivesLoad(rec({ data3: 1 }), "fanlinc")).toBe(true);
    expect(drivesLoad(rec({ data3: 2 }), "fanlinc")).toBe(false);
  });
});

describe("loadRecord", () => {
  it("finds the responder record for the controller and group that drives the load", () => {
    const led = rec({ data3: 3 });
    const load = rec({ data3: 0 });
    const records = [
      rec({ is_controller: true }),
      rec({ group: 2 }),
      rec({ target: "22.22.22" }),
      rec({ in_use: false }),
      led,
      load,
    ];
    expect(loadRecord(records, "111111", 1, "keypad_6")).toBe(load);
    expect(loadRecord([led], "11.11.11", 1, "keypad_6")).toBeUndefined();
    expect(loadRecord([led], "11.11.11", 1, "paddle_bar")).toBe(led);
    expect(loadRecord(undefined, "11.11.11", 1, undefined)).toBeUndefined();
  });
});
