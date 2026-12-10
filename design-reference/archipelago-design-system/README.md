# Archipelago workspace design system

This kit defines the dark agent workspace in the refined preview. It includes editable styles, a token source, usage examples, and instructions for connecting the design to the existing app.

![Desktop workspace at 1268 by 789](docs/workspace-example.png)

## Start here

| Goal | Open |
|---|---|
| See the layout and working feel | [Standalone preview](preview.html) |
| Copy a component or check a variant | [Component reference](docs/components.md) |
| Get an implementation agent started | [Agent handoff](docs/agent-handoff.md) |
| Check exact colors, dimensions, and source observations | [Visual specification](docs/visual-specification.md) |
| Connect activity, receipts, models, and sources to real data | [Work and evidence contract](docs/work-and-evidence.md) |
| Edit design tokens | [Machine-readable tokens](archipelago.tokens.json) · [Generated CSS variables](styles/tokens.css) |
| Inspect the Tailwind mapping | [Generated theme aliases](styles/theme.css) · [Tailwind v4 entry](styles/tailwind.css) |
| Reuse illustrations and marks | [Asset reference](assets/README.md) |

## Run the examples

Open `preview.html` directly to use the single-file workspace preview. It includes its own fonts, art, and scripts.

To run the editable examples, serve this folder over HTTP. The built CSS is included.

```sh
python3 -m http.server 4175 --bind 127.0.0.1
```

- **`/examples/workspace.html`** uses the compiled Tailwind v4 entry. Open **Worked for 6m 12s**, select a source, or switch the composer model.
- **`/examples/catalog.html`** uses plain CSS and the reusable JavaScript modules. Use the work-state controls to simulate a review, completion, or lost connection. These controls update fixture data.

## Add to a project

### Plain CSS

Keep `styles/` and `assets/` as siblings. Load `plain.css` and put `ac-scope` on the containing element. Add `ac-workspace` only for the full-height workspace frame, and set `--ac-shell-height` on it when it sits below host chrome.

```html
<link rel="stylesheet" href="/design-system/styles/plain.css">
<main class="ac-scope">
	<button type="button" class="ac-button ac-button--primary">Open work log</button>
</main>
```

### Tailwind CSS v4

Use the supplied entry with the CLI, or add the kit imports to the existing CSS entry. Keep one Tailwind import. Adjust the relative paths to the project.

```css
@import "tailwindcss";
@import "./design-system/styles/plain.css";
@import "./design-system/styles/theme.css";

@source "../templates";
```

Use static utility class names such as `bg-ac-canvas`, `rounded-ac-composer`, `text-ac-prose`, and `ac-dock:grid-cols-3`. Render data states with `data-state` and put the complete utility names in any state mapping. The named responsive variants are `ac-rail:` at 48 rem, `ac-nav:` at 68.75 rem, and `ac-dock:` at 75 rem. [Tailwind theme variables](https://tailwindcss.com/docs/theme) · [Tailwind source directives](https://tailwindcss.com/docs/functions-and-directives)

### Regenerate styles

Use Node 22 or later. Run the commands from this package directory.

```sh
npm ci
npm run build
npm run check
```

Edit `archipelago.tokens.json` to change the token source. For a color change, update the sRGB channels and its optional hex value together, or omit the hex value and let the generator calculate it. The build regenerates `styles/tokens.css` and `styles/theme.css`, then compiles `dist/workspace.css`. The generator exports typed Design Tokens Community Group values in the JSON and keeps CSS-specific names in the `dev.archipelago` extension. The scoped CSS layout and the example's media query checks contain the matching breakpoint thresholds. When changing a breakpoint, update those rules too. [Design Tokens Format Module](https://www.designtokens.org/tr/2025.10/format/)

## What the package contains

| Path | Role |
|---|---|
| `archipelago.tokens.json` | Canonical color, typography, geometry, duration, and motion values |
| `styles/tokens.css` and `styles/theme.css` | Generated CSS properties and v4 theme aliases |
| `styles/components.css` | Reusable controls, rows, status, disclosure, code, source, composer, usage, dialog, and feedback styles |
| `styles/workspace.css` | Full three-pane workspace and responsive layout, scoped to `ac-workspace` |
| `behavior/` | Native tabs and dialog wiring, plus work and source presentation helpers |
| `examples/` | Editable HTML, CSS, and JavaScript for the workspace and live component catalog |
| `dist/workspace.css` | Built Tailwind v4 stylesheet used by the workspace example |
| `assets/` | Local Geist font, icon typeface, bot illustrations, and runner marks |
| `docs/` | Implementation handoff, component reference, data contract, visuals, and evidence |

## Verified behavior

The package passed a clean dependency install, Tailwind v4 build, and work-state and source checks. Chrome covered the 1268 px desktop workspace, 390 px drawers, and the catalog at 1160 and 320 px. The browser checks exercised local source previews, work receipts, model selection, keyboard tabs, nested dialogs, focus restoration, and reduced motion. [Component catalog screenshot](docs/catalog-example.png)

The kit uses fixture data. The app supplies job state, source access, run history, model options, and usage data after integration.
