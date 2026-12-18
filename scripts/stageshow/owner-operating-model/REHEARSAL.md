# Owner operating model illustration

This optional StageShow scene uses the existing Archipelago job-walkthrough
frame and the cursorless timing of StageShow's payout-flow example. It starts
with allocated funds and ends with a hypothetical verified receipt after
Chief and Worker work. It does not read or write real fleet data.

Copy this directory and `scripts/stageshow/look.ts` into a disposable StageShow
build directory alongside the installed `kit/`, following the same layout as
the Chief forecast. Link the project's `node_modules`, then bundle:

```sh
node_modules/.bin/esbuild "$STAGE_DIR/examples/owner-operating-model/mount.tsx" \
  --bundle --minify --format=esm --jsx=automatic \
  --define:process.env.NODE_ENV='"production"' --legal-comments=eof \
  --banner:js="/*! $(cat "$HOME/.agents/skills/stageshow/LICENSE") */" \
  --outfile="$PWD/src/dashboard/public/owner-operating-model.js"
cp scripts/stageshow/owner-operating-model/operating-model.css \
  src/dashboard/public/owner-operating-model-scene.css
```

The setup loads the JavaScript and CSS only when the owner opens the
illustration. StageShow plays once and uses its final frame for reduced
motion. The Replay action remounts that scene explicitly.

## December 11 rehearsal

- Captured the shipped bundle with workspace theme tokens at 1280 and 390 px.
  Both dark motion contact sheets show the four phases in order, with a zero
  receipt until settlement and the confirmed example receipt at the end.
- The initial rehearsal exposed abrupt text-width changes and overlapping
  text. The revised scene uses StageShow's Roll for changing values and
  status labels, with independent spacing for the receipt label and amount.
- The final StageShow layout gate reported no blocking findings. Its motion
  verdict remained inconclusive: seven sampling gaps at desktop width and
  two at mobile width exceeded 27 ms. Its advisory badge-padding finding is
  the kit's dot badge geometry; the light poster's reported dark panel is
  visibly a pale green surface in the captured image.
- Inspected the contact sheets and light reduced-motion posters. The
  integrated setup test also opens the actual scene, checks Replay and the
  reduced-motion end state, and checks for page overflow at 1268, 390 and
  320 px. No real business action is dispatched by the illustration.
- A separate live-motion run in the actual dashboard verified the zero
  receipt, settlement end state, and Replay after resizing to 390 px.
  It found no page errors, no horizontal overflow and no created agents.

Local evidence: `owner-stage.Y6l4gS/theme-verified-*.png` and matching JSON
reports in the OpenCode temporary directory. Integrated setup screenshots
are in `owner-setup-proof-H1JYqv` in the same directory.
The live-motion screenshots are in `owner-final-scene-daWFOL`.
