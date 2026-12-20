# Archipelago Cloud

[Try owner checkout](owner-checkout.html) · [Tour setup and the configured workspace](tour.html)

The wallet uses fictional cards and prints a simulated receipt. It is separate from customer invoices and does not subscribe you to a plan. The tour shows desktop and mobile captures of the four setup steps and a sample two-agent fleet. To refresh the screens locally, use Node 22 and run `pnpm build:workspace` followed by `node --import tsx design-reference/cloud-library/capture-tour.mjs`.

Open [index.html](index.html) directly in a browser. **Compare** opens the [original catalogue](../library/index.html) and this preview together. Each pane scrolls independently. On phones the panes stack. **Components** opens all 18 specimens. The rail filters by section. The coloured orb opens just the chat components.

## What to try

- Expand **Review 3 items** in the assistant reply. Copy the response using the top-right button.
- Choose a model, search with the keyboard and ask “What are the model costs?” to see the input and output card. Shift+Enter adds a line. Enter sends to the local demonstration.
- Attach a file to see its filename. The demonstration never reads file contents. The transcript and settings last until reload.
- Copy rendered HTML from a component heading. This captures the visual state only. Use the factories below for behaviour.

## Design

The black step plan uses a pink and blue edge, checked rows and a white current-step marker. The owner message, progress indicator, assistant output and composer share one translucent grey token, `--chat-glass`. The sky behind each surface can change its apparent tint. The composer sits at the bottom of the 700 px reading column.

Use Geist at 15 px for conversation, 14 px for controls and 12 px for context. The 68 px rail uses 44 px controls, collapses to 54 px at 800 px and opens from the menu at 650 px and below. Colour never carries status alone. Use mint with checks and gold with clocks. Use cyan for input and violet for output. Preserve the visible blue keyboard cue. Avoid white borders.

## Reuse

Keep the relative paths to the [cloud artwork](../backgrounds/halftone-clouds.png) and bundled Geist font. Load cloud.css and components.js inside an isolated page with the cloud body class. The gallery script wires the example rail, comparison dialog, sample data, replies and catalogue. Omit it when consuming the factories.

```js
const { owner, answer, composer } = window.CloudUI
thread.append(owner("What changed?"))
thread.append(answer({ text: "Three items need review.", content: reviewList }))
dock.append(composer({
  models: availableModelLabels,
  initial: availableModelLabels[0],
  onModel: updateSelection,
  submit: handleLocalPreview
}))
```

The composer passes text, model and optional filename. Rates are illustrative copies of the [original model snapshot](../library/react/models.ts). This prototype supplies no provider, persistence, approval, billing or upload functionality. It does not modify the dashboard. Run `node design-reference/cloud-library/verify.cjs` from the repository with Node 22 and Playwright installed to check both engines and refresh the PNG previews.
