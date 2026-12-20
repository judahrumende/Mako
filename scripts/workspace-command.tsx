import { Command, CommandGroup, CommandGroupLabel, CommandInput, CommandItem, CommandList } from "@ui-sdk/react/command";
import { createRoot } from "react-dom/client";
import "./workspace-command.css";

type Result = { title: string; href: string; detail?: string; agentId?: string };
type Results = { session: number; groups: [string, Result[]][]; status: string };

export function mountCommand(host: HTMLElement, onQuery: (query: string) => void, navigate: (result: Result) => void) {
  const root = createRoot(host);
  return (results: Results | null) => root.render(results && (
    <Command key={results.session} filter={false} onQueryChange={onQuery}
      onKeyDownCapture={event => {
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          host.closest("dialog")?.close();
        }
      }}>
      <CommandInput autoFocus maxLength={96} aria-label="Search destinations, agents, and jobs"
        placeholder="Search pages, agents and jobs" />
      <p className="ws-meta" role="status">{results.status}</p>
      <CommandList aria-label="Search results">
        {results.groups.map(([heading, items]) => (
          <CommandGroup key={heading}>
            <CommandGroupLabel>{heading}</CommandGroupLabel>
            {items.map(item => (
              <CommandItem key={item.href} value={item.href} className="ws-panel-link"
                onSelect={() => navigate(item)}>
                <span>{item.title}</span>
                {item.detail && <small>{item.detail}</small>}
              </CommandItem>
            ))}
          </CommandGroup>
        ))}
      </CommandList>
    </Command>
  ));
}
export { mountAppearance, mountThemePicker } from "./workspace-appearance";
