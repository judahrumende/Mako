import { Command as CommandPrimitive } from "cmdk";
import { createRoot } from "react-dom/client";
import "./workspace-command.css";

type Result = { title: string; href: string; detail?: string; agentId?: string };
type Results = { session: number; groups: [string, Result[]][]; status: string };

// Adapted from https://ui.shadcn.com/r/styles/base-nova/command.json for the native workspace dialog.
export function mountCommand(host: HTMLElement, onQuery: (query: string) => void, navigate: (result: Result) => void) {
  const root = createRoot(host);
  return (results: Results | null) => root.render(results && (
    <CommandPrimitive key={results.session} data-slot="command" label="Search destinations, agents, and jobs" shouldFilter={false} loop>
      <CommandPrimitive.Input data-slot="command-input" autoFocus maxLength={96}
        placeholder="Search destinations, agents, and jobs" onValueChange={onQuery} />
      <p className="ws-meta" role="status">{results.status}</p>
      <CommandPrimitive.List data-slot="command-list" label="Search results">
        {results.groups.map(([heading, items]) => (
          <CommandPrimitive.Group data-slot="command-group" key={heading} heading={heading}>
            {items.map(item => (
              <CommandPrimitive.Item data-slot="command-item" key={item.href} value={item.href}
                className="ws-panel-link" onSelect={() => navigate(item)}>
                <span>{item.title}</span>
                {item.detail && <small>{item.detail}</small>}
              </CommandPrimitive.Item>
            ))}
          </CommandPrimitive.Group>
        ))}
      </CommandPrimitive.List>
    </CommandPrimitive>
  ));
}
