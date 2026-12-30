import type { BrokenLink } from "../data/config";
import type { LinkRow } from "./link-rows";
import { normalizeAddress } from "./registry-lookup";

// Why a link on a device's page can't work, from the broken-links check.
export type LinkProblem = "one_sided" | "partner_not_read" | "unknown_device";

export interface LinkHealth {
  problem: (row: LinkRow) => LinkProblem | undefined;
  // The broken link behind a one-sided row, which a fix can act on.
  brokenLink: (row: LinkRow) => BrokenLink | undefined;
}

const key = (target: string, group: number, isController: boolean): string =>
  [normalizeAddress(target), group, isController ? "c" : "r"].join(":");

// The broken links and unknown devices are for every device. Keep the ones
// whose record is on this device, so each row can be looked up.
export const linkHealth = (
  address: string,
  broken: BrokenLink[],
  unknownDevices: string[],
): LinkHealth => {
  const own = normalizeAddress(address);
  const links = new Map<string, BrokenLink>();
  broken
    .filter((link) => normalizeAddress(link.address) === own)
    .forEach((link) => {
      links.set(key(link.target, link.group, link.is_controller), link);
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
      const link = links.get(key(row.target, row.group, row.isController));
      if (!link) {
        return undefined;
      }
      return link.status === "target_db_not_loaded" ? "partner_not_read" : "one_sided";
    },
    brokenLink: (row) => {
      if (row.pending) {
        return undefined;
      }
      const link = links.get(key(row.target, row.group, row.isController));
      return link && link.status !== "target_db_not_loaded" ? link : undefined;
    },
  };
};

// Problems that need fixing; a partner that isn't read yet may be fine.
export const isBroken = (problem?: LinkProblem): boolean =>
  problem === "one_sided" || problem === "unknown_device";
