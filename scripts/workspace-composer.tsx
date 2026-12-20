import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { PromptBox } from "./rare-ui/prompt-box";
import type { WorkspacePicker } from "../design-reference/library/react/Composer";
import type { chiefModelCatalog, ChiefModelSelection } from "../src/inference/chief-models";

type Option = ReturnType<typeof chiefModelCatalog>["options"][number] & {
  label: string;
  account: string;
  note: string;
  checked: boolean;
};
type Chief = {
  kind: "chief";
  provider?: ChiefModelSelection["provider"];
  summary: string;
  label: string;
  options?: Option[];
  explicit: boolean;
  available: boolean;
  busy: boolean;
  reconnect: boolean;
  notice: string;
  locked: boolean;
  choose: (option?: ChiefModelSelection) => void;
  connect: () => void;
  refresh?: () => void;
};
type Model = Chief | { kind: "worker"; summary: string; locked: boolean };

function accountModels(model: Chief, query: string, close: () => void) {
  const choose = (option?: ChiefModelSelection) => {
    close();
    model.choose(option);
  };
  const matches = model.options?.filter(option =>
    `${option.label} ${option.model ?? ""} ${option.account}`.toLowerCase().includes(query));
  return <>
    <strong>For the next request</strong>
    {!matches?.length && <small>{matches ? "No matching account models" : "Model availability is unknown."}</small>}
    {model.explicit && !model.available && <small>Your saved selection is unavailable. Choose an available model.</small>}
    <div role="radiogroup" aria-label="Inference models" onKeyDown={event => {
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:enabled"));
      const index = buttons.findIndex(button => button === document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    }}>
      {matches?.map(option => {
        const effort = option.effort === "none" ? "None" : "Default";
        return <div key={`${option.provider}:${option.model}`}>
          {option.state === "connect" ?
            <button type="button" className="chief-model-reset" disabled={model.busy} onClick={model.connect}>Connect ChatGPT</button> :
            <button type="button" className="chief-model-option" role="radio" aria-checked={option.checked}
              aria-label={`${option.label} · ${option.account} · ${effort}`}
              disabled={option.state !== "available"} onClick={() => option.state === "available" && choose(option)}>
              <span data-slot="model-picker-icon" className="chief-model-mark" data-provider={option.provider} />
              <span className="flex-1 min-w-0">{option.label}<small>{option.account} · {effort}</small></span>
              {option.checked && "✓"}
            </button>}
          {option.note && <small>{option.note}</small>}
        </div>;
      })}
    </div>
    {model.refresh && <button type="button" className="chief-model-reset" disabled={model.busy} onClick={model.refresh}>Refresh account models</button>}
    {model.reconnect && <button type="button" className="chief-model-reset" disabled={model.busy} onClick={model.connect}>Reconnect ChatGPT</button>}
    {model.explicit && <button type="button" className="chief-model-reset" onClick={() => choose()}>Use configured default</button>}
    <small role="status">{model.notice}</small>
  </>;
}

function picker(model: Model): WorkspacePicker {
  if (model.kind === "worker") return {
    label: `Compare models · ${model.summary}`,
    disabled: model.locked,
    trigger: <span className="agents-next-provider">{model.summary}</span>,
    account: () => <><strong>Worker model</strong><small>{model.summary}. Set by the agent’s policy.</small></>,
  };
  return {
    id: "chief-model-trigger",
    unavailable: !model.available,
    label: `Choose model: ${model.summary}`,
    disabled: model.locked,
    trigger: <>
      <span className="chief-model-mark" data-provider={model.provider ?? "unknown"} />
      <span className="chief-model-label">{model.provider === "chatgpt" ? "ChatGPT · " : model.provider === "openai" ? "API · " : ""}{model.label}</span>
    </>,
    onOpen: model.refresh,
    account: (query, close) => accountModels(model, query, close),
  };
}

export function mountComposer(form: HTMLFormElement, editor: HTMLTextAreaElement, tools: HTMLElement) {
  const root = createRoot(form);
  window.addEventListener("pagehide", event => {
    if (!event.persisted) root.unmount();
  });
  const slot = (element: HTMLElement) => <div className="mp-slot" ref={host => { host?.append(element); }} />;
  const fields = { editor: slot(editor), tools: slot(tools) };
  return (model: Model, sendDisabled: boolean) => {
    const workspace = { ...fields, picker: picker(model), sendDisabled, sendId: model.kind === "chief" ? "chief-send" : undefined };
    flushSync(() => root.render(<PromptBox {...workspace} textarea={editor} />));
  };
}
