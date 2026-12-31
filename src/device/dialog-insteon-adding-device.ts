import type { CSSResultGroup, TemplateResult } from "lit";
import { css, html, LitElement, nothing } from "lit";
import { customElement, property, state } from "lit/decorators";
import "@ha/components/ha-code-editor";
import "@ha/components/ha-button";
import { createCloseHeading } from "@ha/components/ha-dialog";
import { haStyleDialog } from "@ha/resources/styles";
import type { HomeAssistant } from "@ha/types";
import type { Insteon } from "../data/insteon";
import type { deviceAddedMessage } from "../data/device";
import { addDefaultLinks, cancelAddInsteonDevice } from "../data/device";
import "@ha/components/ha-alert";
import { navigate } from "@ha/common/navigate";
import type { AddedDevice } from "./added-device";
import { addedDeviceStatus } from "./added-device";
import "@ha/components/ha-form/ha-form";
import type { InsteonAddingDeviceDialogParams } from "./show-dialog-adding-device";

const STATUS_POLL_MS = 5000;
const NO_ANSWER_MS = 60000;

@customElement("dialog-insteon-adding-device")
class DialogInsteonAddingDevice extends LitElement {
  @property({ attribute: false }) public hass!: HomeAssistant;

  @property({ attribute: false }) public insteon!: Insteon;

  @property({ type: Boolean }) public isWide?: boolean;

  @property({ type: Boolean }) public narrow?: boolean;

  @state() private _title?: string;

  @state() private _opened = false;

  @state() private _added: AddedDevice[] = [];

  // Adding by address got no answer, so the set button is probably needed.
  @state() private _noAnswer = false;

  private _addAnother?: () => void;

  private _statusTimer?: number;

  private _noAnswerTimer?: number;

  @state() private _subscribed?: Promise<() => Promise<void>>;

  private _address = "";

  private _multiple = false;

  private _refreshLinkingTimeoutHandle?: number;

  public async showDialog(params: InsteonAddingDeviceDialogParams): Promise<void> {
    this.hass = params.hass;
    this.insteon = params.insteon;
    this._address = params.address;
    this._multiple = params.multiple;
    this._title = params.title;
    this._addAnother = params.addAnother;
    this._opened = true;
    this._added = [];
    this._noAnswer = false;
    this._subscribe();
    if (this._address) {
      this._noAnswerTimer = window.setTimeout(() => {
        this._noAnswer = this._subscribed !== undefined && this._added.length === 0;
      }, NO_ANSWER_MS);
    }
  }

  protected render(): TemplateResult {
    if (!this._opened) {
      return html``;
    }
    return html`
      <ha-dialog
        open
        @closed="${this._close}"
        .heading=${createCloseHeading(this.hass!, this._title!)}
      >
        <div class="instructions">${this._showInstructions()}</div>
        ${this._noAnswer
          ? html`<ha-alert alert-type="info">
              ${this.insteon.localize("device.add.no_answer")}
            </ha-alert>`
          : nothing}
        <div class="devices">${this._added.map((device) => this._renderAdded(device))}</div>
        ${!this._subscribed && this._addAnother
          ? html`<ha-button slot="secondaryAction" appearance="plain" @click=${this._another}>
              ${this.insteon.localize("device.add.another")}
            </ha-button>`
          : nothing}
        <ha-button @click=${this._checkCancel} slot="primaryAction">
          ${this._buttonText(this._subscribed)}
        </ha-button>
      </ha-dialog>
    `;
  }

  private _renderAdded(device: AddedDevice): TemplateResult {
    const { localize } = this.insteon;
    return html`
      <div class="added">
        <div>
          <div class="name">${device.name ?? device.address}</div>
          <div class="status">${localize("device.add.status." + device.status)}</div>
        </div>
        <div class="actions">
          ${device.status === "missing_links"
            ? html`<ha-button size="small" @click=${() => this._addDefaultLinks(device)}>
                ${localize("common.actions.add_default_links")}
              </ha-button>`
            : nothing}
          ${device.id
            ? html`<ha-button size="small" appearance="plain" @click=${() => this._open(device)}>
                ${localize("device.add.open")}
              </ha-button>`
            : nothing}
        </div>
      </div>
    `;
  }

  // Follows each added device until its settings and links are read.
  private async _refreshStatuses() {
    const waiting = this._added.filter(
      (device) => !["ready", "missing_links"].includes(device.status),
    );
    const updated = await Promise.all(
      waiting.map((device) => addedDeviceStatus(this.hass, device.address).catch(() => device)),
    );
    if (!this._opened) {
      return;
    }
    this._added = this._added.map(
      (device) => updated.find((update) => update.address === device.address) ?? device,
    );
  }

  private _startStatusTimer() {
    if (!this._statusTimer) {
      this._statusTimer = window.setInterval(() => this._refreshStatuses(), STATUS_POLL_MS);
    }
  }

  private async _addDefaultLinks(device: AddedDevice) {
    this._added = this._added.map((added) =>
      added.address === device.address ? { ...added, status: "reading" } : added,
    );
    try {
      await addDefaultLinks(this.hass, device.address);
    } catch (_err) {
      // The status shows whether they were added.
    }
    await this._refreshStatuses();
  }

  private _open(device: AddedDevice) {
    this._checkCancel();
    navigate("/insteon/device/overview/" + device.id);
  }

  private _another() {
    const addAnother = this._addAnother;
    this._close();
    addAnother?.();
  }

  private _showInstructions() {
    if (this.insteon && !this._subscribed) return this.insteon.localize("device.add.complete");
    if (this._address) return this._addressText(this._address);
    if (this._multiple) return this.insteon!.localize("device.add.multiple");
    return this.insteon!.localize("device.add.single");
  }

  private _buttonText(active): string {
    if (active) return this.insteon.localize("device.actions.stop");
    return this.insteon!.localize("common.ok");
  }

  private _addressText(address: string): string {
    let add_text = this.insteon.localize("device.add.address");
    add_text = add_text.replace("--address--", address.toUpperCase());
    return add_text;
  }

  private _handleMessage(message: deviceAddedMessage): void {
    if (message.type === "device_added") {
      // eslint-disable-next-line no-console
      console.info("Added device: " + message.address);
      this._noAnswer = false;
      this._added = [...this._added, { address: message.address, status: "registering" }];
      this._startStatusTimer();
    }
    if (message.type === "linking_stopped") {
      this._unsubscribe();
    }
  }

  private _unsubscribe(): void {
    if (this._refreshLinkingTimeoutHandle) {
      clearTimeout(this._refreshLinkingTimeoutHandle);
    }
    if (this._subscribed) {
      this._subscribed.then((unsub) => unsub());
      this._subscribed = undefined;
    }
  }

  private _subscribe(): void {
    if (!this.hass) {
      return;
    }
    this._subscribed = this.hass.connection.subscribeMessage(
      (message: deviceAddedMessage) => this._handleMessage(message),
      {
        type: "insteon/device/add",
        multiple: this._multiple,
        device_address: this._address,
      },
    );
    this._refreshLinkingTimeoutHandle = window.setTimeout(
      () => this._unsubscribe(),
      (3 * 60 + 15) * 1000,
    );
  }

  private _checkCancel(): void {
    if (this._subscribed) {
      cancelAddInsteonDevice(this.hass);
      this._unsubscribe();
    }
    this._close();
  }

  private _close(): void {
    this._opened = false;
    window.clearInterval(this._statusTimer);
    window.clearTimeout(this._noAnswerTimer);
    this._statusTimer = undefined;
  }

  static get styles(): CSSResultGroup[] {
    return [
      haStyleDialog,
      css`
        .devices {
          display: flex;
          flex-direction: column;
          gap: 8px;
          margin-top: 16px;
        }
        .added {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 12px;
          padding: 8px 12px;
          border: 1px solid var(--divider-color);
          border-radius: 8px;
        }
        .name {
          font-weight: 500;
        }
        .status {
          font-size: 13px;
          color: var(--secondary-text-color);
        }
        .actions {
          display: flex;
          gap: 4px;
        }
        ha-alert {
          display: block;
          margin-top: 12px;
        }
      `,
    ];
  }
}

declare global {
  interface HTMLElementTagNameMap {
    "dialog-insteon-adding-device": DialogInsteonAddingDevice;
  }
}
