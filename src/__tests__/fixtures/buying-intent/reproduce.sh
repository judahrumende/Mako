#!/bin/sh
# Run from the repository root using Node 22 and the installed dependencies.
set -eu
revision=8e551c70a5e89b6c896b4345296f09f5d6cc2e2a
git diff --exit-code 2b9c82ced1c613fdc9e445e3bc2243bc59980899 "$revision" -- . ':!src/__tests__'
sandbox=$(mktemp -d)
trap 'rm -rf "$sandbox"' EXIT
export ARCHIPELAGO_HOME="$sandbox/home" ARCHIPELAGO_ALLOW_PAID=0
mkdir "$ARCHIPELAGO_HOME"
fixture=src/__tests__/fixtures/buying-intent
# The historical qualifier is self-contained. Only overlay test additions.
git archive "$revision" package.json src/commerce/prospect-qualification.ts "$fixture" > "$sandbox/source.tar"
tar -xf "$sandbox/source.tar" -C "$sandbox"
for file in ballot.ts score.ts reviewed-score.ts frozen.ts reviewed-manifest.json reviewed.json.br history.json.br historical.ts; do
  cp "$fixture/$file" "$sandbox/$fixture/"
done
ln -s "$PWD/node_modules" "$sandbox/node_modules"
node --import tsx "$sandbox/$fixture/historical.ts"
