import { describe, expect, it } from "vitest";

import type { BrokenLink } from "../src/data/config";
import { isBroken, linkHealth } from "../src/device/link-health";
import type { LinkRow } from "../src/device/link-rows";

const broken = (over: Partial<BrokenLink>): BrokenLink => ({
  address: "11.11.11",
  device_name: "Office",
  mem_addr: 0x0fff,
  in_use: true,
  group: 1,
  is_controller: true,
  highwater: false,
  target: "22.22.22",
  target_name: "Hall",
  data1: 0,
  data2: 0,
  data3: 0,
  status: "missing_responder",
  ...over,
});

const row = (over: Partial<LinkRow>): LinkRow => ({
  target: "22.22.22",
  name: "Hall",
  group: 1,
  isModem: false,
  isController: true,
  pending: false,
  ...over,
});

describe("linkHealth", () => {
  it("marks a row whose record on this device is one-sided", () => {
    const health = linkHealth("11.11.11", [broken({})], []);
    expect(health.problem(row({}))).toBe("one_sided");
  });

  it("matches the address, group and direction, ignoring address format", () => {
    const health = linkHealth(
      "111111",
      [broken({ address: "11.11.11", target: "22.22.22", status: "missing_controller" })],
      [],
    );
    expect(health.problem(row({ target: "222222" }))).toBe("one_sided");
    expect(health.problem(row({ group: 2 }))).toBeUndefined();
    expect(health.problem(row({ isController: false }))).toBeUndefined();
  });

  it("ignores broken links of other devices", () => {
    const health = linkHealth("11.11.11", [broken({ address: "33.33.33" })], []);
    expect(health.problem(row({}))).toBeUndefined();
  });

  it("says when the other device isn't read yet, which isn't broken", () => {
    const health = linkHealth("11.11.11", [broken({ status: "target_db_not_loaded" })], []);
    expect(health.problem(row({}))).toBe("partner_not_read");
    expect(isBroken("partner_not_read")).toBe(false);
    expect(isBroken("one_sided")).toBe(true);
  });

  it("marks links to unknown devices", () => {
    const health = linkHealth("11.11.11", [], ["44.44.44"]);
    expect(health.problem(row({ target: "44.44.44" }))).toBe("unknown_device");
    expect(isBroken("unknown_device")).toBe(true);
  });

  it("leaves records that aren't written yet alone", () => {
    const health = linkHealth("11.11.11", [broken({})], ["22.22.22"]);
    expect(health.problem(row({ pending: true }))).toBeUndefined();
  });

  it("marks a controller on a group the device never sends as unused", () => {
    const health = linkHealth("11.11.11", [], [], [1]);
    expect(health.problem(row({ group: 5 }))).toBe("unused");
    expect(health.problem(row({ group: 1 }))).toBeUndefined();
    expect(health.problem(row({ group: 5, isController: false }))).toBeUndefined();
    expect(health.problem(row({ group: 5, isModem: true }))).toBeUndefined();
    expect(isBroken("unused")).toBe(false);
  });

  it("prefers a broken or unknown link over unused, and needs the groups", () => {
    const health = linkHealth("11.11.11", [broken({ group: 5 })], ["44.44.44"], [1]);
    expect(health.problem(row({ group: 5 }))).toBe("one_sided");
    expect(health.problem(row({ group: 5, target: "44.44.44" }))).toBe("unknown_device");
    expect(linkHealth("11.11.11", [], []).problem(row({ group: 5 }))).toBeUndefined();
  });
});
