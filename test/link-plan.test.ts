import { describe, expect, it } from "vitest";
import type { ALDBRecord } from "../src/data/device";
import { levelData, planAddLinks, planMultiway } from "../src/device/link-plan";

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

const device = (address: string, records: ALDBRecord[] = []) => ({
  address,
  name: "Device " + address,
  records,
});

describe("levelData", () => {
  it("scales a dimmer's level and turns an on/off device on at any level", () => {
    expect(levelData(40, true)).toBe(102);
    expect(levelData(100, true)).toBe(255);
    expect(levelData(150, true)).toBe(255);
    expect(levelData(40, false)).toBe(255);
    expect(levelData(0, false)).toBe(0);
  });
});

describe("planAddLinks", () => {
  it("writes the responders first, then the controller's records", () => {
    const plan = planAddLinks(device("11.11.11"), 3, [
      { ...device("22.22.22"), data1: 102, data2: 27, data3: 1 },
      { ...device("33.33.33"), data1: 255, data2: 28, data3: 4 },
    ]);
    expect(plan.map((changes) => changes.address)).toEqual(["22.22.22", "33.33.33", "11.11.11"]);
    expect(plan[0].records).toEqual([
      expect.objectContaining({
        mem_addr: 0,
        is_controller: false,
        target: "11.11.11",
        group: 3,
        data1: 102,
        data2: 27,
        data3: 1,
      }),
    ]);
    expect(plan[1].records[0]).toMatchObject({ data3: 4 });
    expect(plan[2].records).toEqual([
      expect.objectContaining({
        is_controller: true,
        target: "22.22.22",
        group: 3,
        data1: 3,
        data2: 28,
        data3: 3,
      }),
      expect.objectContaining({ is_controller: true, target: "33.33.33", group: 3 }),
    ]);
  });

  it("keeps what's already there, and changes a responder's data in place", () => {
    const controller = device("11.11.11", [
      rec({ is_controller: true, target: "22.22.22", group: 3 }),
    ]);
    const same = device("22.22.22", [rec({ group: 3, data1: 102, data2: 27 })]);
    const other = device("33.33.33", [rec({ mem_addr: 0x0ff7, group: 3, data1: 255 })]);
    const plan = planAddLinks(controller, 3, [
      { ...same, data1: 102, data2: 27, data3: 1 },
      { ...other, data1: 51, data2: 28, data3: 1 },
    ]);
    expect(plan.map((changes) => changes.address)).toEqual(["33.33.33", "11.11.11"]);
    expect(plan[0].records).toEqual([
      expect.objectContaining({ mem_addr: 0x0ff7, in_use: true, data1: 51, dirty: true }),
    ]);
    expect(plan[1].records).toEqual([expect.objectContaining({ target: "33.33.33" })]);
  });

  it("ignores deleted and pending records", () => {
    const controller = device("11.11.11", [
      rec({ is_controller: true, target: "22.22.22", in_use: false }),
      rec({ is_controller: true, target: "22.22.22", dirty: true }),
    ]);
    const plan = planAddLinks(controller, 1, [
      { ...device("22.22.22"), data1: 255, data2: 28, data3: 1 },
    ]);
    expect(plan[1].records).toEqual([expect.objectContaining({ mem_addr: 0, target: "22.22.22" })]);
  });
});

describe("planMultiway", () => {
  it("has each switch control and follow every other, on its own button", () => {
    const plan = planMultiway([
      { ...device("11.11.11"), group: 1, data1: 255, data2: 28 },
      { ...device("22.22.22"), group: 3, data1: 255, data2: 28 },
      { ...device("33.33.33"), group: 1, data1: 255, data2: 28 },
    ]);
    expect(plan).toHaveLength(3);
    const keypad = plan[1].records;
    expect(keypad).toHaveLength(4);
    expect(keypad).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ is_controller: true, target: "11.11.11", group: 3 }),
        expect.objectContaining({ is_controller: true, target: "33.33.33", group: 3 }),
        expect.objectContaining({ is_controller: false, target: "11.11.11", group: 1, data3: 3 }),
        expect.objectContaining({ is_controller: false, target: "33.33.33", group: 1, data3: 3 }),
      ]),
    );
    expect(plan[0].records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ is_controller: false, target: "22.22.22", group: 3, data3: 1 }),
      ]),
    );
  });

  it("changes nothing when run again", () => {
    const first = planMultiway([
      { ...device("11.11.11"), group: 1, data1: 255, data2: 28 },
      { ...device("22.22.22"), group: 1, data1: 255, data2: 28 },
    ]);
    const stored = (address: string) =>
      first
        .find((changes) => changes.address === address)!
        .records.map((record, index) => ({
          ...record,
          mem_addr: 0x0fff - index * 8,
          dirty: false,
        }));
    expect(
      planMultiway([
        { ...device("11.11.11", stored("11.11.11")), group: 1, data1: 255, data2: 28 },
        { ...device("22.22.22", stored("22.22.22")), group: 1, data1: 255, data2: 28 },
      ]),
    ).toEqual([]);
  });
});
