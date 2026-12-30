import { describe, expect, it } from "vitest";

import type { ALDBRecord } from "../src/data/device";
import { planLinkDeletion } from "../src/device/delete-link";

const rec = (over: Partial<ALDBRecord>): ALDBRecord => ({
  mem_addr: 0x0fff,
  in_use: true,
  is_controller: false,
  highwater: false,
  group: 1,
  target: "22.22.22",
  target_name: "",
  data1: 255,
  data2: 28,
  data3: 1,
  dirty: false,
  ...over,
});

const OWN = "11.11.11";
const OTHER = "22.22.22";

describe("planLinkDeletion", () => {
  it("deletes both halves from the controller's side, every responding button", () => {
    const controller = rec({ is_controller: true, target: OTHER, mem_addr: 4095 });
    const a = rec({ target: OWN, data3: 1, mem_addr: 4087 });
    const c = rec({ target: OWN, data3: 3, mem_addr: 4079 });
    const plan = planLinkDeletion({
      own: {
        address: OWN,
        name: "Office",
        records: [controller, rec({ is_controller: true, group: 2, target: OTHER })],
      },
      other: { address: OTHER, name: "Keypad", records: [a, c, rec({ target: "33.33.33" })] },
      group: 1,
      ownIsController: true,
    });
    expect(plan.map((device) => device.address)).toEqual([OWN, OTHER]);
    expect(plan[0].records.map((r) => [r.mem_addr, r.in_use, r.dirty])).toEqual([
      [4095, false, true],
    ]);
    expect(plan[1].records.map((r) => r.mem_addr)).toEqual([4087, 4079]);
  });

  it("deletes one button's responder and keeps the controller while another button responds", () => {
    const a = rec({ target: OTHER, data3: 1, mem_addr: 4087 });
    const c = rec({ target: OTHER, data3: 3, mem_addr: 4079 });
    const plan = planLinkDeletion({
      own: { address: OWN, name: "Keypad", records: [a, c] },
      other: {
        address: OTHER,
        name: "Office",
        records: [rec({ is_controller: true, target: OWN })],
      },
      group: 1,
      ownIsController: false,
      button: 3,
    });
    expect(plan.map((device) => device.address)).toEqual([OWN]);
    expect(plan[0].records.map((r) => r.mem_addr)).toEqual([4079]);
  });

  it("deletes the controller with the last responding record", () => {
    const controller = rec({ is_controller: true, target: OWN, mem_addr: 4095 });
    const plan = planLinkDeletion({
      own: { address: OWN, name: "Bathroom", records: [rec({ target: OTHER, data3: 1 })] },
      other: { address: OTHER, name: "Office", records: [controller] },
      group: 1,
      ownIsController: false,
      button: 1,
    });
    expect(plan.map((device) => device.address)).toEqual([OWN, OTHER]);
    expect(plan[1].records.map((r) => r.mem_addr)).toEqual([4095]);
  });

  it("ignores records not in use or not written yet, and leaves out devices with nothing to do", () => {
    const plan = planLinkDeletion({
      own: { address: OWN, name: "Office", records: [rec({ is_controller: true, target: OTHER })] },
      other: {
        address: OTHER,
        name: "Hall",
        records: [rec({ target: OWN, in_use: false }), rec({ target: OWN, dirty: true })],
      },
      group: 1,
      ownIsController: true,
    });
    expect(plan.map((device) => device.address)).toEqual([OWN]);
  });
});
