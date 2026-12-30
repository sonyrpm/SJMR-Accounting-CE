/** Keyboard contract for the topmost confirmation dialog. Accounting checks stay in the button handler. */

export type KeyTarget = {
  tag: string;
  inside: boolean;
  button: boolean;
  disabled: boolean;
  cancel: boolean;
  confirm: boolean;
  multiline: boolean;
  openList: boolean;
};

export type EnterChoice = "confirm" | "cancel" | "button" | "skip";

const stack: DialogEntry[] = [];
let listening = false;
let heldEnter = false;

export type DialogEntry = {
  el: HTMLElement;
  onConfirm: () => void;
  onCancel: () => void;
  confirmEnabled: () => boolean;
  cancelAllowed: () => boolean;
};

export function confirmDialogOpen() {
  return stack.some((entry) => entry.el.isConnected);
}

export function topConfirmDialog() {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i].el.isConnected) return stack[i];
  }
  return null;
}

export function registerConfirmDialog(entry: DialogEntry) {
  stack.push(entry);
  ensureListener();
  return () => {
    const at = stack.indexOf(entry);
    if (at >= 0) stack.splice(at, 1);
  };
}

export function enterChoice(target: KeyTarget | null, confirmEnabled: boolean): EnterChoice {
  const inDialog = Boolean(target?.inside);
  if (inDialog && (target?.multiline || target?.openList)) return "skip";
  if (inDialog && target?.button) {
    if (target.disabled) return "skip";
    if (target.cancel) return "cancel";
    if (target.confirm) return confirmEnabled ? "confirm" : "skip";
    return "button";
  }
  return confirmEnabled ? "confirm" : "skip";
}

/** One Enter press confirms once. Repeats while the key is held do not fire again. */
export function takeEnter(held: boolean, repeat: boolean) {
  if (repeat || held) return { held: true, fire: false };
  return { held: true, fire: true };
}

export function releaseEnter(key: string) {
  return key === "Enter" || key === "NumpadEnter";
}

export function describeKeyTarget(target: EventTarget | null, dialog: HTMLElement | null): KeyTarget | null {
  if (!(target instanceof HTMLElement)) return null;
  const button = target.closest("button");
  const control = button instanceof HTMLButtonElement ? button : target;
  const openList =
    target instanceof HTMLSelectElement ||
    target.getAttribute("aria-expanded") === "true" ||
    Boolean(target.closest("[aria-expanded='true'], [role='listbox']"));
  return {
    tag: target.tagName,
    inside: Boolean(dialog && dialog.contains(target)),
    button: button instanceof HTMLButtonElement && Boolean(dialog?.contains(button)),
    disabled: control instanceof HTMLButtonElement ? control.disabled : false,
    cancel: button instanceof HTMLButtonElement && button.hasAttribute("data-dialog-cancel"),
    confirm: button instanceof HTMLButtonElement && button.hasAttribute("data-dialog-confirm"),
    multiline: target instanceof HTMLTextAreaElement || target.isContentEditable,
    openList,
  };
}

function focusables(el: HTMLElement) {
  return [...el.querySelectorAll<HTMLElement>(
    "button:not([disabled]), a[href], input:not([disabled]):not([type='hidden']), select:not([disabled]), textarea:not([disabled])",
  )].filter((node) => node.tabIndex !== -1);
}

function cycleFocus(el: HTMLElement, backward: boolean) {
  const nodes = focusables(el);
  if (!nodes.length) return;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const index = active ? nodes.indexOf(active) : -1;
  const next = index < 0
    ? nodes[backward ? nodes.length - 1 : 0]
    : nodes[(index + (backward ? -1 : 1) + nodes.length) % nodes.length];
  next?.focus();
}

export function focusDialogStart(el: HTMLElement) {
  const initial = el.querySelector<HTMLElement>("[data-dialog-initial], [data-dialog-confirm]");
  initial?.focus();
}

function consume(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation();
}

function onKey(event: KeyboardEvent) {
  const top = topConfirmDialog();
  if (!top) return;
  if (event.key === "Tab") {
    consume(event);
    cycleFocus(top.el, event.shiftKey);
    return;
  }
  if (event.key === "Escape") {
    const described = describeKeyTarget(event.target, top.el);
    if (described?.inside && described.openList && described.tag !== "SELECT") return;
    consume(event);
    if (top.cancelAllowed()) top.onCancel();
    return;
  }
  if (event.key !== "Enter" && event.key !== "NumpadEnter") return;
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const choice = enterChoice(describeKeyTarget(event.target, top.el), top.confirmEnabled());
  if (choice === "skip") return;
  consume(event);
  const armed = takeEnter(heldEnter, event.repeat);
  heldEnter = armed.held;
  if (!armed.fire) return;
  if (choice === "cancel") {
    if (top.cancelAllowed()) top.onCancel();
    return;
  }
  if (choice === "button" && event.target instanceof HTMLElement) {
    const button = event.target.closest("button");
    if (button instanceof HTMLButtonElement && !button.disabled) button.click();
    return;
  }
  if (choice === "confirm" && top.confirmEnabled()) top.onConfirm();
}

function onKeyUp(event: KeyboardEvent) {
  if (releaseEnter(event.key)) heldEnter = false;
}

function ensureListener() {
  if (listening || typeof window === "undefined") return;
  listening = true;
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("keyup", onKeyUp, true);
}
