import type { ALDBRecord } from "../data/device";
import type { DeviceChanges } from "../config/broken-link-batch";
import { normalizeAddress } from "./registry-lookup";

export interface LinkToDelete {
  // The device whose page the link is on, and the other device.
  own: { address: string; name: string; records: ALDBRecord[] };
  other: { address: string; name: string; records: ALDBRecord[] };
  group: number;
  // Whether the own device is the controller.
  ownIsController: boolean;
  // For a responder on a keypad, the button whose record is deleted.
  button?: number;
}

const stored = (rec: ALDBRecord) => rec.in_use && !rec.dirty;

const matching = (
  records: ALDBRecord[],
  target: string,
  group: number,
  isController: boolean,
): ALDBRecord[] =>
  records.filter(
    (rec) =>
      stored(rec) &&
      rec.is_controller === isController &&
      rec.group === group &&
      normalizeAddress(rec.target) === normalizeAddress(target),
  );

const deleted = (rec: ALDBRecord): ALDBRecord => ({ ...rec, in_use: false, dirty: true });

// A link is a controller record on one device and responder records on the
// other, one per responding button. Deleting it from a responder's row deletes
// that button's record, and the controller's record only when no other button
// still responds. Deleting it from a controller's row deletes everything.
export const planLinkDeletion = (link: LinkToDelete): DeviceChanges[] => {
  const { own, other, group, ownIsController, button } = link;
  if (ownIsController) {
    return [
      {
        ...own,
        records: matching(own.records, other.address, group, true).map(deleted),
      },
      {
        ...other,
        records: matching(other.records, own.address, group, false).map(deleted),
      },
    ].filter((device) => device.records.length);
  }
  const responders = matching(own.records, other.address, group, false);
  const forButton = responders.filter((rec) => rec.data3 === button);
  const removed = forButton.length ? forButton : responders;
  const remaining = responders.length - removed.length;
  return [
    { ...own, records: removed.map(deleted) },
    {
      ...other,
      records: remaining ? [] : matching(other.records, own.address, group, true).map(deleted),
    },
  ].filter((device) => device.records.length);
};
