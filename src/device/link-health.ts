import type { BrokenLink } from "../data/config";
import type { ALDBRecord } from "../data/device";
import type { LinkRow } from "./link-rows";
import { normalizeAddress } from "./registry-lookup";

// Why a link on a device's page can't work, from the broken-links check.
// An unused record is a controller on a group the device never sends, so it
// does nothing even if the other device has its half.
export type LinkProblem = "one_sided" | "partner_not_read" | "unknown_device" | "unused";

export interface LinkHealth {
  problem: (row: LinkRow) => LinkProblem | undefined;
}

const key = (target: string, group: number, isController: boolean): string =>
  [normalizeAddress(target), group, isController ? "c" : "r"].join(":");

// The broken links and unknown devices are for every device. Keep the ones
// whose record is on this device, so each row can be looked up.
export const linkHealth = (
  address: string,
  broken: BrokenLink[],
  unknownDevices: string[],
  // The groups this device sends on; empty when not known.
  sends: number[] = [],
): LinkHealth => {
  const own = normalizeAddress(address);
  const problems = new Map<string, LinkProblem>();
  broken
    .filter((link) => normalizeAddress(link.address) === own)
    .forEach((link) => {
      problems.set(
        key(link.target, link.group, link.is_controller),
        link.status === "target_db_not_loaded" ? "partner_not_read" : "one_sided",
      );
    });
  const unknown = new Set(unknownDevices.map(normalizeAddress));
  return {
    problem: (row) => {
      if (row.pending) {
        // Not on the device yet, so the check says nothing about it.
        return undefined;
      }
      if (unknown.has(normalizeAddress(row.target))) {
        return "unknown_device";
      }
      const problem = problems.get(key(row.target, row.group, row.isController));
      if (problem) {
        return problem;
      }
      if (row.isController && !row.isModem && sends.length && !sends.includes(row.group)) {
        return "unused";
      }
      return undefined;
    },
  };
};

// Problems that need fixing; a partner that isn't read yet may be fine. An
// unused link does no harm, but it's still wrong.
export const isBroken = (problem?: LinkProblem): boolean =>
  problem === "one_sided" || problem === "unknown_device" || problem === "unused";

// How many of each device's links are broken, by address. Links to unknown
// devices and unused links are found in each device's records; a device's
// unused links need the groups it sends, and the modem's address.
export const brokenCounts = (
  broken: BrokenLink[],
  unknownDevices: string[],
  recordsByAddress: Record<string, ALDBRecord[]> = {},
  sendsByAddress: Record<string, number[]> = {},
  modem?: string,
): Record<string, number> => {
  const counts: Record<string, number> = {};
  const add = (address: string) => {
    const own = normalizeAddress(address);
    counts[own] = (counts[own] ?? 0) + 1;
  };
  broken
    .filter((link) => link.status !== "target_db_not_loaded")
    .forEach((link) => add(link.address));
  const unknown = new Set(unknownDevices.map(normalizeAddress));
  const reported = new Set(
    broken.map((link) =>
      [normalizeAddress(link.address), normalizeAddress(link.target), link.group].join("/"),
    ),
  );
  const sendsOf = new Map(
    Object.entries(sendsByAddress).map(([address, sends]) => [normalizeAddress(address), sends]),
  );
  Object.entries(recordsByAddress).forEach(([address, records]) => {
    const own = normalizeAddress(address);
    const sends = sendsOf.get(own) ?? [];
    records
      .filter((rec) => rec.in_use && !rec.dirty)
      .forEach((rec) => {
        const target = normalizeAddress(rec.target);
        if (unknown.has(target)) {
          add(address);
        } else if (
          rec.is_controller &&
          sends.length &&
          !sends.includes(rec.group) &&
          target !== normalizeAddress(modem ?? "") &&
          !reported.has([own, target, rec.group].join("/"))
        ) {
          add(address);
        }
      });
  });
  return counts;
};
