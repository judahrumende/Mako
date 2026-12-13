"use client";
import { useEffect, useId, useMemo, useRef, useState, type ComponentPropsWithoutRef, type ReactNode } from "react";
import { Combobox } from "@base-ui/react/combobox";
import { PreviewCard } from "@base-ui/react/preview-card";
import { models, type LlmModel } from "./models";
import { logos } from "./logos";
import "./composer.css";

export type Configuration = {
  reasoning: "Low" | "Medium" | "High";
  speed: "Standard" | "Fast";
};
const defaults: Configuration = { reasoning: "Medium", speed: "Standard" };
export function TactileButton({
  className = "",
  ...props
}: ComponentPropsWithoutRef<"button">) {
  return (
    <button type="button" className={"mp-tactile " + className} {...props} />
  );
}
function Mark({ model }: { model: LlmModel }) {
  return (
    <img
      alt=""
      width={18}
      height={18}
      decoding="async"
      data-provider={model.provider}
      src={logos[model.provider]}
    />
  );
}
function Badge({ config }: { config: Configuration }) {
  const text = [
    config.reasoning !== "Medium" && config.reasoning,
    config.speed === "Fast" && "Fast",
  ]
    .filter(Boolean)
    .join(" · ");
  return text ? <small className="mp-badge">{text}</small> : null;
}
function Radios<T extends string>({
  name,
  values,
  value,
  change,
}: {
  name: string;
  values: readonly T[];
  value: T;
  change: (v: T) => void;
}) {
  const id = useId();
  return (
    <div className="mp-line">
      <span>{name}</span>
      <div className="mp-radio" role="radiogroup" aria-label={name}>
        {values.map((v) => (
          <label key={v}>
            <input
              type="radio"
              name={id}
              value={v}
              checked={value === v}
              onChange={() => change(v)}
            />
            <span>{v}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
type PanelProps = {
  model: LlmModel;
  showRates: boolean;
  config: Configuration;
  update: (config: Configuration) => void;
};
function ModelPreviewPanel({ model, showRates, config, update }: PanelProps) {
  // Preferences are not matched benchmark measurements. Do not invent speed or index deltas.
  const rows = useMemo(
    () =>
      [
        [
          "Intelligence",
          model.metrics.intelligence,
          model.score + " · Artificial Analysis Intelligence Index",
        ],
        ["Speed", model.metrics.speed, model.tps + " output tokens per second"],
        [
          "Context",
          model.metrics.context,
          model.contextWindow + " context window",
        ],
        [
          "Cost",
          model.metrics.cost,
          model.inputPrice +
            " / 1M input, " +
            model.outputPrice +
            " / 1M output · USD · more bars means cheaper",
        ],
      ] as const,
    [model],
  );
  return (
    <section className="mp-panel" aria-label={model.label + " settings"}>
      <div className="flex items-center gap-2">
        <Mark model={model} />
        <strong>{model.label}</strong>
      </div>
      <small>
        {model.provider} · {model.description}
      </small>
      {showRates && <>
        <div className="mp-rates">
          <div>Input<strong>{model.inputPrice}</strong></div>
          <div>Output<strong>{model.outputPrice}</strong></div>
        </div>
        <small>Benchmark rates in USD per million tokens, not account charges.</small>
      </>}
      <div className="mp-metrics">
        {rows.map(([name, count, tip]) => (
          <div
            key={name}
            tabIndex={0}
            className="mp-line mp-metric"
            aria-label={name + " · " + tip}
          >
            {name}
            <span aria-hidden="true" className="mp-bars">
              {Array.from({ length: 10 }, (_, i) => (
                <i key={i} data-on={i < count} />
              ))}
            </span>
            <span role="tooltip">{tip}</span>
          </div>
        ))}
      </div>
      <Radios
        name="Reasoning"
        values={["Low", "Medium", "High"] as const}
        value={config.reasoning}
        change={(reasoning) => update({ ...config, reasoning })}
      />
      {model.hasSpeedConfiguration && (
        <Radios
          name="Speed"
          values={["Standard", "Fast"] as const}
          value={config.speed}
          change={(speed) => update({ ...config, speed })}
        />
      )}
      <small>
        Preferences only. {config.speed === "Fast" ? "Fast costs extra. " : ""}
        Bars show{" "}
        <a href={model.source} target="_blank" rel="noreferrer">
          benchmark profile
        </a>{" "}
        · 12 Dec 2026.
      </small>
    </section>
  );
}
export type Selection = { model: LlmModel; configuration: Configuration };
export type WorkspacePicker = {
  id?: string;
  label: string;
  trigger: ReactNode;
  disabled: boolean;
  unavailable?: boolean;
  onOpen?: () => void;
  account: (query: string, close: () => void) => ReactNode;
};
export function ModelPicker({
  value,
  onChange,
  workspace,
}: {
  value: LlmModel;
  onChange: (choice: Selection) => void;
  workspace?: WorkspacePicker;
}) {
  const handle = useMemo(() => PreviewCard.createHandle<LlmModel>(), []);
  const [hover, setHover] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  useEffect(() => {
    if (workspace?.disabled) setOpen(false);
  }, [workspace?.disabled]);
  const popup = useRef<HTMLDivElement>(null);
  const [settings, setSettings] = useState<Record<string, Configuration>>({});
  const get = (m: LlmModel) => settings[m.value] ?? defaults;
  function panel(m: LlmModel) {
    return (
      <ModelPreviewPanel
        model={m}
        showRates={Boolean(workspace)}
        config={get(m)}
        update={(configuration) => {
          setSettings((prev) => ({ ...prev, [m.value]: configuration }));
          if (value.value === m.value) onChange({ model: m, configuration });
        }}
      />
    );
  }
  function hide() {
    setHover(false);
    setExpanded(false);
  }
  return (
    <Combobox.Root<LlmModel>
      items={models}
      value={value}
      modal={false}
      itemToStringLabel={(m) => m.label + " " + m.provider}
      itemToStringValue={(m) => m.value}
      disabled={workspace?.disabled}
      open={open && !workspace?.disabled}
      onInputValueChange={(input) => {
        hide();
        if (workspace) setQuery(input);
      }}
      onOpenChange={(next, details) => {
        if (workspace && details.reason === "item-press") {
          details.cancel();
          return;
        }
        const event = details.event;
        setInstant(event instanceof KeyboardEvent || (event.type === "click" && event instanceof MouseEvent && !event.detail));
        setHover(false);
        if (next) setExpanded(false);
        setOpen(next);
        if (next) workspace?.onOpen?.();
      }}
      onValueChange={(model) => {
        if (model) onChange({ model, configuration: get(model) });
        if (workspace && model) {
          setHover(false);
          setExpanded(true);
          requestAnimationFrame(() => popup.current?.querySelector<HTMLElement>(":scope[data-open] > .mp-panel .mp-metric")?.focus());
        }
      }}
    >
      <Combobox.Trigger
        id={workspace?.id}
        data-unavailable={workspace?.unavailable}
        title={workspace?.label}
        aria-label={workspace?.label ?? "Choose model · " + value.label}
        className="mp-trigger flex items-center gap-2"
      >
        {workspace ? workspace.trigger : (
          <>
            <Mark model={value} />
            <span>{value.label}</span>
            <Badge config={get(value)} />
          </>
        )}
        <span aria-hidden>⌄</span>
      </Combobox.Trigger>
      <Combobox.Portal>
        <Combobox.Positioner
          className="mp-position"
          side="top"
          align="start"
          sideOffset={10}
          collisionPadding={10}
        >
          <Combobox.Popup
            ref={popup}
            data-keyboard={instant || undefined}
            className="mp-surface mp-popup"
            aria-label={workspace && "Choose model"}
            initialFocus={workspace?.id ? (interaction) =>
              popup.current?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ??
              (interaction === "touch" ? popup.current : popup.current?.querySelector("input")) ?? false : undefined}
          >
            <Combobox.Input
              className="mp-input"
              placeholder="Search models"
              aria-label="Search models"
              onPointerDown={() => setHover(false)}
              onFocus={() => setHover(false)}
            />
            {workspace && <>
              {workspace.account(query.trim().toLowerCase(), () => {
                setInstant(Boolean(popup.current?.querySelector(":focus-visible")));
                setHover(false);
                setOpen(false);
              })}
              <div className="mp-comparison">
                <strong>Compare models</strong>
                <small>Benchmarks and preferences only. These choices do not change your request.</small>
              </div>
            </>}
            <Combobox.Empty className="mp-empty">
              {workspace ? "No matching benchmarks" : "No matching models"}
            </Combobox.Empty>
            <PreviewCard.Root<LlmModel>
              handle={handle}
              open={open && hover}
              onOpenChange={(next) =>
                setHover(
                  next &&
                    !expanded &&
                    window.matchMedia("(hover:hover) and (pointer:fine) and (min-width: 700px)")
                      .matches,
                )
              }
            >
              {({ payload }) => (
                <>
                  <Combobox.List>
                    {(m: LlmModel) => (
                      <Combobox.Item
                        key={m.value}
                        value={m}
                        className="mp-item"
                      >
                        <PreviewCard.Trigger
                          render={<div />}
                          delay={hover ? 0 : 125}
                          closeDelay={180}
                          handle={handle}
                          payload={m}
                          className="mp-option flex items-center gap-2"
                        >
                          <Mark model={m} />
                          <div className="flex-1 min-w-0">
                            {m.label}
                            <small>{m.provider}</small>
                          </div>
                          <Badge config={get(m)} />
                          {!workspace && <Combobox.ItemIndicator>✓</Combobox.ItemIndicator>}
                        </PreviewCard.Trigger>
                      </Combobox.Item>
                    )}
                  </Combobox.List>
                  <PreviewCard.Portal keepMounted>
                    <PreviewCard.Positioner
                      className="mp-position mp-over"
                      align="start"
                      side="right"
                      sideOffset={8}
                      collisionPadding={10}
                    >
                      <PreviewCard.Popup className="mp-surface">
                        {payload ? panel(payload) : null}
                      </PreviewCard.Popup>
                    </PreviewCard.Positioner>
                  </PreviewCard.Portal>
                </>
              )}
            </PreviewCard.Root>
            <button
              type="button"
              className="mp-settings"
              aria-expanded={expanded}
              onClick={() => {
                setHover(false);
                setExpanded(!expanded);
              }}
            >
              {expanded ? "Hide settings" : "Compare & configure"} ·{" "}
              {value.label}
            </button>
            {expanded && panel(value)}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}
type WorkspaceComposer = {
  picker: WorkspacePicker;
  sendId?: string;
  editor: ReactNode;
  tools: ReactNode;
  sendDisabled: boolean;
};
export function Composer(props: { workspace: WorkspaceComposer } | {
  onSend: (input: Selection & { text: string }) => void;
}) {
  const workspace = "workspace" in props ? props.workspace : undefined;
  const [choice, select] = useState<Selection>({
    model: models[0],
    configuration: defaults,
  });
  const [text, setText] = useState("");
  return (
    <div className="mp-surface mp-composer flex flex-col gap-3" data-cloud={workspace ? "composer" : undefined}>
      {workspace ? workspace.editor : <textarea
        rows={2}
        placeholder="Message Chief of Staff"
        aria-label="Message Chief of Staff"
        value={text}
        onChange={(event) => setText(event.target.value)}
      />}
      <div className="mp-tools flex items-center justify-between gap-2">
        {workspace?.tools}
        <ModelPicker workspace={workspace?.picker} value={choice.model} onChange={select} />
        <TactileButton
          id={workspace?.sendId}
          type={workspace ? "submit" : "button"}
          aria-label={workspace ? "Send message" : "Send"}
          disabled={workspace ? workspace.sendDisabled : !text.trim()}
          onClick={"onSend" in props ? () => props.onSend({ ...choice, text }) : undefined}
        >
          ↑
        </TactileButton>
      </div>
    </div>
  );
}
