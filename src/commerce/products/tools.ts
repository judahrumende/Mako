import { createHash } from "node:crypto";
import type { Product } from "./types.js";

function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

const formats = { txt: "text/plain", svg: "image/svg+xml", csv: "text/csv", html: "text/html" };
function product(
  id: string, keyword: string, scope: string, guide: string, example: string,
  render: (rows: string[]) => string, extension: keyof typeof formats = "txt",
): Product {
  function build(input: string) {
    requireValue(typeof input === "string" && input.trim() && Buffer.byteLength(input) <= 65536,
      "Supply nonempty text up to 64 KiB.");
    const rows = input.replaceAll("\r\n","\n").trim().split("\n").map(line => line.trim());
    requireValue(rows.length <= 500 && rows.every(line => line && line.length <= 1000 && !/[<>\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(line)),
      "Use up to 500 nonempty plain lines of 1000 characters each, without markup or control characters.");
    const content = render(rows) + "\n";
    requireValue(content.trim() && Buffer.byteLength(content) <= 262144, "Reduce the number or length of records.");
    return { filename: id + "." + extension, content, mime: formats[extension] };
  }
  return {
    id, keywords: [keyword], scope, inputGuide: guide, example, build,
    check(input, content) {
      try { return build(input).content === content; } catch { return false; }
    },
  };
}

function fields(line: string, count: number) {
  const values = line.split("|").map(value => value.trim());
  requireValue(values.length === count && values.every(Boolean), "Expected " + count + " populated fields separated by |.");
  return values;
}
function single(rows: string[], count: number) {
  requireValue(rows.length === 1, "Supply one line.");
  return fields(rows[0], count);
}
function date(value: string) {
  requireValue(/^\d{4}-\d{2}-\d{2}$/.test(value) && new Date(value).toJSON()?.slice(0,10) === value,
    "Use a valid YYYY-MM-DD date.");
  return value;
}
function choice(value: string, ...options: string[]) {
  requireValue(options.includes(value), "Choose one of " + options.join(", ") + ".");
  return value;
}
function unique(values: string[]) {
  requireValue(new Set(values).size === values.length, "Remove duplicate identifiers.");
}
function csv(rows: string[][]) {
  return rows.map(row => row.map(value => {
    const safe = /^[=+@-]/.test(value.normalize("NFKC").replace(/^[\s\p{Cf}]+/u,"")) ? "'" + value : value;
    return '"' + safe.replaceAll('"','""') + '"';
  }).join(",")).join("\r\n");
}
function records(rows: string[]) {
  requireValue(rows.length > 0, "Include at least one record.");
  return rows;
}

// Only this fixed program and stylesheet can execute under the document's CSP.
// Supplied text is rendered in escaped text nodes, never in executable source.
const filterScript = `"use strict";
const search = document.querySelector("input[type=search]");
const narrow = document.querySelector("input[type=checkbox]");
const rows = Array.from(document.querySelectorAll("tbody tr"));
const result = document.querySelector("output");
const stock = narrow.id === "stock";
function filter() {
  const term = search.value.trim().toLowerCase();
  let count = 0;
  for (const row of rows) {
    const cells = Array.from(row.cells, cell => cell.textContent.toLowerCase());
    const match = stock
      ? cells.some(cell => cell.includes(term)) && (!narrow.checked || cells[5] === "reorder")
      : !term || (narrow.checked ? cells[0] === term : cells[0].includes(term));
    row.hidden = !match;
    if (match) count++;
  }
  result.textContent = count ? count + " of " + rows.length + " shown" :
    stock ? "No stock matches these filters." : "No approved match. Ask staff before answering.";
}
search.addEventListener("input", filter);
narrow.addEventListener("change", filter);
filter();`;
const filterStyle = `body{font:1rem/1.5 system-ui;color:#18342c;background:#f7f8f4;margin:5vh auto;padding:0 5vw;max-width:66rem}
h1{font-size:clamp(1.8rem,5vw,3rem);letter-spacing:-.04em;margin:0}
input[type=search]{display:block;font:inherit;width:100%;padding:.75rem;border:1px solid #75827c;border-radius:.5rem;margin:.25rem 0 1rem}
input[type=checkbox]{accent-color:#175046}label,th{font-weight:600}
output{display:block;margin:1rem 0}div{overflow:auto;background:white;border-radius:.6rem}
table{border-collapse:collapse;width:100%;text-align:left}td,th{padding:.85rem;border-bottom:1px solid #e6e9e5;vertical-align:top;min-width:5rem;overflow-wrap:anywhere}
th{background:#184b41;color:white}a{color:#175046;display:inline-block;margin:1rem 0}
@media print{input,label,a{display:none}div{overflow:visible}td,th{min-width:0;padding:.3rem}}`;
const hash = (source: string) => "'sha256-" + createHash("sha256").update(source).digest("base64") + "'";
const escapeText = (text: string) => text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");

function offlineTable(headers: string[], rows: string[][], contact?: string) {
  const stock = contact === undefined;
  const title = stock ? "Stock register" : "Venue answers";
  const backup = stock ? `<a download="inventory.csv" href="data:text/csv;charset=utf-8,${encodeURIComponent(csv([headers,...rows]))}">Download all stock as CSV</a>` : "";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; base-uri 'none'; form-action 'none'; script-src ${hash(filterScript)}; style-src ${hash(filterStyle)}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title}</title><style>${filterStyle}</style></head>
<body><main><h1>${title}</h1>
<p>${stock ? "Offline snapshot. Reorder at or below the listed threshold." :
    "For unlisted questions, bookings or exceptions, refer to " + escapeText(contact) + ". Never confirm availability here."}</p>
<label>${stock ? "Search all columns" : "Search approved questions"}<input autocomplete="off" type="search"></label>
<label><input type="checkbox" id="${stock ? "stock" : "exact"}" ${stock ? "" : "checked"}> ${stock ? "Reorder only" : "Exact question only"}</label>
<output aria-live="polite"></output>
<div tabindex="0" role="region" aria-label="${title}"><table>
<thead><tr>${headers.map(name => "<th scope=col>" + escapeText(name) + "</th>").join("")}</tr></thead>
<tbody>${rows.map(row => "<tr>" + row.map(value => "<td>" + escapeText(value) + "</td>").join("") + "</tr>").join("\n")}</tbody></table></div>
${backup}</main><script>${filterScript}</script></body></html>`;
}

function puzzle(rows: string[]) {
  const words = rows.map(word => word.toUpperCase());
  unique(words);
  requireValue(words.length <= 16 && words.every(word => /^[A-Z]{3,16}$/.test(word)), "Use up to 16 distinct words of 3–16 letters.");
  const size = Math.max(10, words.length, ...words.map(word => word.length));
  let seed = 1;
  for (const char of words.join("")) seed = (31 * seed + char.charCodeAt(0)) >>> 0;
  function random(limit: number) {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0;
    return Math.floor(seed / 2 ** 32 * limit);
  }
  const grid = Array.from({length:size}, () => Array.from({length:size}, () => String.fromCharCode(65 + random(26))));
  const available = grid.map((_,i) => i);
  const key = words.map(word => {
    const y = available.splice(random(available.length),1)[0];
    const x = random(size - word.length + 1);
    const reverse = random(2);
    grid[y].splice(x,word.length,...(reverse ? [...word].reverse() : [...word]));
    const start = reverse ? x + word.length : x + 1;
    const end = reverse ? x + 1 : x + word.length;
    return word + " · row " + (y+1) + ", column " + start + " to " + end;
  });
  return ["WORD HUNT   /   Read across in either direction", "", ...grid.map(row => row.join("  ")),
    "", ...words.map(word => "[ ] " + word), "\n\fANSWER KEY   /   Count from top left", ...key].join("\n");
}

function colour(value: string) {
  requireValue(/^#[0-9a-f]{6}$/i.test(value), "Use six hexadecimal digits after #.");
  return value;
}

export const tools: Product[] = [
  product("meeting-actions", "meeting action register",
    "Sort authorised meeting commitments by deadline and flag missing owners and dates in a CSV register.",
    "One commitment per line as transcript reference | owner or ? | YYYY-MM-DD or ? | action.",
    "03:24|Maya|2027-03-05|Send revised brief\n08:11|?|?|Choose a venue",
    rows => {
      const actions = rows.map(line => {
        const [ref,owner,due,action] = fields(line,4);
        return [due === "?" ? "Unknown" : date(due),owner === "?" ? "Unknown" : owner,action,ref,
          [owner === "?" && "Confirm owner",due === "?" && "Confirm deadline"].filter(Boolean).join(" and ") || "Assigned"];
      });
      return csv([["Due","Owner","Action","Source","Follow-up"], ...actions.sort()]);
    }, "csv"),

  product("alt-text", "product alt text",
    "Create an image-to-SKU CSV of alt text from supplied visible details. Decorative images receive empty alt text.",
    "Up to 50 lines as image file | SKU | product name | visible details or decorative.",
    "a.jpg|T12|Canvas tote|navy with striped handles\nb.jpg|T12|Canvas tote|decorative",
    rows => {
      requireValue(rows.length <= 50, "Maximum 50 images.");
      const items = rows.map(line => {
        const [file,sku,name,details] = fields(line,4);
        const decorative = details.toLowerCase() === "decorative";
        return [file,sku,decorative ? "decorative" : "informative",decorative ? "" : name + ", " + details];
      });
      unique(items.map(item => item[0]));
      return csv([["Image","SKU","Role","Alt"],...items]);
    }, "csv"),

  product("mini-course", "ai mini course",
    "Five written lessons and a self-test on evidence-based prompting using a supplied practice passage.",
    "One line as AI tool | writing task | non-private practice passage.",
    "Chat assistant|Write a launch announcement|The studio opens on Friday. Bookings open on Monday.",
    rows => {
      const [tool,task,source] = single(rows,3);
      return [
        task + "   /   A prompt workshop in " + tool,
        "Setup\nOpen a blank chat in " + tool + ". Save each reply separately for comparison. Use this practice passage only.\n“" + source + "”",
        "1   Set a baseline\nPaste the passage followed by “" + task + "”. Underline every claim you cannot trace to the passage.",
        "2   Bound the evidence\nTry again in a fresh chat. Add “Use only the supplied passage. List missing facts separately.” Compare the underlined claims.",
        "3   Control the format\nAdd “Use a short headline and two sentences for a first-time reader.” Check the sentence count and circle jargon.",
        "4   Test uncertainty\nAsk “Which details need confirmation? Quote the supporting words for every other fact.” Check each quote against the passage.",
        "5   Edit for delivery\nRemove unsupported details. Read the result aloud. Have a peer reconstruct the facts from your copy and compare with the passage.",
        "Self-test\nWhy start fresh? What if a quote is missing? Does a fluent reply establish accuracy?",
        "Answer key\nIsolate the prompt change. Remove or verify the unsupported claim. No, compare each claim with its source.",
      ].join("\n\n");
    }),

  product("venue-faq","venue faq lookup",
    "Offline HTML FAQ with exact and partial question search, policy citations and staff escalation for unknowns.",
    "First line is the staff contact. Follow with approved question | answer | policy source lines. Avoid booking promises.",
    "Reception desk\nWhen do doors open?|Doors open at 6 pm.|Visitor guide p. 2",
    ([contact,...lines]) => {
      const entries = records(lines).map(line => fields(line,3));
      unique(entries.map(([q]) => q.toLowerCase()));
      return offlineTable(["Question","Approved answer","Source"], entries.sort(), contact);
    }, "html"),

  product("deal-directory","seasonal deals directory",
    "Group authorised deals by category, show sponsorship and exclude expired codes as of a supplied date.",
    "First line YYYY-MM-DD. Then category | merchant | code | terms | inclusive expiry YYYY-MM-DD | sponsored or organic.",
    "2027-01-01\nBooks|Leaf|READ|10% off paperbacks|2027-01-31|organic",
    ([asOf,...lines]) => {
      const entries = records(lines).map(line => {
        const [category,merchant,code,terms,end,label] = fields(line,6);
        return [category,date(end),merchant,code,terms,choice(label,"organic","sponsored")];
      }).filter(([,end]) => end >= date(asOf)).sort();
      return ["DEALS   /   " + asOf,"Merchant terms supplied. Confirm code at checkout.",
        ...entries.map(([category,end,merchant,code,terms,label]) => category + " · " + merchant + " [" + label + "]\n" + code + " — " + terms + "\nThrough " + end),
        entries.length + " listings included"].join("\n\n");
    }),

  product("word-search","printable word search","One printable horizontal word search with a coordinate answer key.",
    "Up to 16 distinct words, one per line, each 3–16 letters A–Z.","ORCHID\nROSE\nLILY\nFERN",puzzle),

  product("botanical-art","botanical clip art",
    "Transparent scalable SVG of a stylised five-petal Australian waxflower sprig.",
    "One line with six-digit hex colours for petals | centre | foliage.",
    "#e58cab|#ffc451|#285747",
    rows => {
      const [petal,centre,leaf] = single(rows,3).map(colour);
      const bloom = [0,72,144,216,288].map(angle =>
        `<ellipse transform="rotate(${angle})" cy="-31" rx="24" ry="34" fill="${petal}"/>`).join("");
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 400">
<title>Waxflower sprig</title>
<path d="M130 380Q200 240 130 85M157 300L65 205M155 222L242 148" stroke="${leaf}" stroke-width="7" fill="none"/>
<g fill="${leaf}"><path d="M151 333Q65 318 40 255Q133 282 151 333M166 266Q218 212 303 225Q226 274 166 266M151 152Q180 59 229 34Q197 125 151 152"/></g>
${[[130,85,1],[65,205,0.83],[242,148,0.92]].map(([x,y,s]) =>
        `<g transform="translate(${x} ${y}) scale(${s})">${bloom}<circle r="22" fill="${centre}"/><circle r="9" fill="${leaf}"/></g>`).join("\n")}
</svg>`;
    },"svg"),

  product("hobby-guide","hobby tutorial checklist",
    "Convert tested hobby notes into a printable supply checklist, numbered tutorial and troubleshooting index.",
    "First line project | comma-separated supplies. Then one line per step as instruction | expected result | correction.",
    "Paper fan|1 sheet of paper, ribbon\nFold alternating pleats|Edges line up|Refold using the first pleat as a guide\nTie one end|Pleats spread evenly|Loosen the ribbon",
    ([header,...lines]) => {
      const [title,supplies] = fields(header,2);
      const steps = records(lines).map(line => fields(line,3));
      const list = supplies.split(",").map(item => item.trim());
      requireValue(list.every(Boolean),"List each supply.");
      return [title,"GATHER",...list.map(item => "[ ] " + item),"MAKE",
        ...steps.map(([action,goal],i) => (i+1) + ". " + action + "\n   Check · " + goal),
        "TROUBLESHOOT",...steps.map(([,goal,fix],i) => "Step " + (i+1) + " · If you cannot confirm “" + goal + "” — " + fix)].join("\n");
    }),

  product("tone-editor","email tone variants",
    "Three editable email drafts with warm, direct and formal framing. The supplied message stays intact. Nothing is sent.",
    "One line as recipient | sender | message body without greeting or signature.",
    "Sam|Jules|Please confirm delivery by 5 pm on Friday.",
    rows => {
      const [to,from,body] = single(rows,3);
      return [["WARM","Hi ","I hope your week is going well.","Many thanks"],
        ["DIRECT","Hello ","","Thanks"],["FORMAL","Dear ","I am writing to follow up on the following matter.","Kind regards"]]
        .map(([label,greeting,intro,end]) => [label,greeting + to + ",",intro,body,end + ",\n" + from].filter(Boolean).join("\n\n")).join("\n\n———\n\n");
    }),

  product("apparel-mockups","shirt placement mockup",
    "Editable SVG T-shirt schematic with a centred print guide and separate removable design layer.",
    "One line as shirt colour | design colour (both #RRGGBB) | print width in whole percent of torso width (10–80).",
    "#374059|#ffdd99|60",
    rows => {
      const [shirt,ink,width] = single(rows,3);
      requireValue(/^(?:[1-7]\d|80)$/.test(width) && colour(shirt).toLowerCase() !== colour(ink).toLowerCase(),"Use distinct colours and a width of 10–80.");
      const size = Number(width)*2;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 440 460">
<title>Placement mockup</title>
<path id="shirt" fill="${shirt}" stroke="#888" d="M120 70L180 50Q220 108 260 50L320 70L410 158L350 214L320 186V400H120V186L90 214L30 158Z"/>
<g transform="translate(${220-size/2} 140) scale(${size/100})">
<path id="design" fill="${ink}" d="M0 90L35 25L48 45L70 10L100 90Z"/><circle cx="23" cy="15" r="12" fill="${ink}"/>
<rect id="guide" width="100" height="100" stroke="${ink}" stroke-dasharray="3 2" fill="none"/></g>
<rect y="416" width="440" height="44" fill="white"/><text x="220" y="442" text-anchor="middle">Mockup · ${width}% of torso width · Front</text></svg>`;
    },"svg"),

  product("nature-hunt","nature scavenger hunt",
    "Printable seasonal observation cards and adult supervision checklist from local sightings.",
    "First line location | season. Then one line per local subject as name | visual clue.",
    "River trail|Autumn\nGum tree|Smooth pale bark\nDuck|A ripple shaped like a V",
    ([header,...lines]) => {
      const [place,season] = fields(header,2);
      const cards = records(lines).map(line => fields(line,2));
      return [place + " · " + season,"Adults · Check the route first. Stay together on public paths. Observe from a distance. Leave plants and animals untouched.",
        ...cards.map(([,hint],i) => "CARD " + (i+1) + "\nLook for “" + hint + "”\nSketch one detail you notice.\n\n——————————"),
        "ADULT KEY   /   Tick only what you see", ...cards.map(([name],i) => "[ ] " + (i+1) + " · " + name)].join("\n\n");
    }),

  product("release-notes","software release notes",
    "Group approved public changes into a release draft with issue references and a review checklist.",
    "First line release version. Follow with public issue ID | breaking, added, changed or fixed | approved public summary. Exclude confidential details.",
    "v2.1\nAPP-45|fixed|Saved filters persist on reload.\nAPP-52|added|Export a single view.",
    ([version,...lines]) => {
      const categories = ["breaking","added","changed","fixed"];
      const issues = records(lines).map(line => {
        const [id,kind,summary] = fields(line,3);
        return [id,choice(kind,...categories),summary];
      });
      unique(issues.map(([id]) => id));
      return [version + "   /   " + issues.length + " changes",...categories.flatMap(kind => {
        const entries = issues.filter(([,type]) => type === kind);
        return entries.length ? ["\n" + kind.toUpperCase(), ...entries.map(([id,,summary]) => "• " + summary + " (" + id + ")")] : [];
      }), "\nINTERNAL REVIEW   /   Remove before publishing",
      ...issues.map(([id,kind]) => id + "   [ ] Shipped   [ ] Public wording checked" + (kind === "breaking" ? "   [ ] Migration documented" : ""))].join("\n");
    }),

  product("price-watch","equipment price watch",
    "Compare two supplied full AUD prices per exact variant including delivery and flag in-stock drops meeting a target.",
    "Each line as retailer and variant with condition | previous price | previous shipping | current price | current shipping | minimum drop | available or unavailable. AUD numbers only.",
    "West shop / 300mm lens new|500|10|450|15|25|available",
    lines => {
      function cents(value: string) {
        requireValue(/^\d{1,8}(?:\.\d{1,2})?$/.test(value),"Use positive AUD amounts or zero, with at most two decimal places.");
        return Math.round(Number(value)*100);
      }
      const money = (amount: number) => (amount/100).toFixed(2);
      const items = lines.map(line => {
        const [variant,p,s,q,t,target,status] = fields(line,7);
        const previous = cents(p)+cents(s), current = cents(q)+cents(t), drop = previous-current;
        const minimum = cents(target);
        const flag = choice(status,"available","unavailable") === "unavailable" ? "OUT OF STOCK" :
          drop > 0 && drop >= minimum ? "ALERT" : "WATCH";
        return [variant,money(previous),money(current),money(drop),money(minimum),flag];
      });
      unique(items.map(([variant]) => variant));
      return csv([["Retailer / variant","Previous delivered AUD","Current delivered AUD","Drop AUD","Minimum AUD","Status"],...items]);
    },"csv"),

  product("inventory-app","inventory stock register",
    "Offline HTML inventory snapshot with search, duplicate SKU checks, reorder filter and full CSV export.",
    "One line per item as unique SKU | name | location | quantity | reorder level. Allow three decimal places.",
    "FAB-7|Linen in metres|Bin 2|3.125|5\nZIP-2|Brass zip|Bin 1|20|4",
    rows => {
      const items = rows.map(line => {
        const [sku,name,bin,count,min] = fields(line,5);
        requireValue([count,min].every(value => /^\d{1,9}(?:\.\d{1,3})?$/.test(value)), "Use nonnegative stock counts with up to three decimal places.");
        return [sku,name,bin,count,min,Number(count) <= Number(min) ? "Reorder" : "Above threshold"];
      });
      unique(items.map(([sku]) => sku.normalize("NFKC").toUpperCase()));
      return offlineTable(["SKU","Item","Location","Quantity","Reorder level","Status"],items.sort());
    },"html"),

  product("manual-search","manual parts index",
    "Build a parts index and exact number or alias lookup with model, revision and page references.",
    "First line model | revision | part to find. Follow with number | part name | page. Supply authorised labels only, no procedures.",
    "Studio 5|Rev B|Tray\nP-15|Tray|11\nP-22|Stand|13",
    ([header,...lines]) => {
      const [model,revision,query] = fields(header,3);
      const parts = records(lines).map(line => {
        const [code,name,page] = fields(line,3);
        requireValue(/^[1-9]\d{0,5}$/.test(page),"Enter a positive page number.");
        return {code,name,label:name + " · " + code + " · p. " + page};
      });
      const matches = parts.filter(({code,name}) => [code,name].some(value => value.toLowerCase() === query.toLowerCase()));
      return [model + "   /   " + revision,"Exact lookup · " + query, ...matches.map(part => part.label),
        matches.length ? "Confirm against the cited edition." : "No exact match in this index.",
        "\nPARTS INDEX", ...parts.map(part => part.label).sort()].join("\n");
    }),

  product("ai-jobs","remote ai jobs board",
    "Compile authorised remote listings by time zone and skill with sponsorship labels and application links. Exclude closed dates.",
    "First line YYYY-MM-DD. Then time zone | skill | role | employer | inclusive closing YYYY-MM-DD | HTTPS application URL | paid or organic.",
    "2027-02-01\nAEST|Python|AI engineer|Coast|2027-02-28|https://jobs.example.org/11|organic",
    ([asOf,...lines]) => {
      date(asOf);
      const jobs = records(lines).map(line => {
        const [zone,skill,role,employer,end,link,label] = fields(line,7);
        requireValue(/^https:\/\/[^\s\\]+$/.test(link) && URL.canParse(link) && !new URL(link).username && !new URL(link).password,
          "Use a valid public HTTPS application link.");
        return [zone,skill,date(end),role,employer,link,choice(label,"paid","organic")];
      }).filter(([,,end]) => end >= asOf).sort();
      unique(jobs.map(job => job[5]));
      return ["REMOTE AI   /   " + asOf + "   /   " + jobs.length + " listings",
        ...jobs.map(([zone,skill,end,role,employer,link,label]) =>
          zone + " · " + skill + "\n" + role + " at " + employer + " [" + label + " listing]\nCloses " + end + "\n" + link)].join("\n\n");
    }),
];
