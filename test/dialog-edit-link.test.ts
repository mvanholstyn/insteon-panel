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
      new Map(plan.map((changes) => [changes, { outcome: "written", written: 1 }])),
  ),
  runResultText: (_localize: unknown, _changes: any, result: any) => result?.outcome,
}));

import type { ALDBRecord } from "../src/data/device";
import { localize } from "../src/localize/localize";
import { runLinkChanges } from "../src/device/run-link-changes";
import "../src/device/dialog-edit-link";

const entry = (id: string, address: string, model: string) => ({
  id,
  identifiers: [["insteon", address]],
  name: id,
  name_by_user: null,
  model,
});

const devices = {
  keypad: entry("keypad", "11.11.11", "2334-222 (0x01, 0x41)"),
  dimmer: entry("dimmer", "22.22.22", "2477D (0x01, 0x20)"),
  relay: entry("relay", "33.33.33", "2477S (0x02, 0x2a)"),
};

const rec = (over: Partial<ALDBRecord>): ALDBRecord => ({
  mem_addr: 0x0fff,
  in_use: true,
  is_controller: false,
  highwater: false,
  group: 3,
  target: "11.11.11",
  target_name: "",
  data1: 102,
  data2: 27,
  data3: 1,
  dirty: false,
  ...over,
});

let aldb: Record<string, ALDBRecord[]>;
const finished = vi.fn();

const open = async (responder = "22.22.22") => {
  const el = document.createElement("dialog-edit-link") as any;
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
    controller: "11.11.11",
    controllerName: "Keypad",
    responder,
    responderName: "Lamp",
    group: 3,
    finished,
  });
  await el.updateComplete;
  return el;
};

const form = (el: any) => el.shadowRoot.querySelector("ha-form");
const text = (el: any) => el.shadowRoot.textContent.replace(/\s+/g, " ");

beforeEach(() => {
  document.body.innerHTML = "";
  vi.mocked(runLinkChanges).mockClear();
  finished.mockClear();
  aldb = {
    "11.11.11": [rec({ is_controller: true, target: "22.22.22", data1: 3, data2: 28, data3: 3 })],
    "22.22.22": [rec({})],
    "33.33.33": [rec({ data1: 255, data2: 28 })],
  };
});

describe("dialog-edit-link", () => {
  it("shows the responder's level and fade, and writes only it", async () => {
    const el = await open();
    expect(form(el).data).toMatchObject({ level: 40, ramp: "2" });
    expect(form(el).schema.map((field: any) => field.name)).toEqual(["level", "ramp"]);
    form(el).dispatchEvent(
      new CustomEvent("value-changed", { detail: { value: { ...form(el).data, level: 100 } } }),
    );
    await el._save();
    const plan = vi.mocked(runLinkChanges).mock.calls[0][1];
    expect(plan).toEqual([
      expect.objectContaining({
        address: "22.22.22",
        records: [
          expect.objectContaining({ mem_addr: 0x0fff, data1: 255, data2: 27, dirty: true }),
        ],
      }),
    ]);
    el.closeDialog();
    expect(finished).toHaveBeenCalled();
  });

  it("offers on or off for a relay", async () => {
    const el = await open("33.33.33");
    expect(form(el).schema.map((field: any) => field.name)).toEqual(["on"]);
    expect(form(el).data.on).toBe("on");
  });

  it("writes nothing when nothing changed", async () => {
    const el = await open();
    await el._save();
    expect(runLinkChanges).not.toHaveBeenCalled();
    expect(finished).not.toHaveBeenCalled();
  });

  it("says so when the responder has no record for the link", async () => {
    aldb["22.22.22"] = [];
    const el = await open();
    expect(text(el)).toContain("Lamp has no record for this link");
  });
});
