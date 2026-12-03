import { errorText, log } from "../lib/log.js";
import type { Status } from "../lib/messages.js";

export function byId(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`missing #${id}`);
  return element;
}

export function inputById(id: string): HTMLInputElement {
  const element = byId(id);
  if (!(element instanceof HTMLInputElement)) throw new Error(`#${id} is not an input`);
  return element;
}

export function textAreaById(id: string): HTMLTextAreaElement {
  const element = byId(id);
  if (!(element instanceof HTMLTextAreaElement)) throw new Error(`#${id} is not a textarea`);
  return element;
}

/** Shows a failure on the page as well as in the log, instead of leaving a dead button. */
export function showError(target: HTMLElement, what: string): (error: unknown) => void {
  return (error) => {
    log.error(what, errorText(error));
    target.textContent = `${what}: ${errorText(error)}`;
    target.className = "error";
  };
}

export function isStatus(value: unknown): value is Status {
  return typeof value === "object" && value !== null && "phase" in value && "browserId" in value;
}

const LABELS: Record<Status["phase"], string> = {
  unconfigured: "Not configured",
  connecting: "Connecting…",
  connected: "Connected",
  disconnected: "Disconnected, retrying",
  auth_invalid: "Sign-in rejected",
  replaced: "Replaced by another connection",
  error: "Error",
};

export function renderStatus(target: HTMLElement, status: Status): void {
  const parts = [LABELS[status.phase]];
  if (status.phase === "connected" && status.haVersion !== "") parts.push(`HA ${status.haVersion}`);
  if (status.user !== null) parts.push(`as ${status.user}`);
  if (status.detail !== "") parts.push(status.detail);
  target.textContent = parts.join(" · ");
  target.dataset.phase = status.phase;
}
