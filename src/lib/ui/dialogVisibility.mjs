export const BLOCKING_DIALOG_SELECTOR = '[role="dialog"][aria-modal="true"]';

export function hasBlockingDialog(root) {
  return Boolean(root && typeof root.querySelector === 'function'
    && root.querySelector(BLOCKING_DIALOG_SELECTOR));
}
