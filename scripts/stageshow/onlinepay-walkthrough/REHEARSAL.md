# OnlinePay checkout example

The example is available from Finance → OnlinePay → See how payment
verification works. It is explicitly identified as an illustration. It
never calls OnlinePay or creates an invoice. A single invoice card shows
the payment-link action, the hosted-payment handoff, verification and the
result. Reduced motion displays the final example immediately; Replay
restarts the animation. The layout uses Archipelago's existing tokens.

## Rebuild

Copy the installed StageShow `kit/` directory into a disposable directory,
and copy `Scene.tsx`, `mount.tsx`, and `walkthrough.css` into
`examples/onlinepay/` in that directory. Link the project's installed
`node_modules` there or install StageShow's dependencies. Bundle from
the repository root using esbuild:

```sh
node_modules/.bin/esbuild "$STAGE_DIR/examples/onlinepay/mount.tsx" \
  --bundle --minify --format=esm --jsx=automatic \
  --define:process.env.NODE_ENV='"production"' --legal-comments=eof \
  --banner:js="/*! $(cat "$HOME/.agents/skills/stageshow/LICENSE") */" \
  --outfile="$PWD/src/dashboard/public/onlinepay-walkthrough.js"
```

The bundle emits both the JavaScript and CSS assets. The dashboard loads
them only when the illustration is opened.

The direct rehearsal route is `/finance?tab=checkout#checkout-example`.
Film the `.ss-fit` inside `#onlinepay-walkthrough` at desktop and mobile
widths. The browser test in `src/__tests__/onlinepay.test.ts` verifies the
reduced-motion frame, replay sequence, and page width.

## Verification

- The browser test completed the real local Finance flow against a provider
  fixture, checked the illustrated final frame at 1440, 390 and 320 CSS px,
  and replayed the animation at phone width.
- StageShow's rehearsal geometry gate passed at desktop and phone width.
  The film reports isolated sampling gaps, so it does not establish continuous
  motion coverage. The contact sheets also show the cursor briefly overlapping
  the Create label on press.
