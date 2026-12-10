# Archipelago job walkthrough

The example lives at `/jobs/walkthrough`. It follows the same sequence as the guided practice job. The viewer sees the two sample filenames, accepts the files, compares their prices, and sees the result. The run plays once and holds on the result. The desktop uses a hairline window with a small Archipelago icon rail and Work selected. The compact layout uses an in-flow comparison card sized to its host. Reduced motion shows the finished frame. The explanation next to the stage provides the comparison as text.

The scene starts from Stageshow’s `form-error` gold example. It uses StageShow’s measured click target, stable status and action positions, and a result reveal with separate text fades. It uses Archipelago’s eggshell and taupe surfaces, black text, and a black pill action. The finished composition uses the Work result’s three counts, exact SKU values, and signed dollar delta. The surrounding HTML provides the complete price comparison as text.

To regenerate, copy `Scene.tsx`, `index.tsx`, `mount.tsx`, and `walkthrough.css` to `examples/archipelago-job` in a Stageshow 1.1.1 checkout with its dependencies installed. From that checkout, bundle the scene into the dashboard’s public directory with esbuild.

```sh
node_modules/.bin/esbuild examples/archipelago-job/mount.tsx \
  --bundle --minify --format=esm --jsx=automatic \
  --define:process.env.NODE_ENV='"production"' --legal-comments=eof \
  --banner:js="/*! $(cat LICENSE) */" \
  --outfile="/absolute/path/to/archipelago/src/dashboard/public/job-walkthrough.js"
```

Copy `walkthrough.css` into the dashboard public directory as `job-walkthrough-scene.css`. This keeps Archipelago’s scene styles separate from the kit CSS emitted by the bundle. Use `scripts/film.mjs` on the running dashboard’s `/jobs/walkthrough` route with `--select .ss-fit --width 390 --pad 0 --still --reduced` to regenerate `job-walkthrough-preview.png`. The dashboard keeps the generated JS, CSS, and PNG together so running Archipelago requires no Stageshow installation. The scene bundle includes Stageshow’s MIT notice.

## Verified

- The real dashboard route passed StageShow’s geometry gate at 1440, 390 and 320 CSS px. The 390 px motion capture detected no geometry issues with continuous sampling. The wide, 320 px, and named-state captures passed the geometry gate with isolated gaps in automated continuity coverage.
- The 320 px reduced-motion still passed. An independent visual review checked the ready-to-comparing change and the result reveal, including a close capture at 320 px. The status label changes in its existing box and the report text fades in without overlapping its placeholder.
- The Chrome dashboard audit followed the walkthrough’s link to Work, compared the two example files, checked Replay focus, resized from desktop to compact, and verified the reduced-motion result.
- The visual polish softened the status row and kept the reported prices and delta closer together on desktop. The 1440, 390, and 320 px contact sheets passed the geometry gate. Each full capture had isolated sampling gaps. A targeted 390 px review of the result reveal recorded continuous coverage. The reduced-motion frame also rendered in WebKit with an emulated iPhone viewport.
- The guided walkthrough showed both filenames in the Pick and Ready states and held the card in place through Compare and the final result. Desktop and phone stills were independently reviewed after the filenames were added. StageShow found no layout failures at 1440, 390, and 320 px. The final full-run captures had brief sampling gaps, so the automated motion coverage is incomplete.
