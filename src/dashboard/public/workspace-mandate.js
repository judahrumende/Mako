import { el, get, localTime } from "./workspace-ui.js";
import { action, disclosure, field, label, meta, stack, toggle } from "./workspace-library.js";

const endpoint = "/api/operating-mandate";
const amount = (key, value) => key.endsWith("Cents") ? (value / 100).toFixed(2) : String(value);
const display = (key, value) => typeof value === "boolean" ? (value ? "Yes" : "No") : amount(key, value);

export function mandatePanel() {
  const panel = stack(meta("Checking the fleet mandate…"));
  panel.tabIndex = -1;
  let saved;

  function show(...nodes) {
    panel.replaceChildren(...nodes);
    panel.focus();
  }

  function summary(terms) {
    return stack(...Object.entries(saved.fields).map(([key, item]) =>
      el("p", "", `${item.label}: ${display(key, terms[key])}`)));
  }

  function restrictions() {
    return saved.restrictions.map(text => el("p", "", text));
  }

  function overview(focus = true) {
    const { current, previous } = saved;
    panel.replaceChildren(
      current ? label(`Effective revision ${current.revision} · ${localTime(current.confirmedAt)}`)
        : label("No mandate confirmed"),
      meta(saved.restrictions[0]),
      action("Edit mandate", () => edit({ ...current?.terms })),
    );
    if (current) panel.append(summary(current.terms), disclosure("Restrictions", ...restrictions()));
    for (const decision of previous) {
      panel.append(disclosure(`Revision ${decision.revision} · ${localTime(decision.confirmedAt)}`, summary(decision.terms)));
    }
    if (focus) panel.querySelector("button").focus();
  }

  function edit(terms) {
    const inputs = Object.entries(saved.fields).map(([key, item]) => {
      terms[key] ??= item.options[0];
      if (typeof terms[key] === "boolean") {
        return toggle(item.label, terms[key], checked => { terms[key] = checked; });
      }
      const wrapper = field(item.label, {
        options: item.options.map(value => amount(key, value)), value: amount(key, terms[key]),
      });
      const select = wrapper.querySelector("select");
      select.onchange = () => { terms[key] = item.options[select.selectedIndex]; };
      return wrapper;
    });
    show(label("Choose fleet activities, tools and limits"), ...inputs,
      el("div", "ws-actions", action("Review terms", () => review(terms)), action("Cancel", () => overview())));
  }

  function review(terms) {
    const expectedRevision = saved.current?.revision ?? 0;
    show(label(`Review revision ${expectedRevision + 1}`), summary(terms), ...restrictions(),
      el("div", "ws-actions",
        action("Confirm mandate", () => {
          show(meta("Saving mandate…"));
          load({ confirm: true, expectedRevision, terms, policyVersion: saved.policyVersion });
        }, "primary"),
        action("Back to choices", () => edit(terms)),
        action("Cancel", () => overview())));
  }

  async function load(input) {
    try {
      saved = await get(endpoint, input ? {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
      } : {});
      overview(Boolean(input) && panel.contains(document.activeElement));
    } catch (error) {
      const issue = el("p", "", error.status === 409 ? error.message : "Could not verify the mandate. Reload to check the saved revision.");
      issue.role = "alert";
      panel.replaceChildren(issue, action("Reload mandate", event => {
        event.currentTarget.disabled = true;
        load();
      }));
    }
  }

  load();
  return panel;
}
