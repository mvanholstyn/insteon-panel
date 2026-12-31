import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@ha/components/ha-alert", () => ({}));
vi.mock("@ha/components/ha-button", () => ({}));
vi.mock("@ha/components/ha-code-editor", () => ({}));
vi.mock("@ha/components/ha-dialog", () => ({
  createCloseHeading: (_hass: unknown, title: string) => title,
}));
vi.mock("@ha/components/ha-form/ha-form", () => ({}));
vi.mock("@ha/resources/styles", () => ({ haStyleDialog: [] }));
vi.mock("@ha/common/navigate", () => ({ navigate: vi.fn() }));

import { navigate } from "@ha/common/navigate";
import type { ALDBRecord } from "../src/data/device";
import { localize } from "../src/localize/localize";
import { addedDeviceStatus } from "../src/device/added-device";
import "../src/device/dialog-insteon-adding-device";

const MODEM = "AA.BB.CC";
const LAMP = "1A.00.01";

const entry = (id: string, address: string, model: string, over: object = {}) => ({
  id,
  identifiers: [["insteon", address]],
  name: id,
  name_by_user: null,
  model,
  via_device_id: null,
  ...over,
});

const rec = (over: Partial<ALDBRecord>): ALDBRecord => ({
  mem_addr: 0x0fff,
  in_use: true,
  is_controller: true,
  highwater: false,
  group: 1,
  target: MODEM,
  target_name: "",
  data1: 3,
  data2: 28,
  data3: 1,
  dirty: false,
  ...over,
});

let registry: any[];
let device: any;
let records: ALDBRecord[];

const callWS = vi.fn(async (msg: any) => {
  switch (msg.type) {
    case "config/device_registry/list":
      return registry;
    case "insteon/device/get":
      return device;
    case "insteon/aldb/get":
      return records;
    case "insteon/aldb/add_default_links":
      records = [rec({}), rec({ is_controller: false, group: 0 })];
      return undefined;
    default:
      return undefined;
  }
});

const hass = () =>
  ({
    callWS,
    connection: {
      subscribeMessage: vi.fn(async (callback: (message: any) => void) => {
        (hass as any).send = callback;
        return async () => {};
      }),
    },
    localize: (key: string) => key,
  }) as any;

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = "";
  callWS.mockClear();
  registry = [entry("modem", MODEM, "2413U (0x03, 0x15)")];
  device = { aldb_status: "loading", is_battery: false, cat: 0x01, subcat: 0x20 };
  records = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("addedDeviceStatus", () => {
  it("follows a device from Home Assistant setting it up to ready", async () => {
    const h = hass();
    expect((await addedDeviceStatus(h, LAMP)).status).toBe("registering");
    registry.push(entry("lamp", LAMP, "2477D (0x01, 0x20)"));
    expect(await addedDeviceStatus(h, LAMP)).toEqual({
      address: LAMP,
      id: "lamp",
      name: "lamp",
      status: "reading",
    });
    device.aldb_status = "loaded";
    expect((await addedDeviceStatus(h, LAMP)).status).toBe("missing_links");
    records = [rec({}), rec({ is_controller: false, group: 0 })];
    expect((await addedDeviceStatus(h, LAMP)).status).toBe("ready");
  });

  it("says a battery device is read when it wakes", async () => {
    registry.push(entry("remote", LAMP, "2342-222 (0x00, 0x10)"));
    device = { aldb_status: "unknown", is_battery: true, cat: 0x00, subcat: 0x10 };
    expect((await addedDeviceStatus(hass(), LAMP)).status).toBe("asleep");
  });
});

const open = async (address = "", addAnother?: () => void) => {
  const el = document.createElement("dialog-insteon-adding-device") as any;
  const h = hass();
  document.body.appendChild(el);
  await el.showDialog({
    hass: h,
    insteon: {
      localize: (key: string, replace?: Record<string, unknown>) => localize("en", key, replace),
    },
    address,
    multiple: false,
    title: "Adding",
    addAnother,
  });
  await vi.advanceTimersByTimeAsync(0);
  await el.updateComplete;
  return { el, send: (message: any) => (hass as any).send(message) };
};

const text = (el: any) => el.shadowRoot.textContent.replace(/\s+/g, " ");

describe("dialog-insteon-adding-device", () => {
  it("shows each added device until it's read, and adds missing default links", async () => {
    const { el, send } = await open();
    send({ type: "device_added", address: LAMP });
    await el.updateComplete;
    expect(text(el)).toContain("Setting it up in Home Assistant");
    registry.push(entry("lamp", LAMP, "2477D (0x01, 0x20)"));
    await vi.advanceTimersByTimeAsync(5000);
    await el.updateComplete;
    expect(text(el)).toContain("Reading its settings and links");
    device.aldb_status = "loaded";
    await vi.advanceTimersByTimeAsync(5000);
    await el.updateComplete;
    expect(text(el)).toContain("Home Assistant can't control it");
    const buttons = [...el.shadowRoot.querySelectorAll(".added ha-button")] as HTMLElement[];
    buttons.find((button) => button.textContent!.includes("Add default links"))!.click();
    await vi.advanceTimersByTimeAsync(0);
    await el.updateComplete;
    expect(text(el)).toContain("Ready");
    el.shadowRoot.querySelector(".added ha-button[appearance=plain]")!.click();
    expect(navigate).toHaveBeenCalledWith("/insteon/device/overview/lamp");
  });

  it("asks for the set button when the device at an address doesn't answer", async () => {
    const { el } = await open("1A.00.01");
    expect(text(el)).not.toContain("hasn't answered");
    await vi.advanceTimersByTimeAsync(60000);
    await el.updateComplete;
    expect(text(el)).toContain("hasn't answered");
  });

  it("offers to add another once linking stops", async () => {
    const addAnother = vi.fn();
    const { el, send } = await open("", addAnother);
    expect(text(el)).not.toContain("Add another");
    send({ type: "linking_stopped", address: "" });
    await el.updateComplete;
    const another = [...el.shadowRoot.querySelectorAll("ha-button")].find((button: any) =>
      button.textContent.includes("Add another"),
    ) as HTMLElement;
    another.click();
    expect(addAnother).toHaveBeenCalled();
  });
});
