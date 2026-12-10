import { readFileSync, writeFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const source = JSON.parse(readFileSync(new URL('archipelago.tokens.json', root), 'utf8'));
const properties = [];
const aliases = [];
const breakpoints = [];
const usedProperties = new Set();
const usedAliases = new Set();
const generated = '/* Generated from archipelago.tokens.json by npm run tokens. */\n';

function dimension({ value, unit }) {
  return value === 0 ? '0' : `${value}${unit}`;
}

function color(value) {
  const isChannel = channel => Number.isFinite(channel) && channel >= 0 && channel <= 1;
  if (value.colorSpace !== 'srgb' || value.components.length !== 3 || !value.components.every(isChannel)) {
    throw new TypeError('Workspace colors must contain three sRGB channels between zero and one');
  }
  const channels = value.components.map(component => Math.round(component * 255));
  const hex = '#' + channels.map(channel => channel.toString(16).padStart(2, '0')).join('');
  if (value.hex && value.hex.toLowerCase() !== hex) throw new TypeError(`Color hex and components disagree: ${value.hex}`);
  const alpha = value.alpha ?? 1;
  if (!isChannel(alpha)) throw new TypeError('Color alpha must be between zero and one');
  if (alpha === 1) return hex;
  return `rgb(${channels.join(' ')} / ${Math.round(alpha * 10000) / 100}%)`;
}

function toCSS(type, value, meta) {
  switch (type) {
    case 'color': return color(value);
    case 'dimension': return dimension(value);
    case 'duration': return `${value.value}${value.unit}`;
    case 'number': return value + (meta.cssUnit ?? '');
    case 'fontWeight': return String(value);
    case 'fontFamily': return value.map(font => /\s/.test(font) ? JSON.stringify(font) : font).join(', ');
    case 'cubicBezier': return `cubic-bezier(${value.join(', ')})`;
    case 'shadow': return [
      value.inset ? 'inset' : '',
      dimension(value.offsetX),
      dimension(value.offsetY),
      dimension(value.blur),
      value.spread.value ? dimension(value.spread) : '',
      color(value.color)
    ].filter(Boolean).join(' ');
    default: throw new Error(`Unsupported token type ${type}`);
  }
}

function reserve(set, name) {
  if (!/^--[a-z][a-z0-9-]*$/.test(name) || set.has(name)) throw new Error(`Invalid or duplicate CSS name: ${name}`);
  set.add(name);
}

for (const [group, tokens] of Object.entries(source)) {
  if (group.startsWith('$')) continue;
  for (const token of Object.values(tokens)) {
    const meta = token.$extensions['dev.archipelago'];
    const css = toCSS(token.$type, token.$value, meta);
    reserve(usedProperties, meta.cssProperty);
    properties.push(`  ${meta.cssProperty}: ${css};`);
    for (const alias of meta.tailwindAliases ?? []) {
      reserve(usedAliases, alias);
      aliases.push(`  ${alias}: var(${meta.cssProperty});`);
    }
    if (meta.breakpoint) {
      reserve(usedAliases, meta.breakpoint);
      breakpoints.push(`  ${meta.breakpoint}: ${css};`);
    }
  }
}

const files = {
  'tokens.css': `${generated}:where(.ac-scope, [data-workspace-theme="dark"]) {\n${properties.join('\n')}\n}\n`,
  'theme.css': `${generated}@theme inline {\n${aliases.join('\n')}\n}\n\n@theme {\n${breakpoints.join('\n')}\n}\n`
};

for (const [name, expected] of Object.entries(files)) {
  const path = new URL('styles/' + name, root);
  if (process.argv.includes('--check')) {
    if (readFileSync(path, 'utf8') !== expected) throw new Error(`Stale generated file: styles/${name}`);
  } else {
    writeFileSync(path, expected);
  }
}
console.log(`${properties.length} tokens, ${aliases.length} Tailwind aliases, ${breakpoints.length} responsive breakpoints.`);
