import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/config/broken-link-batch", () => ({
  isChangeInPlace: (record: any) => record.in_use && record.mem_addr !== 0,
  checkDevice: vi.fn(),
  changeDevice: vi.fn(),
}));
vi.mock("../src/data/device", () => ({
  fetchInsteonALDB: vi.fn(async () => []),
  createALDBRecord: vi.fn(async () => undefined),
  changeALDBRecord: vi.fn(async () => undefined),
  writeALDB: vi.fn(async () => undefined),
  resetALDB: vi.fn(async () => undefined),
}));

import { changeDevice, checkDevice } from "../src/config/broken-link-batch";
import { createALDBRecord, writeALDB } from "../src/data/device";
import { runLinkChanges } from "../src/device/run-link-changes";

const hass = {} as any;
const changes = (address: string) => ({
  address,
  name: address,
  records: [{ mem_addr: 0, in_use: true } as any],
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(changeDevice).mockResolvedValue({ outcome: "written", written: 1 });
});

describe("runLinkChanges", () => {
  it("writes nothing when one device can't be changed now", async () => {
    vi.mocked(checkDevice).mockImplementation(async (_hass, device) =>
      device.address === "B" ? "pending" : undefined,
    );
    const plan = [changes("A"), changes("B")];
    const results = await runLinkChanges(hass, plan);
    expect(changeDevice).not.toHaveBeenCalled();
    expect(results.get(plan[1])).toEqual({ outcome: "pending" });
  });

  it("stops at the first device that isn't written", async () => {
    vi.mocked(checkDevice).mockResolvedValue(undefined);
    vi.mocked(changeDevice).mockResolvedValueOnce({ outcome: "failed", written: 0 });
    const plan = [changes("A"), changes("B")];
    const results = await runLinkChanges(hass, plan);
    expect(changeDevice).toHaveBeenCalledTimes(1);
    expect(results.has(plan[1])).toBe(false);
  });

  it("queues a battery device's changes for when it wakes, if asked", async () => {
    vi.mocked(checkDevice).mockImplementation(async (_hass, device) =>
      device.address === "REMOTE" ? "battery" : undefined,
    );
    const plan = [changes("A"), changes("REMOTE")];
    expect((await runLinkChanges(hass, plan)).get(plan[1])).toEqual({ outcome: "battery" });
    const results = await runLinkChanges(hass, plan, true);
    expect(results.get(plan[0])).toEqual({ outcome: "written", written: 1 });
    expect(results.get(plan[1])).toEqual({ outcome: "queued" });
    expect(createALDBRecord).toHaveBeenCalledWith(hass, "REMOTE", plan[1].records[0]);
    expect(writeALDB).toHaveBeenCalledWith(hass, "REMOTE");
  });
});
