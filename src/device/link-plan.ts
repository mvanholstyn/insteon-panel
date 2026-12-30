import type { DeviceChanges } from "../config/broken-link-batch";
import type { ALDBRecord } from "../data/device";
import { normalizeAddress } from "./registry-lookup";

// What Insteon software writes in a device-to-device controller record:
// 3 retries, a 0.5 s ramp and its own group. Devices ignore it, but keep it
// the same as theirs.
const CONTROLLER_DATA1 = 3;
export const DEFAULT_RAMP = 0x1c;

export interface LinkDevice {
  address: string;
  name: string;
  records: ALDBRecord[];
}

// How a responder reacts: its level (data1), ramp rate (data2) and which of
// its own buttons responds (data3).
export interface ResponderData {
  data1: number;
  data2: number;
  data3: number;
}

export interface Responder extends LinkDevice, ResponderData {}

export interface MultiwayMember extends LinkDevice {
  // The button on this device that controls and follows the others.
  group: number;
  // This device's level when another member turns on: 255, or 0 to turn off.
  data1: number;
  data2: number;
}

// A level from 0 to 100 as data1; an on/off device is on at any level.
export const levelData = (level: number, dims: boolean): number => {
  const clamped = Math.max(0, Math.min(100, level));
  if (!dims) {
    return clamped > 0 ? 255 : 0;
  }
  return Math.round((clamped * 255) / 100);
};

const storedRecord = (
  device: LinkDevice,
  target: string,
  group: number,
  isController: boolean,
): ALDBRecord | undefined =>
  device.records.find(
    (rec) =>
      rec.in_use &&
      !rec.dirty &&
      rec.group === group &&
      rec.is_controller === isController &&
      normalizeAddress(rec.target) === normalizeAddress(target),
  );

const newRecord = (
  target: string,
  group: number,
  isController: boolean,
  data: ResponderData,
): ALDBRecord => ({
  mem_addr: 0,
  in_use: true,
  is_controller: isController,
  highwater: false,
  group,
  target,
  target_name: "",
  ...data,
  dirty: true,
});

// The controller record a device needs to control another on a group,
// unless it has one.
const controllerChange = (
  device: LinkDevice,
  responder: string,
  group: number,
): ALDBRecord | undefined =>
  storedRecord(device, responder, group, true)
    ? undefined
    : newRecord(responder, group, true, {
        data1: CONTROLLER_DATA1,
        data2: DEFAULT_RAMP,
        data3: group,
      });

// The responder record a device needs to follow a controller's group: a new
// one, the one it has with new data, or none if it already matches. Like
// Insteon software, a device keeps one record per controller and group.
const responderChange = (
  device: LinkDevice,
  controller: string,
  group: number,
  data: ResponderData,
): ALDBRecord | undefined => {
  const stored = storedRecord(device, controller, group, false);
  if (!stored) {
    return newRecord(controller, group, false, data);
  }
  if (stored.data1 === data.data1 && stored.data2 === data.data2 && stored.data3 === data.data3) {
    return undefined;
  }
  return { ...stored, ...data, dirty: true };
};

class Plan {
  private _devices = new Map<string, DeviceChanges>();

  add(device: LinkDevice, record: ALDBRecord | undefined) {
    const key = normalizeAddress(device.address);
    const changes = this._devices.get(key) ?? {
      address: device.address,
      name: device.name,
      records: [],
    };
    this._devices.set(key, changes);
    if (record) {
      changes.records.push(record);
    }
  }

  devices(): DeviceChanges[] {
    return [...this._devices.values()].filter((changes) => changes.records.length);
  }
}

// Links one controller button to responders. Responders are written first,
// so the controller never sends to a device that isn't listening.
export const planAddLinks = (
  controller: LinkDevice,
  group: number,
  responders: Responder[],
): DeviceChanges[] => {
  const plan = new Plan();
  responders.forEach((responder) =>
    plan.add(responder, responderChange(responder, controller.address, group, responder)),
  );
  responders.forEach((responder) =>
    plan.add(controller, controllerChange(controller, responder.address, group)),
  );
  return plan.devices();
};

// Links switches so each controls all the others, like a 3-way or 4-way
// circuit. Each follows the others on its own button, so a keypad button's
// LED follows too. Each device is written once.
export const planMultiway = (members: MultiwayMember[]): DeviceChanges[] => {
  const plan = new Plan();
  members.forEach((member) =>
    members
      .filter((other) => normalizeAddress(other.address) !== normalizeAddress(member.address))
      .forEach((other) => {
        plan.add(member, controllerChange(member, other.address, member.group));
        plan.add(
          member,
          responderChange(member, other.address, other.group, {
            data1: member.data1,
            data2: member.data2,
            data3: member.group,
          }),
        );
      }),
  );
  return plan.devices();
};
