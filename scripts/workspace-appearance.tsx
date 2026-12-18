import { RadioGroup, Radio } from "@ui-sdk/react/radio";
import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";

function subscribe(refresh: () => void) {
  document.addEventListener("workspace:theme", refresh);
  return () => document.removeEventListener("workspace:theme", refresh);
}

export function Appearance({ save }: { save: (theme: "dark" | "light") => boolean }) {
  const dark = useSyncExternalStore(subscribe, () => document.documentElement.dataset.theme === "dark");
  return (
    <label className="ws-appearance-row">
      <svg aria-hidden="true"><use href="/workspace-icons.svg#appearance" /></svg>
      Dark mode
      <Switch className="ws-theme-switch" aria-label="Dark mode" checked={dark}
        onCheckedChange={(checked, details) => {
          if (!save(checked ? "dark" : "light")) details.cancel();
        }}>
        <SwitchThumb />
      </Switch>
    </label>
  );
}

export function mountAppearance(host: HTMLElement, save: (theme: "dark" | "light") => boolean) {
  createRoot(host).render(<Appearance save={save} />);
}

const themes = ["system", "light", "dark"] as const;
type Theme = typeof themes[number];

export function mountThemePicker(host: HTMLElement, read: () => Theme, save: (theme: Theme) => boolean) {
  function ThemePicker() {
    const current = useSyncExternalStore(subscribe, read);
    return <RadioGroup aria-label="Theme" className="ws-theme-options" value={current}
      onValueChange={(next, details) => {
        const choice = themes.find(theme => theme === next);
        if (!choice || !save(choice)) details.cancel();
      }}>
      {themes.map(theme => <Radio key={theme} value={theme}>
        {theme[0].toUpperCase() + theme.slice(1)}
      </Radio>)}
    </RadioGroup>;
  }
  createRoot(host).render(<ThemePicker />);
}
