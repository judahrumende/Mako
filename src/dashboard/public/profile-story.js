import { button, el, link } from "./workspace-ui.js";

const chiefSteps = [
  { icon: "search", title: "Research", detail: "I look for costly customer problems using approved sources." },
  { icon: "terms", title: "Evaluate", detail: "I compare demand, costs and risks before proposing a Business for your approval." },
  { icon: "team", title: "Manage Workers", detail: "I assign work to each Worker and check the results against its approved plan." },
  { icon: "chart", title: "Track earnings", detail: "I review settled receipts and costs across the fleet, separately from forecasts." },
];

const drawings = {
  search: "M9 33V14Q9 11 12 11H39V17M15 18H26M15 24H21M15 30H19 M25 29a10 10 0 1 0 20 0a10 10 0 1 0-20 0M42 36l8 8M31 28q1-3 4-3",
  terms: "M12 36V12Q12 9 15 9H34L42 17V26M34 9V17H42M19 18H27M19 24H33M19 30H24M12 36V42H26 M30 41l2-6 13-13 4 4-13 13Z M41 26l4 4",
  payment: "M8 16Q8 13 11 13H40Q43 13 43 16V22H8ZM8 22V35Q8 38 11 38H26M14 30H21 M31 34a10 10 0 1 0 20 0a10 10 0 1 0-20 0M36 34l4 4 6-7",
  report: "M14 34V9H41V26M20 16H35M20 22H30M20 28H26 M9 26V43H47V26M9 26L26 37Q28 39 30 37L47 26M9 26L14 22M47 26L41 22",
  chart: "M9 11V42H49M16 36V28M25 36V24M34 36V29M43 36V19 M14 22L24 15L33 20L45 8M38 8H45V15",
  team: "M22 13a6 6 0 1 0 12 0a6 6 0 1 0-12 0M28 19V25M13 29V25H43V29 M8 38a5 5 0 1 0 10 0a5 5 0 1 0-10 0M38 38a5 5 0 1 0 10 0a5 5 0 1 0-10 0M23 38a5 5 0 1 0 10 0a5 5 0 1 0-10 0",
};

function illustration(icon) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 56 52");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(svg.namespaceURI, "path");
  path.setAttribute("d", drawings[icon]);
  svg.append(path);
  return svg;
}

function walkthrough(story) {
  const steps = story?.steps ?? chiefSteps;
  const detail = el("p", "story-detail", steps[0].detail);
  detail.setAttribute("aria-live", "polite");
  const controls = steps.map(({ icon, title, detail: text }, index) => {
    const control = button(illustration(icon), () => {
      for (const item of controls) item.setAttribute("aria-pressed", String(item === control));
      detail.replaceChildren(text);
      if (icon === "team") detail.append(" ", link("View Workers", "#profile-directory"));
    }, "story-stage");
    control.append(el("span", "", title));
    control.setAttribute("aria-pressed", String(index === 0));
    return control;
  });
  return el("details", "",
    el("summary", "", story ? "How it earns" : "How I operate"),
    story && el("p", "story-plan", "Approved plan · ", story.price ? `Customer price ${story.price}` : "No recorded price"),
    el("div", "story-path", ...controls), detail,
  );
}

export function renderStory(host, story, chief) {
  host.classList.add("profile-story");
  if (chief) return host.replaceChildren(walkthrough(null));
  const summary = el("div", "story-model", el("h2", "", "Business model"), story?.label ?? "Unassigned");
  host.replaceChildren(summary);
  if (story?.steps.length) host.append(walkthrough(story));
}
