import { fireEvent } from "@ha/common/dom/fire_event";
import type { Insteon } from "../data/insteon";

export interface AddLinkDialogParams {
  insteon: Insteon;
  // The device and button that controls the new links.
  address: string;
  name: string;
  group: number;
  battery: boolean;
  finished: () => void;
}

export const loadAddLinkDialog = () =>
  import(/* webpackChunkName: "dialog-add-link" */ "./dialog-add-link");

export const showAddLinkDialog = (
  element: HTMLElement,
  dialogParams: AddLinkDialogParams,
): void => {
  fireEvent(element, "show-dialog", {
    dialogTag: "dialog-add-link",
    dialogImport: loadAddLinkDialog,
    dialogParams,
  });
};
