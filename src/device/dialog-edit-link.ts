import type { CSSResultGroup, TemplateResult } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import { fireEvent } from "@ha/common/dom/fire_event";
import "@ha/components/ha-alert";
import "@ha/components/ha-button";
import "@ha/components/ha-dialog";
import "@ha/components/ha-spinner";
import "@ha/components/ha-form/ha-form";
import type { HaFormSchema } from "@ha/components/ha-form/types";
import type { HassDialog } from "@ha/dialogs/make-dialog-manager";
import { haStyleDialog } from "@ha/resources/styles";
import type { HomeAssistant } from "@ha/types";
import type { DeviceChanges } from "../config/broken-link-batch";
import type { ALDBRecord } from "../data/device";
import { fetchInsteonALDB, RAMP_RATE_SECONDS } from "../data/device";
import type { LinkDevice } from "./link-plan";
import { DEFAULT_RAMP, levelData, planAddLinks } from "./link-plan";
import { buttonTitle, plateGroups, plateLayout } from "./plate-layout";
import { catSubcatFromModel, insteonDeviceByAddress, normalizeAddress } from "./registry-lookup";
import type { RunResults } from "./run-link-changes";
import { runLinkChanges, runResultText } from "./run-link-changes";
import type { EditLinkDialogParams } from "./show-dialog-edit-link";

const DIMMABLE_CAT = 0x01;

interface EditForm {
  level: number;
  on: string;
  ramp: string;
  button: string;
}

const RAMPS = Object.keys(RAMP_RATE_SECONDS).sort((a, b) => Number(a) - Number(b));

// The ramp code nearest a known rate, so an unusual stored code still shows.
const rampSeconds = (code: number): string =>
  Object.keys(RAMP_RATE_SECONDS).reduce((best, seconds) =>
    Math.abs(RAMP_RATE_SECONDS[seconds] - code) < Math.abs(RAMP_RATE_SECONDS[best] - code)
      ? seconds
      : best,
  );

@customElement("dialog-edit-link")
export class DialogEditLink extends LitElement implements HassDialog<EditLinkDialogParams> {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @state() private _params?: EditLinkDialogParams;

  @state() private _phase: "reading" | "form" | "missing" | "running" | "done" = "reading";

  @state() private _data?: EditForm;

  @state() private _controller?: LinkDevice;

  @state() private _responder?: LinkDevice;

  @state() private _plan: DeviceChanges[] = [];

  @state() private _results?: RunResults;

  @state() private _error?: string;

  public async showDialog(params: EditLinkDialogParams): Promise<void> {
    if (this._phase === "running") {
      return;
    }
    this._params = params;
    this._phase = "reading";
    this._plan = [];
    this._results = undefined;
    this._error = undefined;
    let controller: LinkDevice;
    let responder: LinkDevice;
    try {
      [controller, responder] = await Promise.all([
        this._read(params.controller, params.controllerName),
        this._read(params.responder, params.responderName),
      ]);
    } catch (_err) {
      if (this._params === params) {
        this._error = this._localize("unreadable");
        this._phase = "missing";
      }
      return;
    }
    if (this._params !== params) {
      return;
    }
    this._controller = controller;
    this._responder = responder;
    const record = this._record();
    if (!record) {
      this._phase = "missing";
      return;
    }
    this._data = {
      level: Math.round((record.data1 * 100) / 255),
      on: record.data1 ? "on" : "off",
      ramp: rampSeconds(record.data2),
      button: String(record.data3 || this._groups()[0]),
    };
    this._phase = "form";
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

  private async _read(address: string, name: string): Promise<LinkDevice> {
    return { address, name, records: await fetchInsteonALDB(this.hass, address) };
  }

  private _localize(key: string, replace?: Record<string, unknown>): string {
    return this._params!.insteon.localize("device.overview.edit_link." + key, replace);
  }

  private _addLocalize(key: string, replace?: Record<string, unknown>): string {
    return this._params!.insteon.localize("device.overview.add_link." + key, replace);
  }

  // The responder's record for this link, as the planner would change it.
  private _record(): ALDBRecord | undefined {
    const { controller, group } = this._params!;
    return this._responder!.records.find(
      (rec) =>
        rec.in_use &&
        !rec.dirty &&
        !rec.is_controller &&
        rec.group === group &&
        normalizeAddress(rec.target) === normalizeAddress(controller),
    );
  }

  private _pair(): [number, number] | undefined {
    const entry = insteonDeviceByAddress(this.hass.devices ?? {}, this._params!.responder);
    return catSubcatFromModel(entry?.model);
  }

  private _dims(): boolean {
    return this._pair()?.[0] === DIMMABLE_CAT;
  }

  private _groups(): number[] {
    const pair = this._pair();
    const layout = plateLayout(pair?.[0], pair?.[1]);
    return layout === "none" ? [1] : plateGroups(layout);
  }

  private _schema(): HaFormSchema[] {
    const pair = this._pair();
    const layout = plateLayout(pair?.[0], pair?.[1]);
    const ramps = RAMPS.map((seconds) => ({
      value: seconds,
      label:
        Number(seconds) >= 60
          ? this._addLocalize("minutes", { minutes: Number(seconds) / 60 })
          : this._addLocalize("seconds", { seconds }),
    }));
    const groups = this._groups();
    return [
      this._dims()
        ? {
            name: "level",
            selector: { number: { min: 0, max: 100, mode: "slider", unit_of_measurement: "%" } },
          }
        : {
            name: "on",
            selector: {
              select: {
                mode: "dropdown",
                options: [
                  { value: "on", label: this._addLocalize("turns_on") },
                  { value: "off", label: this._addLocalize("turns_off") },
                ],
              },
            },
          },
      ...(this._dims()
        ? [{ name: "ramp", selector: { select: { mode: "dropdown" as const, options: ramps } } }]
        : []),
      ...(groups.length > 1
        ? [
            {
              name: "button",
              selector: {
                select: {
                  mode: "dropdown" as const,
                  options: groups.map((group) => ({
                    value: String(group),
                    label: buttonTitle(layout, group, this._params!.insteon.localize),
                  })),
                },
              },
            },
          ]
        : []),
    ];
  }

  private _computeLabel = (schema: HaFormSchema): string =>
    this._addLocalize("field." + schema.name);

  private _valueChanged(ev: CustomEvent<{ value: EditForm }>) {
    this._data = ev.detail.value;
  }

  private async _save() {
    if (this._phase !== "form") {
      return;
    }
    const data = this._data!;
    const dims = this._dims();
    this._plan = planAddLinks(this._controller!, this._params!.group, [
      {
        ...this._responder!,
        data1: dims ? levelData(data.level, true) : levelData(data.on === "on" ? 100 : 0, false),
        data2: dims ? RAMP_RATE_SECONDS[data.ramp] : this._record()!.data2 || DEFAULT_RAMP,
        data3: Number(data.button),
      },
    ]);
    if (!this._plan.length) {
      this.closeDialog();
      return;
    }
    this._phase = "running";
    this._results = await runLinkChanges(this.hass, this._plan);
    this._phase = "done";
  }

  protected render(): TemplateResult | typeof nothing {
    if (!this._params) {
      return nothing;
    }
    const running = this._phase === "running";
    const { controllerName, responderName } = this._params;
    return html`
      <ha-dialog
        open
        .scrimClickAction=${running ? "" : "close"}
        .escapeKeyAction=${running ? "" : "close"}
        @closed=${this.closeDialog}
        .heading=${this._localize("title")}
      >
        <p class="hint">
          ${this._localize("detail", { controller: controllerName, responder: responderName })}
        </p>
        ${this._content()} ${this._buttons()}
      </ha-dialog>
    `;
  }

  private _content(): TemplateResult {
    switch (this._phase) {
      case "form":
        return html`<ha-form
          .hass=${this.hass}
          .data=${this._data}
          .schema=${this._schema()}
          .computeLabel=${this._computeLabel}
          @value-changed=${this._valueChanged}
        ></ha-form>`;
      case "missing":
        return html`<ha-alert alert-type="warning">
          ${this._error ?? this._localize("missing", { name: this._params!.responderName })}
        </ha-alert>`;
      case "done":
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
      default:
        return html`<div class="center"><ha-spinner></ha-spinner></div>`;
    }
  }

  private _buttons(): TemplateResult | typeof nothing {
    switch (this._phase) {
      case "form":
        return html`
          <ha-button slot="secondaryAction" appearance="plain" @click=${this.closeDialog}>
            ${this.hass.localize("ui.common.cancel")}
          </ha-button>
          <ha-button slot="primaryAction" @click=${this._save}>
            ${this._addLocalize("submit")}
          </ha-button>
        `;
      case "missing":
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
        .hint {
          color: var(--secondary-text-color);
          font-size: 14px;
          margin-top: 0;
        }
        .center {
          display: flex;
          justify-content: center;
          padding: 24px;
        }
      `,
    ];
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "dialog-edit-link": DialogEditLink;
  }
}
