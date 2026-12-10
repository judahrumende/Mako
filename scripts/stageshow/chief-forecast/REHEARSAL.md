# Chief of Staff investment forecast

The investment step uses StageShow's `Chart` and `Count` components from the
chart-scrub example as reactive, live UI. The slider and editable funds field
are real inputs; there is no authored cursor or synthetic user action.
The bars share a fixed AUD scale and reflect the three monthly cumulative
receipt values calculated by `src/dashboard/public/chief-forecast.js`.
Reduced motion settles immediately at the selected scenario.

To rebuild, copy the installed StageShow `kit/` into a disposable directory,
copy `mount.tsx` and `forecast.css` into `examples/chief-forecast/` there, and
link the project's installed `node_modules`. From the repository root:

```sh
node_modules/.bin/esbuild "$STAGE_DIR/examples/chief-forecast/mount.tsx" \
  --bundle --minify --format=esm --jsx=automatic \
  --define:process.env.NODE_ENV='"production"' --legal-comments=eof \
  --banner:js="/*! $(cat "$HOME/.agents/skills/stageshow/LICENSE") */" \
  --outfile="$PWD/src/dashboard/public/chief-forecast-visual.js"
```

This produces both the JavaScript and CSS assets. The setup loads them only
when the investment step opens. The dashboard audit drives the real setup
at desktop and phone widths, verifies the recommended amount, observes an
intermediate bar height during a downward animation, and confirms the final
saved agent instructions and funds. Desktop and phone screenshots were
reviewed on December 6, 2026.
