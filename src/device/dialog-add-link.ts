import type { CSSResultGroup, TemplateResult } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import memoizeOne from "memoize-one";
import { fireEvent } from "@ha/common/dom/fire_event";
import "@ha/components/ha-alert";
import "@ha/components/ha-button";
import "@ha/components/ha-dialog";
import "@ha/components/ha-spinner";
import "@ha/components/ha-form/ha-form";
import type { HaFormSchema } from "@ha/components/ha-form/types";
import type { DeviceRegistryEntry } from "@ha/data/device_registry";
import type { HassDialog } from "@ha/dialogs/make-dialog-manager";
import { haStyleDialog } from "@ha/resources/styles";
import type { HomeAssistant } from "@ha/types";
import type { DeviceChanges } from "../config/broken-link-batch";
import { fetchInsteonALDB, RAMP_RATE_SECONDS } from "../data/device";
import type { LinkDevice, MultiwayMember, Responder } from "./link-plan";
import { DEFAULT_RAMP, levelData, planAddLinks, planMultiway } from "./link-plan";
import { buttonTitle, plateGroups, plateLayout } from "./plate-layout";
import { catSubcatFromModel, insteonAddress, normalizeAddress } from "./registry-lookup";
import type { RunResults } from "./run-link-changes";
import { runLinkChanges, runResultText } from "./run-link-changes";
import type { AddLinkDialogParams } from "./show-dialog-add-link";

const DIMMABLE_CAT = 0x01;
const SWITCHED_CAT = 0x02;
// Devices that can respond to a link: dimmers, switches and outlets, and
// sensors and actuators such as the I/O Linc.
const RESPONDER_CATS = [DIMMABLE_CAT, SWITCHED_CAT, 0x07];
// Switches that can both control and follow, for multi-way links.
const SWITCH_CATS = [DIMMABLE_CAT, SWITCHED_CAT];

type Mode = "controls" | "multiway";

interface Candidate {
  address: string;
  name: string;
  cat: number;
  groups: number[];
  buttonLabel: (group: number) => string;
}

interface ResponderForm {
  level?: number;
  on?: string;
  ramp?: string;
  button?: string;
}

interface FormData {
  mode: Mode;
  devices: string[];
  // Multi-way: one level and fade for all, and this device's button.
  level: number;
  ramp: string;
  [key: string]: unknown;
}

const RAMPS = Object.keys(RAMP_RATE_SECONDS).sort((a, b) => Number(a) - Number(b));
const DEFAULT_RAMP_SECONDS = Object.keys(RAMP_RATE_SECONDS).find(
  (seconds) => RAMP_RATE_SECONDS[seconds] === DEFAULT_RAMP,
)!;

const deviceKey = (address: string) => "d_" + normalizeAddress(address);

@customElement("dialog-add-link")
export class DialogAddLink extends LitElement implements HassDialog<AddLinkDialogParams> {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @state() private _params?: AddLinkDialogParams;

  @state() private _phase: "form" | "planning" | "confirm" | "running" | "done" = "form";

  @state() private _data!: FormData;

  @state() private _plan: DeviceChanges[] = [];

  @state() private _results?: RunResults;

  @state() private _error?: string;

  public async showDialog(params: AddLinkDialogParams): Promise<void> {
    if (this._phase === "running") {
      return;
    }
    this._params = params;
    this._phase = "form";
    this._plan = [];
    this._results = undefined;
    this._error = undefined;
    this._data = {
      mode: "controls",
      devices: [],
      level: 100,
      ramp: DEFAULT_RAMP_SECONDS,
    };
  }

  public closeDialog(): boolean {
    if (this._phase === "running") {
      return false;
    }
    if (this._params) {
      const { finished } = this._params;
      const changed = this._phase === "done";
      this._params = undefined;
      fireEvent(this, "dialog-closed", { dialog: this.localName });
      if (changed) {
        finished();
      }
    }
    return true;
  }

  private _localize(key: string, replace?: Record<string, unknown>): string {
    return this._params!.insteon.localize("device.overview.add_link." + key, replace);
  }

  private _candidates = memoizeOne(
    (devices: Record<string, DeviceRegistryEntry>, own: string): Candidate[] =>
      Object.values(devices)
        .flatMap((entry): Candidate[] => {
          const address = insteonAddress(entry);
          const pair = catSubcatFromModel(entry.model);
          if (
            !address ||
            !pair ||
            !RESPONDER_CATS.includes(pair[0]) ||
            normalizeAddress(address) === normalizeAddress(own)
          ) {
            return [];
          }
          const layout = plateLayout(pair[0], pair[1]);
          const groups = layout === "none" ? [1] : plateGroups(layout);
          return [
            {
              address,
              name: entry.name_by_user || entry.name || address,
              cat: pair[0],
              groups,
              buttonLabel: (group) => buttonTitle(layout, group, this._params!.insteon.localize),
            },
          ];
        })
        .sort((a, b) => a.name.localeCompare(b.name)),
  );

  private _available(): Candidate[] {
    const all = this._candidates(this.hass.devices ?? {}, this._params!.address);
    return this._data.mode === "multiway"
      ? all.filter((candidate) => SWITCH_CATS.includes(candidate.cat))
      : all;
  }

  private _chosen(): Candidate[] {
    const available = this._available();
    return this._data.devices
      .map((address) => available.find((candidate) => candidate.address === address))
      .filter((candidate): candidate is Candidate => candidate !== undefined);
  }

  private _rampOptions() {
    return RAMPS.map((seconds) => ({
      value: seconds,
      label:
        Number(seconds) >= 60
          ? this._localize("minutes", { minutes: Number(seconds) / 60 })
          : this._localize("seconds", { seconds }),
    }));
  }

  private _buttonSchema(candidate: Candidate): HaFormSchema[] {
    return candidate.groups.length > 1
      ? [
          {
            name: "button",
            selector: {
              select: {
                mode: "dropdown",
                options: candidate.groups.map((group) => ({
                  value: String(group),
                  label: candidate.buttonLabel(group),
                })),
              },
            },
          },
        ]
      : [];
  }

  private _schema(): HaFormSchema[] {
    const { name } = this._params!;
    const button = this._buttonName();
    const multiway = this._data.mode === "multiway";
    const schema: HaFormSchema[] = [
      {
        name: "mode",
        selector: {
          select: {
            mode: "list",
            options: [
              { value: "controls", label: this._localize("mode_controls", { button }) },
              { value: "multiway", label: this._localize("mode_multiway", { name }) },
            ],
          },
        },
      },
      {
        name: "devices",
        selector: {
          select: {
            multiple: true,
            mode: "dropdown",
            options: this._available().map((candidate) => ({
              value: candidate.address,
              label: candidate.name,
            })),
          },
        },
      },
    ];
    if (multiway) {
      schema.push(
        {
          name: "level",
          selector: { number: { min: 0, max: 100, mode: "slider", unit_of_measurement: "%" } },
        },
        { name: "ramp", selector: { select: { mode: "dropdown", options: this._rampOptions() } } },
      );
    }
    this._chosen().forEach((candidate) => {
      const fields: HaFormSchema[] = multiway
        ? this._buttonSchema(candidate)
        : [
            candidate.cat === DIMMABLE_CAT
              ? {
                  name: "level",
                  selector: {
                    number: { min: 0, max: 100, mode: "slider", unit_of_measurement: "%" },
                  },
                }
              : {
                  name: "on",
                  selector: {
                    select: {
                      mode: "dropdown",
                      options: [
                        { value: "on", label: this._localize("turns_on") },
                        { value: "off", label: this._localize("turns_off") },
                      ],
                    },
                  },
                },
            ...(candidate.cat === DIMMABLE_CAT
              ? [
                  {
                    name: "ramp",
                    selector: {
                      select: { mode: "dropdown" as const, options: this._rampOptions() },
                    },
                  },
                ]
              : []),
            ...this._buttonSchema(candidate),
          ];
      if (fields.length) {
        schema.push({
          type: "expandable",
          name: deviceKey(candidate.address),
          title: candidate.name,
          expanded: true,
          schema: fields,
        });
      }
    });
    return schema;
  }

  // The form's values for one device, with defaults filled in.
  private _deviceForm(candidate: Candidate): Required<ResponderForm> {
    const form = (this._data[deviceKey(candidate.address)] ?? {}) as ResponderForm;
    return {
      level: form.level ?? 100,
      on: form.on ?? "on",
      ramp: form.ramp ?? DEFAULT_RAMP_SECONDS,
      button: form.button ?? String(candidate.groups[0]),
    };
  }

  private _formData(): Record<string, unknown> {
    const data: Record<string, unknown> = { ...this._data };
    this._chosen().forEach((candidate) => {
      data[deviceKey(candidate.address)] = this._deviceForm(candidate);
    });
    return data;
  }

  private _buttonName(): string {
    const { insteon, address, group } = this._params!;
    const entry = Object.values(this.hass.devices ?? {}).find(
      (candidate) => insteonAddress(candidate) === address,
    );
    const pair = catSubcatFromModel(entry?.model);
    const layout = plateLayout(pair?.[0], pair?.[1]);
    return plateGroups(layout).length > 1
      ? buttonTitle(layout, group, insteon.localize)
      : this._params!.name;
  }

  private _computeLabel = (schema: HaFormSchema): string => {
    if (schema.name.startsWith("d_")) {
      return "";
    }
    return this._localize("field." + schema.name);
  };

  private _valueChanged(ev: CustomEvent<{ value: FormData }>) {
    const value = ev.detail.value;
    if (value.mode !== this._data.mode) {
      // The devices that can be chosen differ.
      const allowed = new Set(
        this._candidates(this.hass.devices ?? {}, this._params!.address)
          .filter((candidate) => value.mode !== "multiway" || SWITCH_CATS.includes(candidate.cat))
          .map((candidate) => candidate.address),
      );
      value.devices = value.devices.filter((address) => allowed.has(address));
    }
    this._data = value;
  }

  private async _readDevice(address: string, name: string): Promise<LinkDevice> {
    return { address, name, records: await fetchInsteonALDB(this.hass, address) };
  }

  private async _planLinks() {
    const params = this._params!;
    const chosen = this._chosen();
    this._phase = "planning";
    this._error = undefined;
    let plan: DeviceChanges[];
    try {
      const own = await this._readDevice(params.address, params.name);
      const others = await Promise.all(
        chosen.map((candidate) => this._readDevice(candidate.address, candidate.name)),
      );
      plan =
        this._data.mode === "multiway" ? this._multiway(own, others) : this._controls(own, others);
    } catch (_err) {
      this._error = this._localize("unreadable");
      this._phase = "form";
      return;
    }
    if (this._params !== params) {
      return;
    }
    this._plan = plan;
    this._phase = "confirm";
  }

  private _controls(own: LinkDevice, others: LinkDevice[]): DeviceChanges[] {
    const chosen = this._chosen();
    const responders: Responder[] = others.map((other, index) => {
      const candidate = chosen[index];
      const form = this._deviceForm(candidate);
      const dims = candidate.cat === DIMMABLE_CAT;
      return {
        ...other,
        data1: dims ? levelData(form.level, true) : levelData(form.on === "on" ? 100 : 0, false),
        data2: dims ? RAMP_RATE_SECONDS[form.ramp] : DEFAULT_RAMP,
        data3: Number(form.button),
      };
    });
    return planAddLinks(own, this._params!.group, responders);
  }

  private _multiway(own: LinkDevice, others: LinkDevice[]): DeviceChanges[] {
    const chosen = this._chosen();
    const { level, ramp } = this._data;
    const ownCandidate = this._candidates(this.hass.devices ?? {}, "").find(
      (candidate) => normalizeAddress(candidate.address) === normalizeAddress(own.address),
    );
    const member = (
      device: LinkDevice,
      cat: number | undefined,
      group: number,
    ): MultiwayMember => ({
      ...device,
      group,
      data1: levelData(level, cat === DIMMABLE_CAT),
      data2: cat === DIMMABLE_CAT ? RAMP_RATE_SECONDS[ramp] : DEFAULT_RAMP,
    });
    return planMultiway([
      member(own, ownCandidate?.cat, this._params!.group),
      ...others.map((other, index) =>
        member(other, chosen[index].cat, Number(this._deviceForm(chosen[index]).button)),
      ),
    ]);
  }

  private async _run() {
    const plan = this._plan;
    if (this._phase !== "confirm" || !plan.length) {
      return;
    }
    this._phase = "running";
    // A battery controller is last in the plan, so its records are queued
    // only once every responder is written.
    this._results = await runLinkChanges(this.hass, plan, this._params!.battery);
    this._phase = "done";
  }

  protected render(): TemplateResult | typeof nothing {
    if (!this._params) {
      return nothing;
    }
    const running = this._phase === "running";
    return html`
      <ha-dialog
        open
        .scrimClickAction=${running ? "" : "close"}
        .escapeKeyAction=${running ? "" : "close"}
        @closed=${this.closeDialog}
        .heading=${this._localize("title", { button: this._buttonName() })}
      >
        ${this._content()} ${this._buttons()}
      </ha-dialog>
    `;
  }

  private _content(): TemplateResult {
    switch (this._phase) {
      case "form":
        return html`
          ${this._error ? html`<ha-alert alert-type="error">${this._error}</ha-alert>` : nothing}
          <p class="hint">
            ${this._localize(this._data.mode === "multiway" ? "hint_multiway" : "hint_controls")}
          </p>
          <ha-form
            .hass=${this.hass}
            .data=${this._formData()}
            .schema=${this._schema()}
            .computeLabel=${this._computeLabel}
            @value-changed=${this._valueChanged}
          ></ha-form>
        `;
      case "planning":
        return html`<div class="center"><ha-spinner></ha-spinner></div>`;
      case "confirm":
        return this._plan.length
          ? html`
              <p>${this._localize("confirm")}</p>
              <ul>
                ${this._plan.map(
                  (changes) =>
                    html`<li>
                      ${changes.name}:
                      ${this._localize("records", { count: changes.records.length })}
                    </li>`,
                )}
              </ul>
              <p class="hint">${this._localize("confirm_detail")}</p>
            `
          : html`<p>${this._localize("nothing")}</p>`;
      case "running":
        return html`<div class="center">
          <ha-spinner></ha-spinner>
          <p>${this._localize("running")}</p>
        </div>`;
      default:
        return html`<ul>
          ${this._plan.map(
            (changes) =>
              html`<li>
                ${changes.name}:
                ${runResultText(
                  this._params!.insteon.localize,
                  changes,
                  this._results?.get(changes),
                  "written",
                )}
              </li>`,
          )}
        </ul>`;
    }
  }

  private _buttons(): TemplateResult | typeof nothing {
    switch (this._phase) {
      case "form":
        return html`
          <ha-button slot="secondaryAction" appearance="plain" @click=${this.closeDialog}>
            ${this.hass.localize("ui.common.cancel")}
          </ha-button>
          <ha-button
            slot="primaryAction"
            .disabled=${this._chosen().length === 0}
            @click=${this._planLinks}
          >
            ${this._localize("next")}
          </ha-button>
        `;
      case "confirm":
        return html`
          <ha-button
            slot="secondaryAction"
            appearance="plain"
            @click=${() => {
              this._phase = "form";
            }}
          >
            ${this._localize("back")}
          </ha-button>
          ${this._plan.length
            ? html`<ha-button slot="primaryAction" @click=${this._run}>
                ${this._localize("submit")}
              </ha-button>`
            : nothing}
        `;
      case "done":
        return html`<ha-button slot="primaryAction" @click=${this.closeDialog}>
          ${this.hass.localize("ui.common.close")}
        </ha-button>`;
      default:
        return nothing;
    }
  }

  static get styles(): CSSResultGroup[] {
    return [
      haStyleDialog,
      css`
        ha-dialog {
          --mdc-dialog-min-width: min(560px, 95vw);
        }
        .hint {
          color: var(--secondary-text-color);
          font-size: 14px;
        }
        .center {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 12px;
          padding: 24px;
        }
      `,
    ];
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "dialog-add-link": DialogAddLink;
  }
}
