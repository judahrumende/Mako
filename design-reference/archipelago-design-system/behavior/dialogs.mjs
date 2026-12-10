/**
 * Bind a native dialog or drawer in this root. Use data-ac-dialog="dialog-id"
 * on buttons and use a native method="dialog" form or Escape to close.
 */
export function bindDialogs(root) {
  function onClick(event) {
    const trigger = event.target.closest('button[data-ac-dialog]');
    if (!trigger || !root.contains(trigger)) return;
    const dialog = root.ownerDocument.getElementById(trigger.dataset.acDialog);
    if (!root.contains(dialog) || dialog.tagName !== 'DIALOG' || dialog.open) return;
    dialog.addEventListener('close', () => {
      if (trigger.isConnected && trigger.getClientRects().length) trigger.focus();
    }, { once: true });
    dialog.showModal();
  }
  root.addEventListener('click', onClick);
  return () => root.removeEventListener('click', onClick);
}
