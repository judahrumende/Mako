import { el, get, localTime } from "./workspace-ui.js";
import { action, disclosure, field, label, meta, stack, toggle } from "./workspace-library.js";

const endpoint = "/api/operating-mandate";
function display(field, value) {
  if (field.unit === "boolean") return value ? "Yes" : "No";
  return field.unit === "cents" ? (value / 100).toFixed(2) : String(value);
}

export function mandatePanel({ draft, onDraft, onState, presets = false } = {}) {
  const panel = stack(meta("Checking the fleet mandate…"));
  panel.tabIndex = -1;
  let saved;

  function updateDraft(value) {
    draft = value;
    onDraft?.(value);
  }

  function show(...nodes) {
    panel.replaceChildren(...nodes);
    panel.focus();
  }

  function summary({ fields, terms }) {
    return stack(...Object.entries(fields).map(([key, item]) =>
      el("p", "", `${item.label}: ${display(item, terms[key])}`)));
  }

  function restrictions(policy) {
    return policy.restrictions.map(text => el("p", "", text));
  }

  function overview(focus = true) {
    const { current, previous } = saved;
    onState?.({ current, editing: false });
    panel.replaceChildren(
      current ? label(`Effective revision ${current.revision} · Policy ${current.policyVersion} · ${localTime(current.confirmedAt)}`)
        : label("No mandate confirmed"),
      meta((current ?? saved).restrictions[0]),
      action("Edit mandate", () => edit(draft?.terms ?? current?.terms)),
    );
    if (current) panel.append(summary(current), disclosure("Restrictions", ...restrictions(current)));
    for (const decision of previous) {
      panel.append(disclosure(`Revision ${decision.revision} · Policy ${decision.policyVersion} · ${localTime(decision.confirmedAt)}`,
        summary(decision), ...restrictions(decision)));
    }
    if (focus) panel.querySelector("button").focus();
  }

  function cancel() {
    updateDraft(undefined);
    overview();
  }

  function edit(choices, focus = true) {
    onState?.({ current: saved.current, editing: true });
    const terms = {};
    function choose(key, value) {
      terms[key] = value;
      updateDraft({ expectedRevision: saved.current?.revision ?? 0, policyVersion: saved.policyVersion, terms });
    }
    const inputs = Object.entries(saved.fields).map(([key, item]) => {
      terms[key] = item.options.includes(choices?.[key]) ? choices[key] : item.options[0];
      if (item.unit === "boolean") {
        return toggle(item.label, terms[key], checked => choose(key, checked));
      }
      const wrapper = field(item.label, {
        options: item.options.map(value => display(item, value)), value: display(item, terms[key]),
      });
      const select = wrapper.querySelector("select");
      select.onchange = () => choose(key, item.options[select.selectedIndex]);
      return wrapper;
    });
    const choicesPanel = presets ? el("div", "ws-stack-small",
      meta("Choose a starting policy, then review every permission and limit."),
      ...[["Research only", false], ["Supplier audits", true]].map(([name, audits]) =>
        action(name, () => {
          const next = Object.fromEntries(Object.entries(saved.fields).map(([key, item]) => [key, item.options[0]]));
          Object.assign(next, { research: true, openAi: true, monthlyUsdCents: 1000,
            supplierAudits: audits, customerReplies: audits });
          updateDraft({ expectedRevision: saved.current?.revision ?? 0, policyVersion: saved.policyVersion, terms: next });
          edit(next);
        }))) : null;
    panel.replaceChildren(label("Choose fleet activities, tools and limits"), choicesPanel, ...inputs,
      el("div", "ws-actions", action("Review terms", () => review(terms)), action("Cancel", cancel)));
    if (focus) panel.focus();
  }

  function review(terms) {
    const expectedRevision = saved.current?.revision ?? 0;
    show(label(`Review revision ${expectedRevision + 1} · Policy ${saved.policyVersion}`),
      summary({ fields: saved.fields, terms }), ...restrictions(saved),
      el("div", "ws-actions",
        action("Confirm mandate", () => confirmMandate({ expectedRevision, terms, policyVersion: saved.policyVersion }), "primary"),
        action("Back to choices", () => edit(terms)),
        action("Cancel", cancel)));
  }

  async function confirmMandate(input) {
    show(meta("Saving mandate…"));
    try {
      saved = await get(endpoint, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...input, confirm: true }),
      });
    } catch (error) {
      return failure(error);
    }
    updateDraft(undefined);
    overview(panel.contains(document.activeElement));
  }

  function failure(error) {
    onState?.({ current: null, editing: true });
    const issue = el("p", "", error.status === 409 ? error.message : "Could not verify the mandate. Reload to check the saved revision.");
    issue.role = "alert";
    const retry = action("Reload mandate", () => {
      show(meta("Checking the fleet mandate…"));
      readMandate({ retry: true });
    });
    panel.replaceChildren(issue, retry);
    if (document.activeElement === panel) retry.focus();
  }

  async function readMandate({ retry = false } = {}) {
    try {
      saved = await get(endpoint);
    } catch (error) {
      return failure(error);
    }
    const focus = panel.contains(document.activeElement);
    if (!draft) return overview(focus);
    if (draft.policyVersion !== saved.policyVersion || draft.expectedRevision !== (saved.current?.revision ?? 0) ||
        !Object.entries(saved.fields).every(([key, item]) => item.options.includes(draft.terms?.[key]))) {
      updateDraft(undefined);
      overview(focus);
      panel.prepend(meta("The mandate draft no longer matches the current terms. Check what changed before editing."));
      return;
    }
    if (!retry) return edit(draft.terms, focus);
    overview(focus);
    panel.prepend(meta("Edit mandate to resume your unconfirmed choices."));
  }

  readMandate();
  return panel;
}
