import { mdiPlus } from "@mdi/js";
import type { UnsubscribeFunc } from "home-assistant-js-websocket";
import type { TemplateResult } from "lit";
import { html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import memoizeOne from "memoize-one";
import type {
  DataTableColumnContainer,
  DataTableRowData,
  RowClickedEvent,
} from "@ha/components/data-table/ha-data-table";
import "@ha/components/ha-fab";
import "@ha/components/ha-card";
import "@ha/components/ha-filter-states";
import "@ha/components/ha-button-menu";
import "@ha/layouts/hass-tabs-subpage-data-table";
import type { HomeAssistant, Route } from "@ha/types";
import type { DeviceRegistryEntry } from "@ha/data/device_registry";
import { subscribeDeviceRegistry } from "@ha/data/device_registry";
import type { Insteon, InsteonDevice } from "./data/insteon";
import type { ALDBRecord } from "./data/device";
import { fetchInsteonALDB, fetchInsteonDevice, subscribeAllAldbStatus } from "./data/device";
import { fetchBrokenLinks, fetchUnknownDevices } from "./data/config";
import { brokenCounts } from "./device/link-health";
import { MODEM_CAT, normalizeAddress } from "./device/registry-lookup";
import { modemLinkNeeds } from "./device/reporting-groups";
import { modemLinkGaps } from "./config/modem-links";
import "./device/link-status-chip";
import { navigate } from "@ha/common/navigate";
import type { HASSDomEvent } from "@ha/common/dom/fire_event";
import { throttle } from "@ha/common/util/throttle";
import type { AreaRegistryEntry } from "@ha/data/area_registry";
import { subscribeAreaRegistry } from "@ha/data/area_registry";
import { showInsteonAddDeviceDialog } from "./device/show-dialog-insteon-add-device";
import { showInsteonAddingDeviceDialog } from "./device/show-dialog-adding-device";
import { showDeviceAddX10Dialog } from "./device/show-dialog-device-add-x10";
import { insteonMainTabs } from "./insteon-router";
import { showAlertDialog } from "@ha/dialogs/generic/show-dialog-box";

interface DeviceRowData extends DataTableRowData {
  id: string;
  name: string;
  address: string;
  description: string;
  model: string;
  area: string;
  aldb_status?: string;
  link_status?: string;
  link_status_order?: number;
  broken_links?: number;
}

const LINK_STATUS_REFRESH_MS = 5000;

// Sorting ascending lists the devices that need attention first.
const LINK_STATUS_ORDER = ["failed", "empty", "partial", "unknown", "loading", "loaded"];

@customElement("insteon-devices-panel")
export class InsteonDevicesPanel extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property({ type: Object }) public insteon!: Insteon;

  @property({ type: Object }) public route!: Route;

  @property({ type: Boolean }) public narrow = false;

  @property({ type: Array }) private _devices: DeviceRegistryEntry[] = [];

  @state() private _linkStatus: Record<string, string> = {};

  // Link problems per device address: broken and unused links, and missing
  // links with Home Assistant. Undefined until checked, or if the check fails.
  @state() private _brokenLinks?: Record<string, number>;

  // The filter pane's selection: "problems", "not_read".
  @state() private _filter: string[] = [];

  private _areas: AreaRegistryEntry[] = [];

  private _unsubs?: UnsubscribeFunc[];

  private _linkStatusSubscription?: Promise<UnsubscribeFunc | undefined>;

  public firstUpdated(changedProperties) {
    super.firstUpdated(changedProperties);

    if (!this.hass || !this.insteon) {
      return;
    }
    if (!this._unsubs) {
      this._getDevices();
    }
  }

  public updated(changedProperties) {
    super.updated(changedProperties);

    if (!this.hass || !this.insteon) {
      return;
    }
    if (!this._unsubs) {
      this._getDevices();
    }
  }

  public disconnectedCallback() {
    super.disconnectedCallback();
    if (this._unsubs) {
      while (this._unsubs.length) {
        this._unsubs.pop()!();
      }
      this._unsubs = undefined;
    }
    this._refreshLinkStatus.cancel();
  }

  private _getDevices() {
    if (!this.insteon || !this.hass) {
      return;
    }

    this._unsubs = [
      () => this._unsubscribeLinkStatus(),
      subscribeAreaRegistry(this.hass.connection, (areas) => {
        this._areas = areas;
      }),
      subscribeDeviceRegistry(this.hass.connection, (entries) => {
        const known = new Set(this._devices.map((device) => device.id));
        this._devices = entries.filter(
          (device) =>
            device.config_entries &&
            device.config_entries.includes(this.insteon.config_entry.entry_id),
        );
        if (
          !this._linkStatusSubscription ||
          this._devices.some((device) => !known.has(device.id))
        ) {
          this._subscribeLinkStatus();
        }
      }),
    ];
  }

  // The backend only watches the devices it knows when subscribing, so this is called
  // again for a new device. It always sends one status message, which starts the first read.
  private _subscribeLinkStatus() {
    this._unsubscribeLinkStatus();
    this._linkStatusSubscription = subscribeAllAldbStatus(this.hass, (message) => {
      if (message.type === "status") {
        this._refreshLinkStatus();
      }
    }).catch(() => {
      this._refreshLinkStatus();
      return undefined;
    });
  }

  private _unsubscribeLinkStatus() {
    this._linkStatusSubscription?.then((unsub) => unsub?.()).catch(() => undefined);
    this._linkStatusSubscription = undefined;
  }

  // The status message does not say which device changed, so all are read again,
  // at most once per interval. The backend answers from memory.
  private _refreshLinkStatus = throttle(async () => {
    const devices = new Map<string, InsteonDevice>();
    const statuses = await Promise.all(
      this._devices.map(async ({ id }): Promise<[string, string]> => {
        try {
          const device = await fetchInsteonDevice(this.hass, id);
          devices.set(id, device);
          return [id, device.aldb_status];
        } catch (_err) {
          return [id, "unknown"];
        }
      }),
    );
    const broken = await this._fetchBrokenCounts(devices);
    if (this.isConnected) {
      this._linkStatus = Object.fromEntries(statuses);
      this._brokenLinks = broken;
    }
  }, LINK_STATUS_REFRESH_MS);

  // Each device's records are read to find links to unknown devices and
  // links on groups the device never sends. The backend answers from memory.
  private async _fetchBrokenCounts(
    devices: Map<string, InsteonDevice>,
  ): Promise<Record<string, number> | undefined> {
    try {
      const [broken, unknown] = await Promise.all([
        fetchBrokenLinks(this.hass),
        fetchUnknownDevices(this.hass),
      ]);
      const records: Record<string, ALDBRecord[]> = {};
      const sends: Record<string, number[]> = {};
      let modem: string | undefined;
      await Promise.all(
        this._devices.map(async ({ id, identifiers }) => {
          const address = identifiers.find((ident) => ident[0] === "insteon")?.[1];
          const device = devices.get(id);
          if (!address || address.startsWith("X10")) {
            return;
          }
          if (device?.cat === MODEM_CAT) {
            modem = address;
            return;
          }
          sends[address] = device ? modemLinkNeeds(device).controllers : [];
          try {
            records[address] = await fetchInsteonALDB(this.hass, address);
          } catch (_err) {
            // Its links to unknown devices and unused links just aren't counted.
          }
        }),
      );
      const counts = brokenCounts(broken, unknown, records, sends, modem);
      if (modem) {
        this._devices.forEach(({ id, identifiers }) => {
          const address = identifiers.find((ident) => ident[0] === "insteon")?.[1];
          const device = devices.get(id);
          // Only a device whose links are all read can be said to miss one.
          if (!address || !records[address] || device?.aldb_status !== "loaded") {
            return;
          }
          const gaps = modemLinkGaps(records[address], modemLinkNeeds(device), modem!);
          const missing = (gaps.control ? 1 : 0) + gaps.unreported.length;
          if (missing) {
            const key = normalizeAddress(address);
            counts[key] = (counts[key] ?? 0) + missing;
          }
        });
      }
      return counts;
    } catch (_err) {
      return undefined;
    }
  }

  private _columns = memoizeOne(
    (): DataTableColumnContainer => ({
      name: {
        title: this.insteon.localize("devices.fields.name"),
        sortable: true,
        filterable: true,
        direction: "asc",
        showNarrow: true,
      },
      address: {
        title: this.insteon.localize("devices.fields.address"),
        minWidth: "90px",
        sortable: true,
        filterable: true,
        direction: "asc",
        showNarrow: true,
      },
      description: {
        title: this.insteon.localize("devices.fields.description"),
        sortable: true,
        filterable: true,
        direction: "asc",
        showNarrow: false,
      },
      model: {
        title: this.insteon.localize("devices.fields.model"),
        sortable: true,
        filterable: true,
        direction: "asc",
        showNarrow: false,
      },
      area: {
        title: this.insteon.localize("devices.fields.area"),
        sortable: true,
        filterable: true,
        groupable: true,
        direction: "asc",
        showNarrow: false,
      },
      link_status: {
        title: this.insteon.localize("devices.fields.link_status"),
        template: (device: DeviceRowData) =>
          device.link_status
            ? html`<insteon-link-status-chip
                .status=${device.aldb_status}
                .label=${device.link_status}
              ></insteon-link-status-chip>`
            : nothing,
        valueColumn: "link_status_order",
        minWidth: "160px",
        sortable: true,
        filterable: true,
        groupable: true,
        direction: "asc",
        showNarrow: true,
      },
      broken_links: {
        title: this.insteon.localize("devices.fields.broken_links"),
        template: (device: DeviceRowData) =>
          device.broken_links
            ? // The data table renders cells in its own shadow root.
              html`<span style="color: var(--error-color)">${device.broken_links}</span>`
            : nothing,
        minWidth: "110px",
        sortable: true,
        direction: "desc",
        showNarrow: true,
      },
    }),
  );

  private _insteonDevices = memoizeOne(
    (
      devices: DeviceRegistryEntry[],
      linkStatus: Record<string, string>,
      brokenLinks?: Record<string, number>,
    ) => {
      const areaLookup: { [areaId: string]: AreaRegistryEntry } = {};
      for (const area of this._areas) {
        areaLookup[area.area_id] = area;
      }

      const insteonDevices: DeviceRowData[] = devices.map((device) => {
        const identifier = device.identifiers.find((ident) => ident[0] === "insteon");
        const address = identifier ? identifier[1] : "";
        const name = device.name || "";
        const description = name.endsWith(address)
          ? name.substring(0, name.length - address.length).trim()
          : name;
        // X10 devices have no link database, but the backend calls it loaded.
        const aldbStatus = address.startsWith("X10") ? undefined : linkStatus[device.id];
        const deviceRowdata: DeviceRowData = {
          id: device.id,
          name: device.name_by_user || device.name || "No device name",
          address,
          description,
          model: device.model || "",
          area: device.area_id ? areaLookup[device.area_id].name : "",
          aldb_status: aldbStatus,
          link_status: aldbStatus && this.insteon.localize("aldb.status." + aldbStatus),
          link_status_order: aldbStatus ? LINK_STATUS_ORDER.indexOf(aldbStatus) : undefined,
          broken_links:
            brokenLinks && address && !address.startsWith("X10")
              ? (brokenLinks[normalizeAddress(address)] ?? 0)
              : undefined,
        };
        return deviceRowdata;
      });
      return insteonDevices;
    },
  );

  protected render(): TemplateResult | void {
    return html`
      <hass-tabs-subpage-data-table
        .hass=${this.hass}
        .narrow=${this.narrow}
        .tabs=${insteonMainTabs}
        .route=${this.route}
        .data=${this._filtered(
          this._insteonDevices(this._devices, this._linkStatus, this._brokenLinks),
          this._filter,
        )}
        has-filters
        .filters=${this._filter.length}
        @clear-filter=${this._clearFilter}
        .columns=${this._columns()}
        @row-click=${this._handleRowClicked}
        clickable
        .localizeFunc=${this.hass.localize}
        .mainPage=${true}
        .hasFab=${true}
      >
        <ha-filter-states
          slot="filter-pane"
          expanded
          .hass=${this.hass}
          .narrow=${this.narrow}
          .label=${this.insteon.localize("devices.filter.label")}
          .value=${this._filter}
          .states=${this._filterStates()}
          @data-table-filter-changed=${this._filterChanged}
        ></ha-filter-states>
        <ha-fab
          slot="fab"
          .label=${this.insteon.localize("devices.add_device")}
          extended
          @click=${this._addDevice}
        >
          <ha-svg-icon slot="icon" .path=${mdiPlus}></ha-svg-icon>
        </ha-fab>
      </hass-tabs-subpage-data-table>
    `;
  }

  private _filterStates = memoizeOne(() =>
    ["problems", "not_read"].map((value) => ({
      value,
      label: this.insteon.localize("devices.filter." + value),
    })),
  );

  // A device is shown if it matches any of the chosen filters.
  private _filtered = memoizeOne((devices: DeviceRowData[], filter: string[]) =>
    filter.length
      ? devices.filter(
          (device) =>
            (filter.includes("problems") && Boolean(device.broken_links)) ||
            (filter.includes("not_read") &&
              device.aldb_status !== undefined &&
              device.aldb_status !== "loaded"),
        )
      : devices,
  );

  private _filterChanged(ev: CustomEvent<{ value: string[] }>) {
    this._filter = ev.detail.value ?? [];
  }

  private _clearFilter() {
    this._filter = [];
  }

  private async _addDevice(): Promise<void> {
    showInsteonAddDeviceDialog(this, {
      hass: this.hass,
      insteon: this.insteon,
      title: this.insteon.localize("device.actions.add"),
      callback: async (address, multiple, add_x10) =>
        this._handleDeviceAdd(address!, multiple, add_x10),
    });
  }

  private async _handleDeviceAdd(address: string, multiple: boolean, add_x10: boolean) {
    if (add_x10) {
      showDeviceAddX10Dialog(this, {
        hass: this.hass,
        insteon: this.insteon,
        title: this.insteon.localize("device.add_x10.caption"),
        callback: async () => this._handleX10DeviceAdd(),
      });
      return;
    }
    showInsteonAddingDeviceDialog(this, {
      hass: this.hass,
      insteon: this.insteon,
      multiple: multiple,
      address: address,
      title: this.insteon.localize("devices.adding_device"),
    });
  }

  private async _handleX10DeviceAdd() {
    showAlertDialog(this, {
      title: this.insteon.localize("device.add_x10.caption"),
      text: this.insteon.localize("device.add_x10.success"),
    });
  }

  private async _handleRowClicked(ev: HASSDomEvent<RowClickedEvent>): Promise<void> {
    // console.info("Row clicked received");
    const id = ev.detail.id;
    navigate("/insteon/device/overview/" + id);
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "insteon-devices-panel": InsteonDevicesPanel;
  }
}
