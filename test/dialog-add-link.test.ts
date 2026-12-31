import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@ha/components/ha-alert", () => ({}));
vi.mock("@ha/components/ha-button", () => ({}));
vi.mock("@ha/components/ha-dialog", () => ({}));
vi.mock("@ha/components/ha-spinner", () => ({}));
vi.mock("@ha/components/ha-form/ha-form", () => ({}));
vi.mock("@ha/resources/styles", () => ({ haStyleDialog: [] }));
vi.mock("../src/device/run-link-changes", () => ({
  runLinkChanges: vi.fn(
    async (_hass: unknown, plan: any[]) =>
      new Map(
        plan.map((changes) => [changes, { outcome: "written", written: changes.records.length }]),
      ),
  ),
  runResultText: (_localize: unknown, changes: any, result: any) =>
    `${result?.outcome ?? "not started"} ${changes.records.length}`,
}));

import type { ALDBRecord } from "../src/data/device";
import { localize } from "../src/localize/localize";
import { runLinkChanges } from "../src/device/run-link-changes";
import "../src/device/dialog-add-link";

const entry = (id: string, address: string, name: string, model: string) => ({
  id,
  identifiers: [["insteon", address]],
  name,
  name_by_user: null,
  model,
});

const devices = {
  keypad: entry("keypad", "11.11.11", "Keypad", "2334-222 (0x01, 0x41)"),
  dimmer: entry("dimmer", "22.22.22", "Dimmer", "2477D (0x01, 0x20)"),
  relay: entry("relay", "33.33.33", "Relay", "2477S (0x02, 0x2a)"),
  remote: entry("remote", "44.44.44", "Remote", "2342-222 (0x00, 0x10)"),
  modem: entry("modem", "55.55.55", "Modem", "2413U (0x03, 0x15)"),
};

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

let aldb: Record<string, ALDBRecord[]>;
const finished = vi.fn();

const open = async (group = 3) => {
  const el = document.createElement("dialog-add-link") as any;
  el.hass = {
    devices,
    localize: (key: string) => key,
    callWS: vi.fn(async (msg: any) => aldb[msg.device_address] ?? []),
  };
  document.body.appendChild(el);
  await el.showDialog({
    insteon: {
      localize: (key: string, replace?: Record<string, unknown>) => localize("en", key, replace),
    },
    address: "11.11.11",
    name: "Keypad",
    group,
    battery: false,
    finished,
  });
  await el.updateComplete;
  return el;
};

const form = (el: any) => el.shadowRoot.querySelector("ha-form");
const change = async (el: any, value: object) => {
  form(el).dispatchEvent(
    new CustomEvent("value-changed", { detail: { value: { ...form(el).data, ...value } } }),
  );
  await el.updateComplete;
};
const options = (el: any) =>
  form(el)
    .schema.find((field: any) => field.name === "devices")
    .selector.select.options.map((option: any) => option.label);
const text = (el: any) => el.shadowRoot.textContent.replace(/\s+/g, " ");

beforeEach(() => {
  document.body.innerHTML = "";
  aldb = {};
  vi.mocked(runLinkChanges).mockClear();
  finished.mockClear();
});

describe("dialog-add-link", () => {
  it("offers devices that can respond, and each one's level, fade and button", async () => {
    const el = await open();
    expect(el.shadowRoot.querySelector("ha-dialog").heading).toBe("Add links from Button C");
    expect(options(el)).toEqual(["Dimmer", "Relay"]);
    await change(el, { devices: ["22.22.22", "33.33.33"] });
    const sections = form(el).schema.filter((field: any) => field.type === "expandable");
    expect(sections.map((section: any) => section.title)).toEqual(["Dimmer", "Relay"]);
    expect(sections[0].schema.map((field: any) => field.name)).toEqual(["level", "ramp"]);
    expect(sections[1].schema.map((field: any) => field.name)).toEqual(["on"]);
  });

  it("writes the responders, then this button's records, and reports the result", async () => {
    const el = await open();
    await change(el, {
      devices: ["22.22.22", "33.33.33"],
      d_222222: { level: 40, ramp: "2", on: "on", button: "1" },
      d_333333: { level: 100, ramp: "0.5", on: "off", button: "1" },
    });
    await el._planLinks();
    await el.updateComplete;
    expect(text(el)).toContain("Dimmer: 1 record");
    expect(text(el)).toContain("Keypad: 2 records");
    await el._run();
    const plan = vi.mocked(runLinkChanges).mock.calls[0][1];
    expect(plan.map((changes) => changes.address)).toEqual(["22.22.22", "33.33.33", "11.11.11"]);
    expect(plan[0].records[0]).toMatchObject({
      target: "11.11.11",
      group: 3,
      data1: 102,
      data2: 27,
    });
    expect(plan[1].records[0]).toMatchObject({ data1: 0, data2: 28 });
    expect(plan[2].records).toHaveLength(2);
    await el.updateComplete;
    expect(text(el)).toContain("written 1");
    el.closeDialog();
    expect(finished).toHaveBeenCalled();
  });

  it("links switches multi-way, each on its own button", async () => {
    const el = await open(1);
    await change(el, { mode: "multiway" });
    expect(options(el)).toEqual(["Dimmer", "Relay"]);
    await change(el, { devices: ["22.22.22"], level: 100, ramp: "0.5" });
    await el._planLinks();
    await el._run();
    const plan = vi.mocked(runLinkChanges).mock.calls[0][1];
    expect(plan).toHaveLength(2);
    expect(plan[0].records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ is_controller: true, target: "22.22.22", group: 1 }),
        expect.objectContaining({ is_controller: false, target: "22.22.22", group: 1, data3: 1 }),
      ]),
    );
  });

  it("says so when the devices are already linked, and writes nothing", async () => {
    aldb = {
      "11.11.11": [rec({ is_controller: true, target: "22.22.22", group: 3 })],
      "22.22.22": [rec({ group: 3 })],
    };
    const el = await open();
    await change(el, { devices: ["22.22.22"] });
    await el._planLinks();
    await el.updateComplete;
    expect(text(el)).toContain("already linked");
    await el._run();
    expect(runLinkChanges).not.toHaveBeenCalled();
  });
});
