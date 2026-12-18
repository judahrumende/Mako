const safeLabels = new Set(["close", "dismiss", "cancel", "next", "back", "continue", "search", "register", "sign up", "submit", "save", "open"]);
export function safeControlLabel(role: string, label: string): string {
  const safeRole = ["a", "button", "input", "select", "textarea", "link"].includes(role.toLowerCase()) ? role.toLowerCase() : "control";
  const normalized = label.trim().toLowerCase();
  return `Click ${safeRole}${safeLabels.has(normalized) ? " · " + normalized : ""}`;
}

