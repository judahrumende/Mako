/**
 * Bind a local tab group. Each tab controls a unique panel in the same root.
 * Use manual activation for panels that need a fetch or carry expensive state.
 */
export function bindTabs(root, { activation = 'automatic' } = {}) {
  if (!['automatic', 'manual'].includes(activation)) throw new TypeError('Unknown tab activation mode');
  const list = root.querySelector('[role="tablist"]');
  const tabs = [...list.querySelectorAll('[role="tab"]')].filter(tab => !tab.disabled);
  const panels = tabs.map(tab => root.ownerDocument.getElementById(tab.getAttribute('aria-controls')));
  if (tabs.length === 0 || new Set(panels).size !== tabs.length || panels.some(panel => !root.contains(panel))) {
    throw new TypeError('Each enabled tab needs its own panel inside the tab group');
  }

  function moveFocus(target, focus) {
    for (const tab of tabs) tab.tabIndex = tab === target ? 0 : -1;
    if (focus) target.focus();
  }

  function select(target, { focus = false, notify = true } = {}) {
    if (!tabs.includes(target)) return;
    const changed = target.getAttribute('aria-selected') !== 'true';
    tabs.forEach((tab, index) => {
      const active = tab === target;
      tab.setAttribute('aria-selected', String(active));
      panels[index].hidden = !active;
    });
    moveFocus(target, focus);
    if (changed && notify) {
      root.dispatchEvent(new CustomEvent('ac:tabchange', {
        bubbles: true,
        detail: { tab: target, panel: panels[tabs.indexOf(target)] }
      }));
    }
  }

  function onKey(event) {
    const index = tabs.indexOf(event.target);
    if (index < 0 || event.altKey || event.metaKey || event.ctrlKey) return;
    const vertical = list.getAttribute('aria-orientation') === 'vertical';
    const rtl = getComputedStyle(list).direction === 'rtl';
    const ahead = vertical ? 'ArrowDown' : (rtl ? 'ArrowLeft' : 'ArrowRight');
    const back = vertical ? 'ArrowUp' : (rtl ? 'ArrowRight' : 'ArrowLeft');
    const keys = [ahead, back, 'Home', 'End'];
    if (!keys.includes(event.key)) return;
    const targets = [tabs[(index + 1) % tabs.length], tabs[(index + tabs.length - 1) % tabs.length], tabs[0], tabs.at(-1)];
    const target = targets[keys.indexOf(event.key)];
    event.preventDefault();
    if (activation === 'automatic') select(target, { focus: true });
    else moveFocus(target, true);
  }

  function onClick(event) {
    select(event.target.closest('[role="tab"]'));
  }

  select(tabs.find(tab => tab.getAttribute('aria-selected') === 'true') ?? tabs[0], { notify: false });
  list.addEventListener('keydown', onKey);
  list.addEventListener('click', onClick);
  return {
    select(id, options) { select(tabs.find(tab => tab.id === id), options); },
    dispose() {
      list.removeEventListener('keydown', onKey);
      list.removeEventListener('click', onClick);
    }
  };
}
