import { createHash } from "node:crypto";
import type { Product } from "./types.js";

type Rows = string[][];
const formats = {
  txt: "text/plain", html: "text/html", svg: "image/svg+xml",
  csv: "text/csv", tsv: "text/tab-separated-values", json: "application/json",
};

function requireInput(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message);
}

function product(
  id: string, keyword: string, scope: string, fields: string, example: string,
  format: keyof typeof formats, render: (rows: Rows) => string,
  verify: (rows: Rows, content: string) => boolean, limit = 1,
): Product {
  const inputGuide = (limit === 1 ? "One line" : `Up to ${limit} lines`) + " with | between fields. " + fields;
  function parse(input: string) {
    requireInput(typeof input === "string" && Buffer.byteLength(input) <= 65536, "Maximum 64 KiB.");
    const rows = input.trim().split(/\r?\n/).map(line => line.split("|").map(v => v.trim()));
    const count = example.split("\n")[0].split("|").length;
    requireInput(rows.length <= limit && rows.every(row => row.length === count && row.every(v =>
      v && v.length <= 500 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}<>\uFFFE\uFFFF]/u.test(v))), inputGuide);
    return rows;
  }
  function build(input: string) {
    const content = render(parse(input)) + "\n";
    requireInput(Buffer.byteLength(content) <= 262144, "Use fewer or shorter fields.");
    return { filename: id + "." + format, mime: formats[format], content };
  }
  return {
    id, keywords: [keyword], scope, inputGuide, example, build,
    check(input, content) {
      try { return build(input).content === content && verify(parse(input), content); }
      catch { return false; }
    },
  };
}

const escapeText = (s: string) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
// Only this fixed script is authorised by the worksheet CSP. Answers come
// from integer arithmetic and are read as text, never executed.
const marker = `for (const button of document.querySelectorAll("button")) {
  button.addEventListener("click", () => {
    const week = button.closest("section");
    let score = 0;
    for (const input of week.querySelectorAll("input")) {
      const correct = input.value.trim() === input.dataset.answer;
      if (correct) score++;
      input.nextElementSibling.textContent = correct ? "Correct" : "Try again";
    }
    week.querySelector("output").textContent = score + " of 8 correct";
  });
}`;

function sheet(title: string, body: string, interactiveMath = false) {
  const scripts = interactiveMath ? "'sha256-" + createHash("sha256").update(marker).digest("base64") + "'" : "'none'";
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src ${scripts}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeText(title)}</title><style>
body{margin:0 auto;max-width:38rem;padding:6vw;background:#f9f6ed;color:#17382f;text-align:center;font:1.15rem/1.55 Georgia,serif;overflow-wrap:anywhere}
h1{font-size:clamp(2rem,7vw,4rem);line-height:1.04;font-weight:400}section{border-top:1px solid #998459;padding:1.5rem 0;break-inside:avoid}
h2{font:600 .85rem sans-serif;text-transform:uppercase;letter-spacing:.16em;color:#73411d}label{display:block;margin:1rem auto;text-align:left}input,button,textarea{font:inherit;max-width:90%;accent-color:#17382f}
button{background:#17382f;color:white;border:0;padding:.5rem 1rem;cursor:pointer}
textarea{display:block;width:100%;min-height:6rem}output{display:block}span{font-size:.9em}
@media print{button{display:none}.week:nth-of-type(n+2),details{break-before:page}body{padding:0;font-size:12pt}label{margin:.7rem auto}}</style>
<body><h1>${escapeText(title)}</h1>${body}${interactiveMath ? "<script>" + marker + "</script>" : ""}</body></html>`;
}

function noticeDigest(grant: boolean) {
  return product(grant ? "grant-watch" : "tender-watch", grant ? "club grant calendar" : "trade tender digest",
    "Sort supplied " + (grant ? "grant" : "tender") + " notices by closing day and region with source links. No monitoring or eligibility decision.",
    "Closing date YYYY-MM-DD | region | title | conditions | public HTTPS source",
    "2027-03-01 | WA | " + (grant ? "Club renewal | Local sports clubs" : "Grounds maintenance | Site visit required") + " | https://example.org/notice",
    "txt", rows => {
      for (const [day,,,,url] of rows) {
        requireInput(/^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
          new Date(day).toISOString().startsWith(day), "Use a valid calendar date.");
        requireInput(/^https:\/\/[^\s\\]+$/.test(url) && URL.canParse(url) && !new URL(url).username && !new URL(url).password,
          "Supply an HTTPS address without credentials.");
      }
      rows.sort(([a,b],[c,d]) => a < c ? -1 : a > c ? 1 : b < d ? -1 : b > d ? 1 : 0);
      return (grant ? "Grant calendar" : "Tender digest") + "\nConfirm closing times and conditions at the source.\n" +
        rows.map(([day,region,title,conditions,url]) => `\nCloses ${day} · ${region}\n${title}\n${grant ? "Eligibility" : "Requirements"} · ${conditions}\n${url}`).join("\n");
    }, (rows,c) => rows.every(([day,,,,url]) => c.includes("Closes " + day) && c.includes(url)), 200);
}

function deck(phrases: boolean) {
  return product(phrases ? "phrase-decks" : "study-cards", phrases ? "bilingual phrase deck" : "study flashcards",
    "Anki import with " + (phrases ? "supplied bilingual phrases, examples and topic tags." : "forward and reverse cards from supplied facts with page references."),
    phrases ? "Phrase | translation | usage example | single topic tag" : "Term | definition | page reference",
    phrases ? "Bonjour | Hello | Bonjour Madame | greetings" : "Radius | Distance from centre to circumference | Geometry p. 8",
    "tsv", rows => {
      const cards = rows.flatMap(([term,back,note,tag]) => {
        requireInput(!phrases || /^[\p{L}\p{N}_-]+$/u.test(tag), "Use one word for the topic tag.");
        return phrases ? [[term, back + " · " + note, tag]] :
          [[term, back + " · " + note], ["Name the term — " + back, term + " · " + note]];
      });
      requireInput(new Set(cards.map(([key]) => key)).size === cards.length, "Card fronts must be unique.");
      requireInput(cards.flat().every(v => !/^[=+@#"\-]/.test(v.normalize("NFKC"))), "Avoid formula prefixes, quotes and # at the start of a card.");
      return "#separator:Tab\n#html:false\n" + (phrases ? "#tags column:3\n" : "") + cards.map(card => card.join("\t")).join("\n");
    }, (rows,c) => c.split("\n").filter(line => line.includes("\t")).length === rows.length * (phrases ? 1 : 2), 250);
}

function fraction(n: number, d: number) {
  let a = n, b = d;
  while (b) [a,b] = [b,a % b];
  return d === a ? String(n/a) : n/a + "/" + d/a;
}

export const studio: Product[] = [
  product("salon-posts", "salon social captions", "Twelve editable text captions for openings, rebooking, hours and a new service.",
    "Salon | new service | open slot | hours | booking destination",
    "Sage | curl shaping | Friday at 2 | Tue–Sat 9–5 | sage.example/book", "txt",
    ([[name,service,slot,hours,book]]) => [
      ["Vacancy", `A chair is free ${slot}. Could it be yours?`, `Planning a refresh? We have an opening ${slot}.`, `Your next salon day could be ${slot}. Check the calendar before you head in.`],
      ["Rebook", "Love the length right now? Book your next trim while it’s fresh in your mind.", "Between visits? Pick a date for your next appointment.", "Check your diary before you leave the chair. Let’s line up your next visit."],
      ["Hours", `Planning your week? Our hours are ${hours}.`, `Save these salon hours for your next visit — ${hours}.`, `When can you find us in the studio? ${hours}.`],
      ["Launch", `New on our menu — ${service}.`, `Curious about ${service}? Ask us at your next appointment.`, `Meet our newest service, ${service}. Bring along your inspiration.`],
    ].flatMap(([topic,...posts]) => posts.map((text,i) => `${topic} ${i+1}\n${text}\n${name} · Book via ${book}`)).join("\n\n"),
    (_,c) => c.split("\n\n").length === 12),

  product("pet-portraits", "pet portrait illustration", "Personalised square SVG cat or dog illustration in a single coat colour. No photo matching.",
    "Pet name up to 20 letters | cat or dog | hex coat colour",
    "Poppy | cat | #cb875b", "svg", ([[name,kind,coat]]) => {
      requireInput(/^[\p{L}][\p{L} ’'-]{0,19}$/u.test(name) && /^(cat|dog)$/.test(kind) && /^#[\da-f]{6}$/i.test(coat), "Check name, species and #RRGGBB colour.");
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="1200" height="1200">
<title>${name}</title><rect width="600" height="600" fill="#fff0d9"/><circle cx="300" cy="262" r="225" fill="#a5c7bc"/>
<g fill="${coat}" stroke="#33272b" stroke-width="8" stroke-linejoin="round">
${kind === "cat" ? '<path d="M130 268L135 79 266 162Q300 155 334 162L465 79 470 268Q499 438 300 438T130 268Z"/>' :
'<ellipse cx="300" cy="277" rx="160" ry="161"/><path d="M209 143Q74 130 81 338Q160 405 209 143M391 143Q526 130 519 338Q440 405 391 143"/>'}
<ellipse cx="300" cy="349" rx="91" ry="59" fill="#fff8ec"/><path fill="#33272b" d="M278 322H322L300 344Z"/>
<path fill="none" d="M300 344Q284 380 255 359M300 344Q316 380 345 359"/></g>
${[231,369].map(x=>`<circle cx="${x}" cy="259" r="25" fill="#33272b" stroke="white" stroke-width="5"/><circle cx="${x-6}" cy="252" r="6" fill="white"/>`).join("")}
<text x="300" y="555" text-anchor="middle" font-family="serif" font-size="${Math.min(56,Math.floor(500/name.length))}" fill="#33272b">${name}</text></svg>`;
    }, ([[name,,coat]],c) => c.includes(coat) && c.includes(name + "</text>")),

  product("photo-portal", "photography client portal", "Offline printable HTML portal with a shoot timeline, shot checklist, review log and handover. Edits last until reload.",
    "Studio | booking date | shoot date | delivery date | comma-separated shots | revision terms | delivery method",
    "Field Studio | 2 May | 6 May | 20 May | ceremony, family, portraits | One edit round | Private gallery",
    "html", ([[studio,start,shoot,due,shots,terms,method]]) => {
      const list = shots.split(",").map(s => s.trim());
      requireInput(list.every(Boolean), "Name each shot.");
      const task = (text: string) => `<label><input type="checkbox"> ${escapeText(text)}</label>`;
      return sheet(studio, `<p>Your shoot · ${escapeText(shoot)}</p>
        <p>Print to keep your notes before closing. Changes stay on this page only.</p>
        <section><h2>Booking · ${escapeText(start)}</h2>
        ${task("Confirm location and arrival time")}${task("Agree on image permissions")}
        <label>Arrival instructions<textarea></textarea></label></section>
        <section><h2>Shot list · ${escapeText(shoot)}</h2>${list.map(task).join("")}</section>
        <section><h2>Review log</h2><p>${escapeText(terms)}</p>
        <label>Record date, proof version, reviewer and requested changes<textarea></textarea></label>
        <label>Approved frame numbers<textarea></textarea></label>
        ${task("Confirm final selection in writing")}</section>
        <section><h2>Delivery · ${escapeText(due)}</h2><p>${escapeText(method)}</p>
        ${task("Check recipient and test private access")}${task("Confirm files downloaded and backed up")}</section>`);
    }, ([[,,,,shots]],c) => (c.match(/type="checkbox"/g) || []).length === shots.split(",").length + 5),

  product("party-invites", "party invitation template", "Printable mobile invitation with rain date in editable static HTML.",
    "Theme | time and date | venue | RSVP instructions | rain date",
    "Pool party | 6 May at noon | Rose Gardens | Reply to host by 1 May | 13 May at noon",
    "html", ([[theme,...values]]) => sheet(theme, ["Join us","Where","RSVP","If it rains"].map((s,i) =>
      `<section><h2>${s}</h2>${escapeText(values[i])}</section>`).join("")), (_,c) => c.split("</section>").length === 5),

  product("maths-packs", "fraction practice sheets", "Four printable weekly fraction addition worksheets with offline self-marking and 32 reduced answers.",
    "Class label | starting denominator 2 to 9", "Year 6 | 4", "html", ([[label,base]]) => {
      requireInput(/^[2-9]$/.test(base), "Use a starting denominator from 2 to 9.");
      const keys: string[] = [];
      const weeks = Array.from({length:4}, (_,w) => {
        const questions = Array.from({length:8}, (_,i) => {
          const b = Number(base) + i, d = [b,b*2,b+1,b+3][w], a = 1 + i% (b-1), n = w === 3 ? d+1 : d-1;
          const answer = fraction(a*d+n*b,b*d);
          keys.push(`<li>${w+1}.${i+1}   ${answer}</li>`);
          return `<label>${i+1})    ${a}/${b} + ${n}/${d} = <input size="8" maxlength="12" data-answer="${answer}"> <span></span></label>`;
        });
        return `<section class="week"><h2>Week ${w+1} · ${["Like denominators","Related denominators","Unlike denominators","Improper fractions"][w]}</h2>
          ${questions.join("")}<button>Check week ${w+1}</button><output aria-live="polite"></output></section>`;
      });
      return sheet(label, `<p>Add and simplify. Enter a whole number or a reduced fraction such as 5/3. Leave out spaces.</p>
        ${weeks.join("")}<details open><summary>Answer key</summary><ul>${keys.join("")}</ul></details>`, true);
    }, (_,c) => (c.match(/<li>\d\.\d   \d+/g) || []).length === 32 && (c.match(/data-answer=/g) || []).length === 32),

  deck(false),
  product("studio-workflows", "studio workflow recipes", "Three project handoff recipes in JSON with manual triggers and acceptance checks. No automation runtime or n8n import.",
    "Project | designer role | reviewer role | delivery channel",
    "Spring campaign | Art lead | Editor | Shared drive", "json", ([[project,designer,reviewer,channel]]) =>
      JSON.stringify({project, steps:[
        {trigger:"Brief accepted",owner:designer,folders:["01 Source","02 Proofs","03 Release"].map(s => project+" / "+s),check:"Confirm source rights and restrict client access to approved copies."},
        {trigger:"Proof saved",owner:reviewer,task:`Review ${project} against the brief. Return numbered changes to ${designer}.`,check:"Record approval with file version and date."},
        {trigger:"Version approved",owner:designer,task:`Copy approved version to 03 Release. Verify recipient access in ${channel}.`,check:"Match the received file to the approved version and log receipt."},
      ]}, null, 2), (_,c) => JSON.parse(c).steps.length === 3),
  noticeDigest(true),
  product("trade-cv", "trade cv matcher", "Plain-text CV extract and exact phrase gap report for a target role. No credential verification.",
    "Role | semicolon-separated requirements | semicolon-separated approved experience statements",
    "Apprentice | stock control; first aid | Managed stock control for a workshop; Logged daily deliveries",
    "txt", ([[role,needs,experience]]) => {
      const requirements = needs.split(";").map(s => s.trim());
      const facts = experience.split(";").map(s => s.trim());
      requireInput([...requirements,...facts].every(Boolean), "List non-empty requirements and statements.");
      const normal = (s:string) => " " + s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu," ").trim() + " ";
      const matches = requirements.map(r => facts.findIndex(f => normal(f).includes(normal(r))));
      return `${role}\nRelevant experience\n${facts.map((f,i) => (i+1)+". "+f).join("\n")}\n\nPhrase check · remove before sending\n` +
        requirements.map((r,i) => r+" — "+(matches[i] < 0 ? "What evidence can you provide?" : "See statement "+(matches[i]+1))).join("\n");
    }, ([[,needs]],c) => needs.split(";").every(r => c.includes(r.trim()+" — "))),
  noticeDigest(false),

  product("po-extract", "purchase order line check", "CSV of pasted AUD order lines with recalculated amounts and mismatches. Excludes PDF processing.",
    "Order ID | SKU | whole quantity | unit AUD | stated line AUD. Use alphanumeric IDs with optional hyphens.",
    "PO-1 | A1 | 3 | 1.15 | 3.45\nPO-1 | B2 | 2 | 3 | 6.01",
    "csv", rows => {
      function cents(s:string) {
        requireInput(/^\d{1,7}(?:\.\d{1,2})?$/.test(s), "Enter non-negative AUD with up to two decimal places.");
        const [whole,part=""] = s.split(".");
        return Number(whole)*100 + Number(part.padEnd(2,"0"));
      }
      return ["order,sku,quantity,unit_aud,stated_aud,calculated_aud,check", ...rows.map(([order,sku,q,unit,total]) => {
        requireInput([order,sku].every(v => /^[A-Za-z0-9][A-Za-z0-9-]{0,49}$/.test(v)) && /^[1-9]\d{0,5}$/.test(q), "Use valid IDs and quantity 1 to 999999.");
        const amount = Number(q)*cents(unit);
        return [order,sku,q,unit,total,(amount/100).toFixed(2),amount===cents(total) ? "OK" : "MISMATCH"].join(",");
      })].join("\r\n");
    }, (rows,c) => c.trim().split("\n").length === rows.length+1 && !/(?:^|,)[=+@-]/m.test(c), 500),

  product("podcast-pack", "podcast promotion pack", "Chapter notes, three clip candidates and five promotional captions from supplied episode highlights.",
    "At least three chronological rows of MM:SS | speaker | approved highlight | episode destination",
    "00:00 | Jo | Why gardens matter | example.org/show\n03:40 | Ali | Saving seed | example.org/show\n10:02 | Jo | Growing in small spaces | example.org/show",
    "txt", rows => {
      let last = -1;
      for (const [mark,,,link] of rows) {
        const [min,sec] = mark.split(":").map(Number);
        requireInput(rows.length >= 3 && /^\d{2,3}:[0-5]\d$/.test(mark) && min*60+sec > last && link === rows[0][3], "Use three or more increasing times and one episode destination.");
        last = min*60+sec;
      }
      const chapters = rows.map(([time,who,what]) => `${time} · ${who} — ${what}`);
      const picks = [chapters[0],chapters[Math.floor(rows.length/2)],chapters.at(-1)];
      return "Chapters\n"+chapters.join("\n")+"\n\nClip starts to review\n"+picks.join("\n")+
        "\n\nPromotional captions\n"+["This episode opens with","Halfway through the chapter list","Our closing chapter","Start listening here","Save this chapter for later"].map((intro,i) =>
          `${intro} — ${picks[i%3]}\n${rows[0][3]}`).join("\n\n");
    }, (rows,c) => c.split("\n"+rows[0][3]+"\n").length === 6, 100),

  product("reunion-trivia", "family trivia pack", "Four printable rounds using your approved questions, with team scorecard and host key.",
    "Exactly four distinct themes, one or more lines per theme. Theme | question | answer",
    "Places | Where was our first picnic? | Perth\nFood | Favourite cake? | Lemon\nPets | First dog? | Pip\nMusic | First instrument? | Flute",
    "txt", rows => {
      const themes = [...new Set(rows.map(r=>r[0]))];
      requireInput(themes.length===4,"Provide four distinct themes.");
      const rounds = themes.map(theme=>rows.filter(r=>r[0]===theme));
      return "Read each round aloud. Allow 30 seconds per question. Swap sheets and award one point per correct answer.\n\n"+
        rounds.map((rs,i)=>`Round ${i+1} · ${themes[i]}\n`+rs.map(([,q],j)=>`${j+1}. ${q} __________`).join("\n")).join("\n\n")+
        "\n\nTeam score\n"+rounds.map((rs,i)=>themes[i]+" ___ / "+rs.length).join("\n")+"\nTotal ___ / "+rows.length+
        "\n\f\nHost key\n"+rounds.map((rs,i)=>themes[i]+"\n"+rs.map(([,,a],j)=>(j+1)+". "+a).join("\n")).join("\n\n");
    }, (_,c) => c.split("Round ").length >= 5 && c.includes("Host key"), 80),
  deck(true),

  product("interview-practice", "mock interview practice", "Structured text interview and self-scoring rubric with an answer assembled from supplied experience.",
    "Role | skill | situation | task | action | observed result",
    "Receptionist | prioritisation | Two visitors arrived together | Manage the queue | I checked booking times | Both arrived on time",
    "txt", ([[role,skill,situation,task,action,result]]) =>
      `${role} · Interview rehearsal\nAnswer aloud in 90 seconds per question.\n\n1. When did ${skill} matter most in your work?\n2. What was your responsibility when this happened — ${situation}?\n3. What alternative did you consider, and why did you choose this approach?\n4. How did you verify the outcome?\n5. What would you change as a ${role}?\n\nScore your first answer out of four. Give one point each for a specific situation, a personal responsibility, a concrete action and an observed result. Repeat the answer adding missing details.\n\nCompare after practice\nSituation — ${situation}\nMy task — ${task}\nMy action — ${action}\nOutcome — ${result}`,
    ([[,,,,action,result]],c) => c.includes("My action — "+action) && c.includes("Outcome — "+result)),

  product("mystery-night", "dinner mystery kit", "A 45-minute missing painting game for six guests with role cards, three clues and a separate solution page.",
    "Venue | painting title", "North Hall | Midnight Tide", "txt", ([[venue,title]]) =>
      `The empty frame at ${venue}\n\nAt 8 pm the gallery lights went out. When they came back, “${title}” had vanished. Exactly one guest hid it. Everyone tells the truth about the evidence on their card.\n\nHost · Cut the six cards apart. Allow ten minutes for introductions, ten for interviews, then open one clue every five minutes. Collect votes at minute 35 and reveal the answer.\n\f\n`+
      [
        "Curator · You hold key A. You wanted to cancel the sale. Ask who else has a key.",
        "Restorer · You hold key B. You feared the paint would crack on the journey. Ask about the condition of the canvas.",
        "Dealer · You hold key C. A rival outbid you. Find out who witnessed the blackout.",
        "Critic · You have no key. You saw the curator speaking on stage throughout the blackout. Challenge the dealer’s motive.",
        "Porter · You have no key. You locked the empty padded case before dinner. Ask who knows about fragile paint.",
        "Collector · You have no key. You won the auction. Ask each keyholder why they might delay the sale.",
      ].join("\n\n✂ ────────────\n\n")+
      `\n\f\nEnvelope 1 · The painting was found inside the padded case. Its lock records a single opening at 8 pm using A, B or C. Only the culprit opened it.\n\nEnvelope 2 · Each key remained with its owner all evening. The case is backstage, out of reach from the stage.\n\nEnvelope 3 · Key C was sealed in a transparent bag at 7 pm and its seal is still intact.\n\f\nHOST ONLY · The restorer hid “${title}” to protect the canvas. The critic clears A. The intact seal excludes C. Only B could open the case.`,
    (_,c) => c.split("✂").length === 6 && c.includes("HOST ONLY")),

  product("wedding-site", "wedding website theme", "Editable mobile wedding page with itinerary, travel and RSVP instructions. Static HTML only, no hosting or form.",
    "Couple | date | venue | ceremony time | reception time | travel notes | RSVP instructions",
    "Sam & Lee | 6 May | Rose Gardens | 3 pm | 6 pm | Shuttle from station | Reply to your invitation by 1 May",
    "html", ([[names,...fields]]) => {
      const [date,venue,ceremony,reception,travel,rsvp] = fields.map(escapeText);
      return sheet(names,`<p>${date} · ${venue}</p><section><h2>Our day</h2>Ceremony · ${ceremony}<br>Reception · ${reception}</section><section><h2>Getting there</h2>${travel}</section><section><h2>RSVP</h2>${rsvp}</section>`);
    }, ([fields],c) => fields.every(v=>c.includes(escapeText(v)))),
];
