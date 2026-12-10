import { bindTabs } from '../behavior/tabs.mjs';
import { bindDialogs } from '../behavior/dialogs.mjs';
import { presentWork } from '../behavior/presentation.mjs';

document.querySelectorAll('[data-ac-tabs]').forEach(group => bindTabs(group));
bindDialogs(document.body);

const glyphs = {
  spinner: 'ac-mark ac-spinner',
  dot: 'ac-mark attention-dot',
  clock: 'ph ph-clock',
  check: 'ph ph-check-circle',
};
const records = {
  running: { state: 'running', elapsedMs: 161000 },
  attention: { state: 'attention', elapsedMs: 161000, reason: 'Waiting for owner review' },
  done: { state: 'done', elapsedMs: 372000 },
  stale: { state: 'running', elapsedMs: 161000, freshness: 'stale', reason: 'Connection lost · Last confirmed at 9:04 am' }
};

function updateWork(key, announce = true) {
  const record = records[key];
  const view = presentWork(record);
  const target = document.getElementById('sandbox-run-state');
  const mark = document.createElement('span');
  mark.className = glyphs[view.mark];
  mark.setAttribute('aria-hidden', 'true');
  target.dataset.state = view.style;
  target.replaceChildren(mark, view.label);
  document.getElementById('sandbox-elapsed').textContent = view.durationLabel ?? view.reason ?? '';
  if (announce) document.getElementById('fixture-announcement').textContent = 'Normalise CSV rows. ' + view.label + '.';
}

for (const button of document.querySelectorAll('[data-fixture-state]')) {
  button.addEventListener('click', () => updateWork(button.dataset.fixtureState));
}
updateWork('running', false);

const composer = document.getElementById('catalog-composer');
composer.addEventListener('submit', event => {
  event.preventDefault();
  const field = document.getElementById('catalog-note');
  const note = field.value.trim();
  if (!note) return;
  document.getElementById('catalog-note-output').textContent = 'Local note added. ' + note;
  field.value = '';
  field.focus();
});

const filter = document.getElementById('catalog-filter');
const choices = [...document.getElementById('example-files').children];
filter.addEventListener('input', () => {
  const query = filter.value.trim().toLowerCase();
  for (const file of choices) file.hidden = !file.textContent.toLowerCase().includes(query);
  document.getElementById('catalog-no-files').hidden = choices.some(file => !file.hidden);
});
