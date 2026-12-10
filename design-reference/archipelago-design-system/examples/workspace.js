const byId = (id) => document.getElementById(id);
const icon = (name) => '<i class="ph ph-' + name + '" aria-hidden="true"></i>';

const agents = {
  coral: { name: 'Coral', art: 'coral', meta: '3 working', count: 3, tab: 'coral' },
  scout: { name: 'Supplier Scout', art: 'scout', meta: 'Requested the latest depot quote', time: '2h', tab: 'scout' },
  review: { name: 'Review buddy', art: 'review', meta: '2 working', count: 2, tab: 'review' },
  ledger: { name: 'Ledger', art: 'ledger', meta: 'Reconciled the landed totals', time: '1d', tab: 'ledger' },
  brief: { name: 'Daily brief', art: 'brief', meta: 'Posted this morning’s summary', time: '5h', tab: 'brief' },
  docs: { name: 'Docs helper', art: 'docs', meta: 'Updated the supplier brief', time: '3d', tab: 'docs' }
};
const models = {
  claude: { runner: 'Claude Code', label: 'Claude Opus 5.5', effort: 'Med', usage: 38 },
  codex: { runner: 'Codex', label: 'GPT-5.4', effort: 'High', usage: 12 }
};
const runs = {
  coral: { title: 'Coral', agent: 'coral', state: 'running', type: 'Home chat', model: 'claude', duration: '6m 12s' },
  quotes: { title: 'Compare freight quotes', agent: 'coral', state: 'running', type: 'Worker', model: 'claude', duration: '6m', text: 'The two quotes include different fuel surcharges. I’ve asked for a line-item breakdown before comparing the delivered totals.' },
  rows: { title: 'Normalise CSV rows', agent: 'coral', state: 'done', type: 'Worker', model: 'codex', duration: '2m 41s', text: 'Both exports are ready for comparison. I matched 18 rows by SKU and kept units and currencies in their own columns.' },
  intake: { title: '#sourcing · November freight', agent: 'coral', state: 'waiting', type: 'Project chat', model: 'claude', duration: '18m', text: 'Waiting for a refreshed quote from the second supplier. The previous quote is available in Files.' },
  availability: { title: 'Check supplier availability', agent: 'coral', state: 'running', type: 'Worker', model: 'codex', duration: '18m', text: 'I am cross-checking the warehouse results against the latest replies from suppliers.' },
  scout: { title: 'Supplier Scout', agent: 'scout', state: 'waiting', type: 'Home chat', model: 'codex', duration: '2h', text: 'The previous depot quote is available. I’m waiting for the current rates from the supplier.' },
  review: { title: 'Review buddy', agent: 'review', state: 'running', type: 'Home chat', model: 'codex', duration: '4m 08s', text: 'I’m checking which of the comparison’s three unmatched rows need an owner decision.' },
  ledger: { title: 'Ledger', agent: 'ledger', state: 'done', type: 'Home chat', model: 'codex', duration: '3m 16s', text: 'I reconciled the report totals. The next check runs after a new report is prepared.' },
  brief: { title: 'Daily brief', agent: 'brief', state: 'done', type: 'Home chat', model: 'claude', duration: '1m 23s', text: 'Today’s supplier brief summarises the results from the previous comparison and lists two decisions for review.' },
  docs: { title: 'Docs helper', agent: 'docs', state: 'done', type: 'Home chat', model: 'claude', duration: '52s', text: 'The supplier brief now includes the scope, uploaded inputs, and the two fields that still need review.' },
};

const states = {
  running: ['Working', ''],
  attention: ['Needs you', ''],
  waiting: ['Waiting', 'clock'],
  queued: ['Queued', ''],
  planned: ['Planned', ''],
  done: ['Completed', 'check-circle'],
  failed: ['Failed', 'x-circle'],
  cancelled: ['Cancelled', 'minus-circle'],
};

const sources = {
  quote: { title: 'Supplier quote · Q-184.csv', meta: 'Uploaded file · 24 rows · Used in this run', glyph: 'file-csv', note: 'Excerpt from the example attachment. Row 11 lists the base freight charge and a separate surcharge field.' },
  rates: { title: 'Freight rates · November', meta: 'Search result · example.com · Read unverified', glyph: 'globe', note: 'The recorded search excerpt mentions a zone-based surcharge. Full-page access has not been verified.' },
  change: { title: 'ops/compare#1287', meta: 'Linked change · Worker output · Needs review', glyph: 'git-pull-request', note: 'This fixture change keeps surcharge assumptions separate from confirmed landed costs.' },
  report: { title: 'Comparison draft', meta: 'Generated file · Draft · 18 matched SKUs', glyph: 'file-text', note: 'The draft keeps currency and surcharge assumptions alongside the comparison. Three rows need a review.' }
};

const groups = [
  ['Needs you', [['24', 'Review the freight assumptions', 'attention', 'now', 'The comparison draft separates base freight from the fuel surcharge. Review the exact assumptions before the total is used.']]],
  ['In progress', [
    ['21', 'Compare landed costs', 'running', '6m', 'Comparing two delivered quotes. The second fuel surcharge is under review.'],
    ['23', 'Check supplier availability', 'running', '18m', 'Checking which quoted units have a recorded dispatch date.'],
    ['20', 'Refresh freight rates', 'waiting', '41m', 'Waiting for the updated rate sheet from the supplier.'],
    ['17', 'Sync latest warehouse export', 'queued', '2h', 'Queued for the next available runner.']
  ]],
  ['Planned', [
    ['26', 'Reconcile the September export', 'planned', 'Today', 'This work has a title and an owner. No run is active.'],
    ['18', 'Verify currency rounding', 'queued', '1d', 'The worker is queued for the next available slot.']
  ]],
  ['Closed', [
    ['19', 'Normalise CSV rows', 'done', '2m', 'Matched 18 rows by SKU and retained the input files.'],
    ['15', 'Replace the outdated quote', 'cancelled', '1d', 'The newer quote superseded this request.'],
    ['12', 'Check unit conversions', 'done', '1d', 'Unit conversions were checked across both exports.'],
    ['8', 'Review delivery zones', 'done', '2d', 'Confirmed the zones listed in the supplied file.'],
    ['6', 'Import prior pricing export', 'done', '3d', 'Saved the file as an input for future pricing runs.']
  ]]
];

const panels = [
  ['home', 'Home'], ['sources', 'Sources'], ['connectors', 'Connectors'], ['chats', 'Chats'], ['files', 'Files']
];
const openRuns = ['coral', 'intake'];
const notes = new Map();
const chatView = new Map();
const selectedModels = new Map();
let showClosed = false;
let currentRun = 'coral';
let currentPanel = 'home';
const detail = byId('detail-dialog');
const contextDrawer = byId('context-drawer');
const navDrawer = byId('nav-drawer');

function status(state, showLabel = true) {
  const [label, glyph] = states[state];
  const mark = { attention: 'attention-dot', running: 'ac-spinner', planned: 'ac-planned', queued: 'ac-queued' }[state] || '';
  return `<span class="ac-status" data-state="${state}" ${showLabel ? '' : 'aria-hidden="true"'}><span class="ac-mark ${mark}" aria-hidden="true">${glyph ? icon(glyph) : ''}</span>${showLabel ? label : ''}</span>`;
}

function avatar(agent, large = false, showBadge = false) {
  const badge = showBadge && agent.count ? '<span class="avatar-badge">' + status('running', false) + '</span>' : '';
  return `<span class="avatar ${large ? 'avatar-lg' : ''}" aria-hidden="true"><span class="avatar-art" data-art="${agent.art}"></span>${badge}</span>`;
}

function logo(model) {
  return '<span class="runner-logo runner-' + model + '" aria-hidden="true"></span>';
}

function chip(label, glyph, attributes) {
  const mark = glyph.startsWith('status-') ? status(glyph.slice(7), false) : '<span class="ac-provider">' + icon(glyph) + '</span>';
  return `<button class="ac-chip ${glyph === 'git-pull-request' ? 'change-chip' : ''}" type="button" ${attributes}>${mark}<span class="ac-chip__label">${label}</span></button>`;
}

function sourceRow(key) {
  const source = sources[key];
  return `<button class="ac-source" type="button" aria-haspopup="dialog" data-source="${key}"><span class="ac-provider">${icon(source.glyph)}</span><span><span class="ac-source__title">${source.title}</span><span class="ac-source__meta">${source.meta}</span></span>${icon('caret-right')}</button>`;
}

function renderNav() {
  byId('agent-list').innerHTML = Object.entries(agents).map(([key, agent]) => {
    const active = runs[currentRun].agent === key;
    const workers = [
      ['quotes', 'review-freight-quote'],
      ['rows', 'normalise-csv-rows'],
      ['availability', 'check-availability']
    ].map(([id, label]) => {
      const run = runs[id];
      return `<button class="row worker-row" type="button" data-run="${id}" ${currentRun === id ? 'aria-current="true"' : ''}>
        ${status(run.state, false)}${logo(run.model)}<span class="row-copy row-title">${label}<span class="sr-only">, ${models[run.model].runner} ${states[run.state][0]}</span></span><span class="time">${run.duration}</span>
      </button>`;
    }).join('');
    const children = key === 'coral' ? `<div class="bot-children">
      <button class="row chat-child" type="button" data-run="coral" ${currentRun === 'coral' ? 'aria-current="true"' : ''}>${icon('house')}<span class="row-copy">Home chat</span><span class="time">now</span></button>
      ${workers}
      <button class="row chat-child" type="button" data-run="intake" ${currentRun === 'intake' ? 'aria-current="true"' : ''}>${icon('hash')}<span class="row-copy row-title">${runs.intake.title}</span><span class="time">18m</span></button>
    </div>` : '';
    return `<button class="row bot-row" type="button" data-run="${agent.tab}" aria-label="${agent.name}, ${agent.meta}" ${active ? 'aria-current="true"' : ''}>${avatar(agent, false, true)}
      <span class="row-copy rail-hide"><span class="label-primary">${agent.name}</span><span class="caption row-title">${agent.meta}</span></span>
      <span class="bot-end rail-hide">${agent.count ? status('running', false) + agent.count : (agent.time || '')} ${key !== 'coral' ? icon('caret-right') : ''}</span>
    </button>${children}`;
  }).join('');
}

function renderRunTabs() {
  byId('run-tabs').innerHTML = openRuns.map(key => {
    const run = runs[key];
    const active = currentRun === key;
    const entryIcon = run.type === 'Worker' ? logo(run.model) : avatar(agents[run.agent]);
    return `<button type="button" class="ac-tab" role="tab" id="run-${key}" aria-controls="run-content" aria-selected="${active}" tabindex="${active ? 0 : -1}" data-run="${key}">
      ${run.state === 'running' ? status('running', false) : ''}${entryIcon}<span class="tab-title">${run.title}</span></button>`;
  }).join('');
  const index = openRuns.indexOf(currentRun);
  document.querySelector('[data-action="previous-tab"]').disabled = index <= 0;
  document.querySelector('[data-action="next-tab"]').disabled = index === openRuns.length - 1;
}

function heroTranscript() {
  const ticket = chip('Compare landed costs', 'status-running', 'data-task="21"');
  const review = chip('Compare landed costs', 'status-attention', 'data-task="24"');
  return `
    <div class="origin">${icon('calendar-dots')} <span>Scheduled · Supplier margin review · 9:00 am</span></div>
    <p class="prose-text">New quotes from sourcing. Both suppliers updated their base freight. The second quote lists a separate fuel surcharge, which changes the delivered total for three SKUs.</p>
    <div class="run-log" aria-label="Recorded work">
      <div class="event">${icon('list-checks')} <span class="event-copy">Added and moved ${ticket} to In progress</span></div>
      <div class="event"><span class="runner-stack">${logo('claude')}${status('running', false)}</span><span class="event-copy">Started <button class="inline-run" type="button" data-run="quotes">review-freight-quote</button><span class="event-engine">Claude Code · Opus 5.5</span></span></div>
      <div class="event"><span class="runner-stack">${logo('codex')}</span><span class="event-copy">Started <button class="inline-run" type="button" data-run="rows">normalise-csv-rows</button><span class="event-engine">Codex · GPT-5.4 · 2m 41s</span></span></div>
    </div>
    <details class="worked" id="worked"><summary class="disclose">Worked for 6m 12s ${icon('caret-right')}</summary>
      <div class="worker-receipt">
        <button type="button" class="row" data-run="quotes">${logo('claude')}<span class="row-copy"><span class="label-primary">review-freight-quote</span><span class="caption">Claude Opus 5.5 · Medium effort</span></span>${status('running')}<span class="time">6m</span></button>
        <button type="button" class="row" data-run="rows">${logo('codex')}<span class="row-copy"><span class="label-primary">normalise-csv-rows</span><span class="caption">GPT-5.4 · High effort</span></span>${status('done')}<span class="time">2m 41s</span></button>
      </div>
      <ol><li>Loaded two supplied CSVs.</li><li>Matched 18 inventory rows by SKU.</li><li>Flagged the fuel surcharge for review.</li></ol>
    </details>
    <p class="prose-text">Found it. The surcharge is a separate field in <code class="inline-code">Q-184.csv</code>. I split it from <code class="inline-code">landed_cost</code>, matched <strong>18 of 18</strong> SKUs, and linked the comparison for review.</p>
    <div class="run-log result-log">
      <div class="event">${icon('list-checks')} <span class="event-copy">Linked ${chip('ops/compare#1287', 'git-pull-request', 'data-source="change"')} to ${ticket}</span></div>
      <div class="event">${icon('list-checks')} <span class="event-copy">Added ${chip('Verify currency rounding', 'status-planned', 'data-task="18"')}</span></div>
      <div class="event">${icon('list-checks')} <span class="event-copy">Asked you about ${review}</span></div>
    </div>
    <div class="source-strip" aria-label="Sources for this update">
      <strong class="text-ac-caption text-ac-muted mr-1">Sources</strong>
      ${chip('Supplier quote · Q-184.csv', 'file-csv', 'data-source="quote"')}
      ${chip('Freight rates · November', 'globe', 'data-source="rates"')}
      ${chip('View both', 'sidebar', 'data-panel="sources"')}
    </div>
    <div class="owner-message">${ticket}<p>Keep the surcharge separate until I’ve checked it.</p></div>
    <p class="prose-text closing-copy">I’ll leave it separate in the draft. I linked the rate sheet as a search result while we wait for the current copy.</p>
    <div class="event follow-up"><span class="runner-stack">${logo('claude')}${status('running', false)}</span><span class="event-copy">Sent follow-up to <button class="inline-run" type="button" data-run="quotes">review-freight-quote</button></span></div>`;
}

function renderRun() {
  const run = runs[currentRun];
  const section = byId('run-content');
  section.setAttribute('aria-labelledby', 'run-' + currentRun);
  section.innerHTML = currentRun === 'coral' ? heroTranscript() : `
    <div class="origin">${icon('chat-teardrop-text')} <span>${run.type} · Supplier comparisons</span></div>
    <h1 class="text-ac-heading font-semibold">${run.title}</h1>
    <div class="run-metadata">${logo(run.model)} <span>${models[run.model].runner} · ${models[run.model].label} · ${models[run.model].effort}</span> ${status(run.state)} <span class="time">${run.duration}</span></div>
    <p class="prose-text">${run.text}</p>
    <details class="worked"><summary class="disclose">${run.state === 'running' ? 'Working for' : run.state === 'waiting' ? 'Waiting for' : 'Worked for'} ${run.duration} ${icon('caret-right')}</summary>
      <p class="caption">Run detail · Supplier comparisons</p>
    </details>
    <div class="stack">${sourceRow(currentRun === 'intake' ? 'rates' : 'quote')}</div>`;
  for (const note of notes.get(currentRun) || []) {
    const bubble = document.createElement('div');
    bubble.className = 'owner-message';
    const meta = document.createElement('p');
    meta.className = 'caption';
    meta.textContent = 'You · local note';
    const text = document.createElement('p');
    text.textContent = note;
    bubble.append(meta, text);
    section.append(bubble);
  }
  byId('composer-context').textContent = 'MacBook Pro    ' + agents[run.agent].name + ' · Folder';
  byId('note').placeholder = 'Ask ' + agents[run.agent].name + ' or add a note…';
  renderModelControl();
}

function renderInspectorHeader() {
  const agent = agents[runs[currentRun].agent];
  byId('inspector-head').innerHTML = `${avatar(agent, true, true)}<div class="min-w-0 flex-1">
      <h2 class="label-primary text-ac-heading">${agent.name}</h2>
      <p class="caption">${agent.meta}</p>
    </div>
    <button class="icon-button" type="button" data-action="agent-details" aria-label="Agent profile">${icon('sliders-horizontal')}</button>
    <button class="icon-button inspector-settings" type="button" data-action="workspace-info" aria-label="Workspace settings">${icon('gear')}</button>
    <button class="icon-button" type="button" data-action="usage" aria-label="Usage details">${icon('dots-three')}</button>`;
}

function automationRows() {
  return `<button type="button" class="row" data-automation="event">${icon('lightning')}<span class="row-copy row-title">Triage new quotes</span><span class="time">New file</span></button>
  <button type="button" class="row" data-automation="schedule">${icon('calendar-dots')}<span class="row-copy row-title">Supplier margin review</span><span class="time">Weekdays 9 am</span></button>`;
}

function renderInspector() {
  const display = byId('inspect-content');
  display.setAttribute('aria-labelledby', 'inspect-' + currentPanel);
  byId('inspect-tabs').innerHTML = panels.map(([id, label]) => {
    const active = currentPanel === id;
    const glyph = { home: 'house', sources: 'link-simple', connectors: 'plug', chats: 'chats', files: 'copy' }[id];
    return `<button type="button" class="ac-tab" role="tab" id="inspect-${id}" aria-controls="inspect-content" aria-selected="${active}" tabindex="${active ? 0 : -1}" data-panel="${id}">${icon(glyph)}${label}</button>`;
  }).join('');
  if (currentPanel === 'home') {
    display.innerHTML = groups.map(([name, items]) => `<details class="inspect-group ${name === 'Closed' ? 'inspect-closed' : ''}" open><summary class="disclose">${icon('caret-right')}${name}</summary>
      ${(name === 'Closed' && !showClosed ? items.slice(0, 2) : items).map(([id, label, state, time]) => `<button type="button" class="row" data-task="${id}">
        ${status(state, false)}<span class="row-copy row-title"><span class="ticket-id">#${id}</span> ${label}<span class="sr-only">, ${states[state][0]}</span></span><span class="time">${time}</span></button>`).join('')}${name === 'Closed' ? '<button type="button" class="row show-closed" data-action="show-closed">' + (showClosed ? 'Show fewer' : 'Show ' + (items.length - 2) + ' more') + '</button>' : ''}</details>`).join('')
      + `<details class="inspect-group" open><summary class="disclose">${icon('caret-right')}Automations</summary>${automationRows()}</details>`;
  }
  if (currentPanel === 'sources') {
    display.innerHTML = `<div class="stack"><p class="caption">2 sources for the supplier margin review</p>${sourceRow('quote')}${sourceRow('rates')}</div>`;
  }
  if (currentPanel === 'files') {
    display.innerHTML = `<div class="stack"><p class="caption">Files from the comparison</p>${sourceRow('quote')}${sourceRow('report')}</div>`;
  }
  if (currentPanel === 'connectors') {
    display.innerHTML = `<div class="stack"><div class="ac-source"><span class="ac-provider">${icon('folder-open')}</span><div><b>Local files</b><span class="ac-source__meta">Fixture data</span></div></div>
      <div class="ac-source"><span class="ac-provider">${icon('globe')}</span><div><b>Web discovery</b><span class="ac-source__meta">Disconnected in this preview</span></div></div></div>`;
  }
  if (currentPanel === 'chats') {
    display.innerHTML = Object.entries(runs).map(([key, run]) => `<button type="button" class="row" data-run="${key}">${icon('chat-teardrop-text')}<span class="row-copy row-title">${run.title}</span><span class="time">${run.type}</span></button>`).join('');
  }
  display.scrollTop = 0;
}

function selectRun(key, focusTab = false) {
  if (!openRuns.includes(key)) openRuns.push(key);
  const focused = document.activeElement;
  const context = focused?.closest('#inspector');
  const nav = focused?.closest('#sidebar');
  const transcript = byId('transcript-scroll');
  const field = byId('note');
  chatView.set(currentRun, {
    scroll: transcript.scrollTop,
    workLogOpen: byId('worked')?.open ?? false,
    draft: field.value,
  });
  currentRun = key;
  if (navDrawer.open) navDrawer.close();
  if (contextDrawer.open) contextDrawer.close();
  renderRunTabs();
  renderNav();
  renderRun();
  renderInspectorHeader();
  const previous = chatView.get(currentRun);
  field.value = previous?.draft ?? '';
  const workLog = byId('worked');
  if (workLog) workLog.open = previous?.workLogOpen ?? false;
  transcript.scrollTop = previous?.scroll ?? 0;
  if (focusTab || nav || context) byId('run-' + key).focus();
}

function moveIntoDrawer(node, drawer, slot, dockQuery, opener) {
  if (matchMedia(dockQuery).matches || drawer.open) return;
  const oldFocus = document.activeElement;
  drawer.querySelector('.drawer-body').append(node);
  drawer.showModal();
  drawer.addEventListener('close', () => {
    slot.append(node);
    if (oldFocus instanceof HTMLElement && oldFocus.getClientRects().length) oldFocus.focus();
    else if (opener.getClientRects().length) opener.focus();
    else node.querySelector('button')?.focus();
  }, { once: true });
}

function openContext() {
  if (navDrawer.open) navDrawer.close();
  moveIntoDrawer(byId('inspector'), contextDrawer, byId('inspector-slot'), '(min-width: 75rem)', byId('inspect'));
}

function selectPanel(key) {
  currentPanel = key;
  renderInspector();
  openContext();
  byId('inspect-' + key).focus();
}

function showDetail(title, html) {
  byId('detail-title').textContent = title;
  byId('detail-body').innerHTML = html;
  if (!detail.open) detail.showModal();
}

function showSearch() {
  showDetail('Search workspace', '<label class="sr-only" for="query">Search agents and chats</label><input class="search-input" type="search" id="query" placeholder="Search agents and chats"><div id="matches" class="mt-3"></div>');
  const query = byId('query');
  const results = byId('matches');
  function filter() {
    const matched = Object.entries(runs).filter(([, run]) => run.title.toLowerCase().includes(query.value.toLowerCase().trim()));
    results.innerHTML = matched.map(([key, run]) => `<button class="row" type="button" data-run="${key}">${icon('arrow-bend-down-right')}<span class="row-title">${run.title}</span></button>`).join('') || '<p class="caption">No matching chats.</p>';
  }
  query.addEventListener('input', filter);
  filter();
  query.focus();
}

function renderModelControl() {
  const key = selectedModels.get(currentRun) || runs[currentRun].model;
  const model = models[key];
  const control = byId('model-control');
  control.setAttribute('aria-label', 'Model · ' + model.runner + ' · ' + model.label + ' · ' + model.effort);
  control.innerHTML = logo(key) + '<span>' + model.label + ' <small>' + model.effort + '</small></span>' + icon('caret-down');
}

function showModels() {
  const selected = selectedModels.get(currentRun) || runs[currentRun].model;
  showDetail('Model and effort', '<p class="caption mb-3">Choose a model for this preview chat.</p>' + Object.entries(models).map(([key, model]) =>
    `<button type="button" class="row model-option" data-model="${key}" aria-pressed="${selected === key}">${logo(key)}<span class="row-copy"><span class="label-primary">${model.label}</span><span class="caption">${model.runner} · ${model.effort} effort</span></span>${selected === key ? icon('check') : ''}</button>`).join(''));
}

function showUsage() {
  showDetail('Runner usage', '<p class="caption mb-3">Example usage values for this workspace.</p>' + Object.entries(models).map(([key, model]) =>
    `<div class="row usage-detail">${logo(key)}<span class="row-copy"><span class="label-primary">${model.runner}</span><span class="caption">${model.label} · ${model.effort} effort</span></span><meter aria-label="${model.runner} example usage" min="0" max="100" value="${model.usage}"></meter><span class="time">${model.usage}%</span></div>`).join(''));
}

function showExamples() {
  const swatches = [['Canvas', 'canvas'], ['Sidebar', 'sidebar'], ['Inspector', 'inspector'], ['Selected', 'selected'], ['Working', 'working'], ['Active tab', 'accent'], ['Completed', 'success'], ['Review', 'attention']];
  showDetail('Component examples', `
    <div class="stack">
      <h3 class="font-semibold">Palette</h3>
      <div class="swatches">${swatches.map(([label, name]) => `<div class="swatch caption"><span style="background:var(--ac-${name})"></span>${label}</div>`).join('')}</div>
      <h3 class="mt-3 font-semibold">Avatars and runners</h3>
      <div class="examples-avatars">${Object.values(agents).map(agent => avatar(agent)).join('')}${logo('claude')}${logo('codex')}</div>
      <h3 class="mt-3 font-semibold">Work states</h3>
      <div class="flex flex-wrap gap-x-4 gap-y-2">${Object.keys(states).map(state => status(state)).join('')}</div>
      <h3 class="mt-3 font-semibold">Sources</h3>
      ${sourceRow('quote')}${sourceRow('rates')}
      <div class="ac-source"><span class="ac-provider">${icon('lock-key')}</span><span><span class="ac-source__title">Partner rate sheet</span><span class="ac-source__meta">Access required · Ask the owner for access</span></span></div>
      <h3 class="mt-3 font-semibold">Result and approval references</h3>
      <div class="source-strip">${chip('#24 Review freight assumptions', 'bell-ringing', 'data-task="24"')}${chip('Comparison draft', 'file-text', 'data-source="report"')}</div>
    </div>`);
}

function handleTabKeys(event, selector, activate) {
  const keys = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];
  if (!keys.includes(event.key) || event.target.getAttribute('role') !== 'tab') return;
  const buttons = [...event.currentTarget.querySelectorAll(selector)];
  const current = buttons.indexOf(event.target);
  const next = { ArrowLeft: (current + buttons.length - 1) % buttons.length, ArrowRight: (current + 1) % buttons.length, Home: 0, End: buttons.length - 1 }[event.key];
  event.preventDefault();
  activate(buttons[next]);
}

byId('run-tabs').addEventListener('keydown', event => handleTabKeys(event, '[role="tab"]', button => selectRun(button.dataset.run, true)));
byId('inspect-tabs').addEventListener('keydown', event => handleTabKeys(event, '[role="tab"]', button => selectPanel(button.dataset.panel)));
byId('browse').addEventListener('click', () => moveIntoDrawer(byId('sidebar'), navDrawer, byId('sidebar-slot'), '(min-width: 48rem)', byId('browse')));
byId('inspect').addEventListener('click', openContext);

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { run, source, panel, task, action, automation, model } = button.dataset;
  if (button.hasAttribute('data-close')) button.closest('dialog').close();
  if (run) {
    if (detail.open) detail.close();
    selectRun(run, true);
  }
  if (panel) selectPanel(panel);
  if (source) {
    const item = sources[source];
    showDetail(item.title, `<p class="caption">${item.meta}</p><p class="mt-3 text-ac-prose text-ac-body">${item.note}</p>`);
  }
  if (task) {
    const [, title, state, time, description] = groups.flatMap(([, items]) => items).find(([id]) => id === task);
    showDetail('#' + task + ' ' + title, `<div class="flex gap-3 items-center">${status(state)}<span class="time">${time}</span></div><p class="mt-3 text-ac-prose text-ac-body">${description}</p>${task === '24' ? '<div class="mt-3">' + sourceRow('report') + '</div>' : ''}`);
  }
  if (model) {
    selectedModels.set(currentRun, model);
    renderModelControl();
    detail.close();
    byId('model-control').focus();
  }
  if (action === 'search') showSearch();
  if (action === 'examples') showExamples();
  if (action === 'models') showModels();
  if (action === 'usage') showUsage();
  if (action === 'nav-collapse') {
    const collapsed = byId('sidebar-slot').closest('.grid-shell').classList.toggle('nav-condensed');
    button.setAttribute('aria-pressed', collapsed);
  }
  if (action === 'previous-tab' || action === 'next-tab') {
    const index = openRuns.indexOf(currentRun) + (action === 'previous-tab' ? -1 : 1);
    if (openRuns[index]) selectRun(openRuns[index], true);
  }
  if (action === 'show-closed') {
    const scroll = byId('inspect-content').scrollTop;
    showClosed = !showClosed;
    renderInspector();
    byId('inspect-content').scrollTop = scroll;
    document.querySelector('[data-action="show-closed"]').focus();
  }
  if (action === 'voice') showDetail('Voice input', '<p class="text-ac-body">Type a local note in the composer. Voice recording requires a connected workspace.</p>');
  if (action === 'agent-details') {
    const agent = agents[runs[currentRun].agent];
    showDetail('Agent profile', `<div class="row">${avatar(agent, true, true)}<div><p class="label-primary">${agent.name}</p><p class="caption">${agent.meta} · Supplier comparisons</p></div></div>`);
  }
  if (action === 'automations') showDetail('Automations', automationRows());
  if (action === 'project') showDetail('Supplier comparisons', '<p class="text-ac-prose text-ac-body">This project groups the supplier review, quote comparison, and uploaded CSVs.</p>');
  if (action === 'workspace-info') showDetail('Workspace details', '<p class="text-ac-prose text-ac-body">This preview shows two example hosts and local fixture runs. Notes stay in this browser tab.</p>');
  if (automation === 'event') showDetail('Triage new quotes', '<p class="text-ac-prose text-ac-body">Trigger when a new supplier quote file arrives.</p><p class="caption mt-2">Fixture schedule · Paused</p>');
  if (automation === 'schedule') showDetail('Supplier margin review', '<p class="text-ac-prose text-ac-body">Runs weekdays at 9:00 am Australia/Perth in this example.</p><p class="caption mt-2">Fixture schedule · Paused</p>');
});

document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k' && !detail.open) {
    event.preventDefault();
    showSearch();
  }
});

byId('composer').addEventListener('submit', event => {
  event.preventDefault();
  const field = byId('note');
  const note = field.value.trim();
  if (!note) return;
  const previous = notes.get(currentRun) || [];
  notes.set(currentRun, [...previous, note]);
  const expandedWorkLog = byId('worked')?.open ?? false;
  renderRun();
  const workLog = byId('worked');
  if (workLog) workLog.open = expandedWorkLog;
  field.value = '';
  byId('announcement').textContent = 'Local note added.';
  byId('transcript-scroll').scrollTop = byId('transcript-scroll').scrollHeight;
  field.focus();
});

for (const [drawer, query] of [[navDrawer, '(min-width: 48rem)'], [contextDrawer, '(min-width: 75rem)']]) {
  matchMedia(query).addEventListener('change', event => {
    if (event.matches && drawer.open) drawer.close();
  });
}

renderRunTabs();
renderNav();
renderRun();
renderInspectorHeader();
renderInspector();
