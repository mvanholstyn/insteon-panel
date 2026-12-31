import { fireEvent } from "@ha/common/dom/fire_event";
import type { Insteon } from "../data/insteon";

export interface EditLinkDialogParams {
  insteon: Insteon;
  controller: string;
  controllerName: string;
  responder: string;
  responderName: string;
  group: number;
  finished: () => void;
}

export const loadEditLinkDialog = () =>
  import(/* webpackChunkName: "dialog-edit-link" */ "./dialog-edit-link");

export const showEditLinkDialog = (
  element: HTMLElement,
  dialogParams: EditLinkDialogParams,
): void => {
  fireEvent(element, "show-dialog", {
    dialogTag: "dialog-edit-link",
    dialogImport: loadEditLinkDialog,
    dialogParams,
  });
};
