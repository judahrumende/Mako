import type { Product } from "./types.js";

function requireInput(valid: boolean): asserts valid {
  if (!valid) throw new Error("Use the requested media input format.");
}

// Only exact catalogue selections can activate a supplement. Arbitrary
// customer names continue through the legacy renderer without modification.
type Adapt = (original:string)=>string;
const editionOptions:Record<string, Map<string,{persona:string;adapt:Adapt}>> = {};
function option(id:string,index:number,persona:string,adapt:Adapt){
  (editionOptions[id]??=new Map()).set("edition"+index+"/"+persona,{persona,adapt});
}
function captions(lines:string[]):Adapt {
  return original=>{
    let i=0;
    const changed=original.replace(/(<text [^>]+>)[^<]*(<\/text>)/g,(_,opening,closing)=>opening+lines[i++]+closing);
    requireInput(i===lines.length);
    return changed;
  };
}
option("bedtime",1,"Remy",captions(["Remy heard the rain begin.","One drop, two drops.","A silver river on the bark.","Three drops, four drops.","The tree drank deep and sighed.","No more drops. Just dreams."]));
option("bedtime",2,"Nell",captions(["Nell caught one falling star.","A night light for the tree.","Two more landed on a branch.","Three small lights to see.","Clouds tucked all the stars away.","A blanket just for me."]));
option("pet-shorts",1,"Jun",captions(["What did Jun find?","What does it need?","What grew?","Can it roll?","Where will it land?","Whose hat?","Where is the sun?","Is it getting dark?","Who is asleep?"]));
option("pet-shorts",2,"Rue",captions(["Rue goes sniff!","Drip, drop.","Whoosh!","Roll, roll.","Boing!","Plop!","Yawn...","Hush...","Zzz..."]));
function activity(tasks:string[]):Adapt {
  return original=>original.replace(/<p>([0-9]+)<\/p>/g,(_,page)=>"<p>"+page+" · "+tasks[(Number(page)-1)%tasks.length]+"</p>");
}
option("colouring",1,"Fern",activity(["Draw a trail of tiny footprints.","Hide a beetle in the picture.","Add a friend in the distance.","Draw a leafy border.","Give the animal a hat.","Sketch a shadow.","Draw a tiny butterfly.","Add a patterned scarf."]));
option("colouring",2,"Sky",activity(["Use only warm colours.","Try three shades of blue.","Colour with tiny dots.","Leave a white highlight.","Use two opposite colours.","Shade with stripes.","Blend yellow into red.","Try one pencil at three pressures."]));
const supplement=(task:string):Adapt=>original=>original+"\n\n"+task;
option("solo-rpg",1,"Storm",supplement("Fuel shortage · Cross out one oil before departure. Your goal is to dock the ferry with exactly one oil left. Try both routes and record which rolls led to success."));
option("solo-rpg",2,"Bay",supplement("Rope rescue · Take the reef route. To win you must bring back rope and dock the ferry. You may spend one oil to reroll the reef result once. Keep the second result."));
option("hotel-english",1,"Vista",supplement("Extra turn · Can I check out at two? / ¿Puedo salir a las dos?\nLet me check availability. / Permítame comprobar la disponibilidad.\nSwitch roles and request one o’clock. Practise checking before agreeing."));
option("hotel-english",2,"Casa Luz",supplement("Extra turn · Can I leave my bags here? / ¿Puedo dejar mis maletas aquí?\nWhen will you collect them? / ¿Cuándo las recogerá?\nSwitch roles and answer tomorrow morning. Say the collection time aloud to confirm it."));
option("novellas",1,"Morgan",supplement("Writing workshop · Tell the visit from Dad’s viewpoint in 120 words. Open with the spanner. Show how the paint smells before the visitor speaks. Compare what the two narrators know about time."));
option("novellas",2,"Ellis",supplement("Writing workshop · What if the keeper spends the minute early? Write three new scenes of forty words each. Keep the handwritten message unchanged. End with a detail that explains how it arrived."));
option("ai-newsletter",1,"Shelf Check",supplement("05  Check stock maths\nPrompt — We started with 12 pots, sold five and returned two to the supplier. How many remain? Explain each subtraction.\nCheck — 12 minus 5 minus 2 leaves 5. Reject answers that add supplier returns."));
option("ai-newsletter",2,"Event Edit",supplement("05  Track a change\nPrompt — The rehearsal moved from 2 pm to 4 pm. The show remains at 7 pm. List only current events with their times.\nCheck — Rehearsal at 4 pm, show at 7 pm. Reject any entry at 2 pm."));

function product(
  id: string, phrase: string, scope: string, inputGuide: string, example: string,
  render: (value: string) => string, extension = "txt",
): Product {
  function build(input: string) {
    requireInput(typeof input === "string" && input.length <= 12000 &&
      !/[\p{Cs}\p{Cf}\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f-\u009f<>]/u.test(input));
    const value = input.replace(/\r\n/g, "\n").trim();
    requireInput(value.length > 0 && !value.includes("\r"));
    const option = editionOptions[id]?.get(value);
    const original = render(option?.persona ?? value);
    const content = (option ? option.adapt(original) : original) + "\n";
    requireInput(Buffer.byteLength(content) <= 256 * 1024);
    return { filename: id + "." + extension, content,
      mime: extension === "svg" ? "image/svg+xml" : extension === "html" ? "text/html" : "text/plain" };
  }
  return {
    id, keywords: [phrase], scope, inputGuide, example, build,
    check(input, content) {
      try { return build(input).content === content; } catch { return false; }
    },
  };
}

function name(value: string) {
  requireInput(/^\p{L}[\p{L} '-]{0,13}$/u.test(value));
  return value;
}
const nameGuide = "One fictional first name, up to 14 letters.";

// All dynamic SVG labels are restricted to names. Palette values are numeric.
const label = (text: string, x: number, y: number, size = 20) =>
  `<text x="${x}" y="${y}" font-size="${size}" text-anchor="middle" font-family="sans-serif">${text}</text>`;
const circle = (x:number, y:number, r:number, colour:string) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${colour}"/>`;
function sheet(w:number,h:number,columns:number,count:number, draw:(i:number)=>string) {
  const width=w*columns, height=h*Math.ceil(count/columns);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">\n` +
    Array.from({length:count},(_,i)=>
      `<g transform="translate(${i%columns*w} ${Math.floor(i/columns)*h})">${draw(i)}</g>`
    ).join("\n") + "\n</svg>";
}
type Palette = (i:number)=>string;
function art(id:string, phrase:string, scope:string, draw:(ink:Palette)=>string) {
  return product(id, phrase, scope+" Delivered as one generated SVG sheet.",
    "Enter a hue from 0 to 359 degrees as a whole number.", "205", value=>{
      requireInput(/^(0|[1-9]\d{0,2})$/.test(value) && Number(value)<360);
      const ink = (i:number)=>`hsl(${(Number(value)+[0,16,45,170,192][i])%360},62%,${[15,32,58,70,94][i]}%)`;
      return draw(ink);
    }, "svg");
}

const koala = (closed:boolean) => `<g fill="white" stroke="#162636" stroke-width="4">
  ${[54,186].map(x=>circle(x,85,42,"white")+circle(x,85,27,"white")).join("")}
  <path d="M47 123C47 21 193 21 193 123C193 219 47 219 47 123Z"/>
  ${[85,155].map(x=>closed?`<path d="M${x-9} 111q9 11 18 0"/>`:circle(x,111,6,"#162636")).join("")}
  <ellipse cx="120" cy="132" rx="14" ry="20"/>
  <path d="M103 159q17 16 34 0"/></g>`;

const icons = [
  "M10 80L38 24L58 58L68 42L90 80Z", // summit
  "M50 90V46M22 73L39 46H30L50 12L70 46H61L78 73Z",
  "M16 81L50 23L84 81ZM37 81L50 53L63 81",
  "M14 62Q50 8 86 62Q50 104 14 62ZM50 42V21M36 26H64",
  "M50 12L62 39L88 50L62 61L50 88L38 61L12 50L38 39Z",
  "M20 75V52H32V75ZM44 75V37H56V75ZM68 75V22H80V75Z",
  "M12 54L36 78L88 22", "M50 85V30M22 52L50 20L78 52",
  "M18 23H82V68H50L32 84V68H18ZM31 39H69M31 52H57",
  "M16 16H84V84H16ZM16 50H84M50 16V84",
];
const icon = (i:number, colour:string) =>
  `<path d="${icons[i]}" stroke="${colour}" stroke-width="5" stroke-linejoin="round" fill="none"/>`;

function rows(value:string, fields:number) {
  const lines=value.split("\n");
  requireInput(lines.length<=40);
  return lines.map(line=>{
    const parts=line.split("|").map(part=>part.trim());
    requireInput(parts.length===fields && parts.every(Boolean));
    return parts;
  });
}

function wildlifeBook(value:string) {
  const animals=[
    ["Koala",koala(false)],
    ["Kangaroo",`<path d="M89 94Q32 65 47 5Q95 15 101 79M151 94Q208 65 193 5Q145 15 139 79"/>
      <path d="M78 113Q120 23 162 113L177 176Q120 224 63 176Z"/>
      <ellipse cx="120" cy="169" rx="41" ry="26"/>${circle(120,155,12,"white")}
      ${circle(97,119,6,"black")}${circle(143,119,6,"black")}`],
    ["Wombat",`${circle(56,73,23,"white")}${circle(184,73,23,"white")}
      <rect x="36" y="59" width="168" height="137" rx="62"/>
      ${circle(73,117,6,"black")}${circle(167,117,6,"black")}
      <path d="M90 136Q120 118 150 136Q120 183 90 136ZM120 159V170Q105 182 95 170M120 170Q135 182 145 170"/>`],
    ["Platypus",`<ellipse cx="120" cy="114" rx="84" ry="68"/>
      ${circle(76,99,6,"black")}${circle(164,99,6,"black")}
      <path d="M62 152Q120 83 178 152C245 230 -5 230 62 152Z"/>
      ${circle(104,146,3,"black")}${circle(136,146,3,"black")}`],
    ["Cockatoo",`<path d="M110 102Q57 5 231 12Q179 23 132 88M123 97Q148 48 222 43Q182 58 155 111"/>
      <path d="M53 190Q12 26 149 80Q213 107 181 194Z"/>
      <path d="M154 134Q219 114 210 192Q190 164 156 173Z"/>
      ${circle(130,113,9,"black")}${circle(87,143,22,"white")}`],
  ];
  const scenes=[
    ["Sunshine","M0 300L220 0H300L0 460ZM480 300L260 0H180L480 460Z"],
    ["Waves","M0 450Q60 350 120 450T240 450T360 450T480 450V600H0ZM0 510Q60 410 120 510T240 510T360 510T480 510"],
    ["Mountains","M0 317L100 80L270 410L386 115L480 386V600H0ZM65 164L100 185L138 154"],
    ["Moonlight","M310 35C246 133 362 150 401 129C330 215 192 79 310 35Z"],
    ["Gum leaves","M0 0Q225 0 235 146Q58 166 0 0ZM0 0L235 146M480 600Q255 600 245 454Q422 434 480 600ZM480 600L245 454"],
    ["Rainbow","M20 280A220 220 0 0 1 460 280H420A180 180 0 0 0 60 280ZM60 280A180 180 0 0 1 420 280H380A140 140 0 0 0 100 280Z"],
    ["Hills","M0 390Q210 145 480 395V600H0ZM0 500Q285 328 480 487V600H0Z"],
    ["Garden","M0 560Q240 494 480 560V600H0ZM68 540V450M412 540V450M68 500Q12 492 15 465Q68 460 68 500ZM412 500Q468 492 465 465Q412 460 412 500Z"],
  ];
  const pages=scenes.flatMap(([title,path],s)=>animals.map(([animal,drawing],i)=>{
    const motif=Array.from({length:8},(_,j)=>{
      const x=j%2?412:68,y=71+129*Math.floor(j/2);
      return `<g transform="translate(${x} ${y}) rotate(${j*31+i*14})">
        ${s%3===0?'<path d="M0 -34L9 -10L35 0L9 10L0 34L-9 10L-35 0L-9 -10Z"/>':
          s%3===1?'<ellipse rx="18" ry="34"/><ellipse rx="34" ry="18"/>':circle(0,0,31,"white")}
        ${circle(0,0,9+i*2,"white")}</g>`;
    }).join("");
    return `<section><h2>${animal} · ${title}</h2><svg viewBox="0 0 480 600" fill="white" stroke="black" stroke-width="3">
      <rect x="2" y="2" width="476" height="596" rx="30"/><path d="${path}"/>${motif}
      <g transform="translate(240 300) rotate(${(s%3-1)*9}) scale(1.22) translate(-120 -110)">${drawing}</g>
      </svg><p>${s*5+i+1}</p></section>`;
  }));
  return `<!doctype html><html lang="en"><meta charset="utf-8"><title>Australian wildlife</title>
    <style>@page{size:A4;margin:15mm}body{margin:auto;text-align:center;font:14pt Georgia}
    section{max-width:175mm;margin:auto;break-after:page;display:flow-root}
    section:last-child{break-after:auto}svg{width:95%}h1{margin-top:45mm}h2,p{margin:3mm}</style>
    <section><h1>Australian wildlife</h1><svg viewBox="0 0 240 220">${koala(false)}</svg><p>A colouring book for ${name(value)}</p></section>
    <section><h1>${value}’s wild colours</h1><p>Five animal portraits in eight settings</p>
    <p>Try a different palette each time you meet a familiar face.</p><p>Generated line art · A4</p></section>
    ${pages.join("\n")}</html>`;
}

export const media: Product[] = [
  product("colouring","australian wildlife colouring book","A printable A4 book with 40 colouring pages featuring five generated animal portraits in eight scenes, plus a cover and title page.",nameGuide,"Mila",wildlifeBook,"html"),
  product("bedtime","koala bedtime story","Illustrated read-aloud story in three panels with generated koala art.",
    nameGuide,"Pip",value=>sheet(500,284,1,3,i=>`<g transform="translate(130 0)">${koala(i===2)}</g>`+
      circle(56,48,20,"#ffc454")+label([
        name(value)+" heard a tap in the gum tree.",
        "Just one leaf, knocking on the moon.",
        "The wind held still. The leaf slept too.",
      ][i],250,230,18)+label(["Tap, tap. Who is up?","Hush, hush. Let me in.","Good night, little leaf."][i],250,260,18)),"svg"),
  art("digital-paper","seamless paper tiles","Eight seamless 240 px squares. Crop on the grid and repeat each tile at its full width and height.",
    c=>sheet(240,240,4,8,i=>`<rect width="240" height="240" fill="${c(i%2?0:4)}"/>`+
      Array.from({length:16},(_,j)=>`<g transform="translate(${30+j%4*60} ${30+Math.floor(j/4)*60}) rotate(${(j+Math.floor(j/4))*45*i})">
      <ellipse rx="${8+i*2}" ry="22" fill="${c(1+(j+i)%3)}"/>${circle(0,0,5,c(i%2?4:0))}</g>`).join(""))),
  art("wallpapers","phone wallpaper pair","Dusk lock and home screens. Split vertically at 1080 px for two 1080 × 2340 backgrounds.",
    c=>sheet(1080,2340,2,2,i=>`<rect width="1080" height="2340" fill="${c(0)}"/>
      ${circle(540,1440,350,c(i?1:3))}
      <path d="M0 1410Q500 1980 1080 1380V2340H0Z" fill="${c(i?0:2)}"/>
      <path d="M0 1660Q750 2030 1080 1560V2340H0Z" fill="${c(1)}"/>`)),
  art("stock-art","concept icon sheet","Ten named vector icons on a transparent 100 px grid.",
    c=>sheet(100,100,5,10,i=>`<title>${["Peak","Tree","Camp","Eye","Spark","Growth","Done","Up","Talk","Grid"][i]}</title>`+icon(i,c(0)))),
  art("wall-art","landscape triptych","Stylised mountain panorama. Split into three equal 2 by 3 panels and print with zero spacing.",
    c=>sheet(1200,600,1,1,()=>`<rect width="1200" height="600" fill="${c(4)}"/>${circle(610,230,118,c(3))}
      <path d="M0 220L160 133L565 407L980 145L1200 310V600H0Z" fill="${c(2)}"/>
      <path d="M0 270L580 465L890 265L1200 436V600H0Z" fill="${c(1)}"/>
      <path d="M0 445Q730 622 1200 380V600H0Z" fill="${c(0)}"/>`)),
  product("recipe-box","family recipe organiser","Tagged recipe book and alphabetised shopping list with quantities kept in supplied units.",
    "One recipe per line. Separate title | tag | source | comma-separated ingredients with quantities | method.",
    "Garden toast | Lunch | Ana | 2 tomatoes, 2 slices bread | Toast the bread and top with sliced tomatoes.",value=>{
      const shopping:string[]=[];
      const recipes=rows(value,5).map(([title,tag,source,ingredients,method])=>{
        const items=ingredients.split(",").map(i=>i.trim());
        requireInput(items.every(Boolean));
        shopping.push(...items.map(i=>i+" ("+title+")"));
        return `[${tag}] ${title}\nFrom ${source}\n• ${items.join("\n• ")}\n\n${method}`;
      });
      return recipes.sort().join("\n\n——\n\n")+"\n\nSHOPPING LIST\n[ ] "+shopping.sort().join("\n[ ] ");
    }),
  art("stickers","outdoor sticker sheet","Five transparent outdoor badges with circular cut guides at a 140 px pitch.",
    c=>sheet(140,140,5,5,i=>circle(70,70,59,c(4))+`<circle cx="70" cy="70" r="64" stroke="${c(0)}" fill="none"/>
      <g transform="translate(20 20)">${icon(i,c(0))}</g>`)),
  product("solo-rpg","solo lighthouse adventure","A branching one-die solo adventure with a character sheet, map and three endings.",
    nameGuide,"Coral",value=>`THE LAST WICK
Keeper ${name(value)}   Oil [x][x]   Lens [ ]   Rope [ ]
Use one six-sided die. Erase one mark per oil spent.
Harbour → Reef or Cliffs → Tower → Beacon

1  Harbour
A storm has knocked the lamp out. The ferry is due at midnight.
Row to the reef for a replacement lens (2) or climb for rope (3).

2  Reef
Roll once. 1–2 A wave takes one oil. 3–4 The sea is still.
5–6 A sailor throws you rope. Mark it. Retrieve and mark the lens. Go to 4.

3  Cliffs
Mark the rope. Roll once. 1–3 A detour costs one oil.
4–6 Find a spare lens in the signal box and mark it. Go to 4.

4  Tower
The staircase has fallen. Use rope for a safe ascent or roll.
On 1–3 spend one oil lighting the broken steps. Go to 5.

5  Beacon
If you have oil and a lens, the lamp burns bright. The ferry docks.
With oil alone, fire a flare. The captain turns back for shelter.
With no oil, ring the fog bell. The crew spend a long night at anchor.
Try the other passage to bring them home.`),
  product("hotel-english","hotel english practice","Five Spanish and English reception dialogues with coaching notes.",
    "Fictional hotel name, up to 14 letters.","Mar Azul",value=>`Welcome to ${name(value)} · Bienvenido a ${value}
Cover the reply and answer aloud. Score one point each for matching the meaning and using a polite tone. Total out of ten.

1  I have a reservation. / Tengo una reserva.
May I have your name, please? / ¿Me dice su nombre, por favor?
Ask for the guest’s name before discussing details.

2  Is breakfast included? / ¿Está incluido el desayuno?
Let me check your rate. / Permítame comprobar su tarifa.
Use “let me” to offer a check before making a promise.

3  My room is noisy. / Hay mucho ruido en mi habitación.
I’m sorry. Would you like me to look for another room? / Lo siento. ¿Quiere que busque otra habitación?
Acknowledge the problem before offering a choice.

4  Can I leave my bags here? / ¿Puedo dejar aquí mis maletas?
How many bags do you have? / ¿Cuántas maletas tiene?
Use “how many” with countable items.

5  This charge looks wrong. / Este cargo parece incorrecto.
Shall I call the manager? / ¿Quiere que llame al gerente?
Ask permission before escalating.`),
  art("hobby-shirts","hiking shirt graphics","Three transparent vector chest prints. Separate at 300 px intervals for light garments.",
    c=>sheet(300,300,3,3,i=>`<g transform="translate(50 20) scale(2)">${icon(i,c(0))}</g>
      ${label(["RIDGE WALKER","PINE TIME","CAMP AT DUSK"][i],150,257,28)}`)),
  product("novellas","lighthouse flash fiction","Personalised three-part flash fiction with a complete ending and continuity notes.",
    nameGuide,"Sol",value=>`THE SPARE MINUTE

I · Thursday
At eleven fifty-nine every Thursday the lighthouse clock grew a thirteenth mark. ${name(value)} had a minute to spend in any year at all.

The first week, the keeper chose the summer of the regatta. Dad was up to his elbows in the outboard. There was just time to pass him the spanner, still warm from the sun.

II · Friday
A wet spanner lay on the kitchen table. A note, in Dad’s tiny print, was wound round the handle.

“Leave the next one free.”

All week the keeper resisted the urge to wind the clock ahead.

III · Thursday
At the extra mark the door swung open. An old man with oil on his cuffs stood there taking in the freshly painted walls.

“So this is where you ended up,” he said.

They spent fifty seconds looking out over the harbour and ten holding hands. When the minute ran out, the clock had twelve marks again. ${value} set the kettle on and finally took the boat out alone.

Continuity
The keeper lends a tool on the first visit. It returns on Friday with a request. Dad uses the final minute exactly one week after the first visit.`),
  product("affiliate-guide","model compatibility guide","Compare an exact connector requirement against supplied listings and group matching models first.",
    "First line required connector. Then one line per model with model | connector | source date | HTTPS link | affiliate or direct.",
    "USB-C\nOrbit | USB-C | 2026-01-12 | https://example.com/orbit | direct",value=>{
      const [target,...list]=value.split("\n");
      requireInput(!!target.trim());
      const cards=rows(list.join("\n"),5).map(([model,connector,date,link,kind])=>{
        requireInput(/^\d{4}-\d\d-\d\d$/.test(date) && Number.isFinite(Date.parse(date)) &&
          new Date(date).toISOString().startsWith(date) && /^https:\/\/[^\s]+$/.test(link) &&
          ["affiliate","direct"].includes(kind));
        const url=new URL(link);
        requireInput(!url.username && !url.password);
        return `${connector.toLowerCase()===target.trim().toLowerCase()?"1 MATCH":"2 DIFFERENT"} | ${model} | ${connector} | ${date}\n${kind} · ${url.href}`;
      });
      return `Connector needed — ${target}
Affiliate links may earn the publisher a commission.
Based on supplied specifications only. No hands-on testing.
Check power, data protocol and device generation before purchase.

${cards.sort().join("\n\n")}`;
    }),
  product("ai-newsletter","ai newsletter issue","A branded newsletter with four practice prompts, invented data and answer checks.",
    "Publication name up to 14 letters.","Studio Notes",value=>`${name(value)} | Four tiny trials for your AI assistant

Try these with fictional data before trusting the output. Each check gives the expected result. Actual tool performance is unverified.

01  Find missing stock
Prompt — Compare requested items (fern, pot, soil) with packed items (soil, fern). Return only missing items.
Check — pot

02  Keep a promise precise
Prompt — Rewrite “order ready Friday, pickup only” as a friendly sentence. Preserve both conditions.
Check — Your order will be ready for pickup only on Friday.

03  Group comments
Prompt — Label each comment as speed or price and tally each category. “Too slow”, “Costly”, “Arrived early”.
Check — speed 2, price 1. Positive and negative comments can share a topic.

04  Catch invented details
Prompt — From “We open at noon”, extract opening and closing times. Write unknown for missing values.
Check — noon and unknown.

Keep a note of the tool, version and date when you repeat the trials.
Independent practice issue · No sponsor placement included.`),
  product("ebook-localisation","australian spelling edition","Apply a fixed US to Australian spelling glossary to English prose. Include a change count by term.",
    "Use authorised English prose containing color, colors, favorite, gray, center, neighbor, organize, traveling, behavior or flavor. Check names manually.","My favorite color is gray.",value=>{
      const glossary:Record<string,string>={color:"colour",colors:"colours",favorite:"favourite",gray:"grey",center:"centre",neighbor:"neighbour",organize:"organise",traveling:"travelling",behavior:"behaviour",flavor:"flavour"};
      const counts=new Map<string,number>();
      const result=value.replace(/[\p{L}\p{M}\p{N}_]+/gu,word=>{
        const key=word.toLowerCase();
        if(!Object.hasOwn(glossary,key)||!/^([A-Z]+|[A-Z]?[a-z]+)$/.test(word))return word;
        counts.set(key,(counts.get(key)??0)+1);
        const replacement=glossary[key];
        return word===word.toUpperCase()?replacement.toUpperCase():word===key?replacement:replacement[0].toUpperCase()+replacement.slice(1);
      });
      requireInput(counts.size>0);
      return result+"\n\nEDITOR’S SPELLING LOG\n"+Array.from(counts,([term,n])=>term+" → "+glossary[term]+" × "+n).join("\n");
    }),
  product("soundtracks","loopable music cues","Three original four-bar melodies in ABC notation for playback in an ABC player. Composition only.",
    "Whole number tempo from 60 to 160 BPM.","96",value=>{
      requireInput(/^\d{2,3}$/.test(value)&&Number(value)>=60&&Number(value)<=160);
      return [
        "C2 E2 G2 c2 | B2 A2 G4 | F2 A2 G2 E2 | D4 G4",
        "A,CEG A2 E2 | F2 EF D4 | G,BDF G2 D2 | E2 DE C4",
        "c3 G E2 G2 | d3 A F2 A2 | e2 dc B2 A2 | G3 F E2 D2",
      ].map((bars,i)=>`X:${i+1}\nT:${["Daybreak","Tidal pool","Kites"][i]}\nM:4/4\nL:1/8\nQ:1/4=${value}\nK:C\n|: ${bars} :|`).join("\n\n");
    },"abc"),
  product("pet-shorts","animated pet shorts","Three looping captioned mouse cartoons in one silent animated SVG. Reduced motion displays each ending.",
    nameGuide,"Bean",value=>sheet(300,300,3,3,story=>{
      const captions=[
        [name(value)+" spots a seed.","A little water…","A giant flower!"],
        ["One blue ball.","Up it goes!","A new hat."],
        ["The sun is low.","Going…","Time for sleep."],
      ][story];
      const prop=[
        `${circle(237,211,7,"brown")}<g class="drop">${circle(237,152,6,"skyblue")}</g>
        <g class="sprout"><path d="M237 216V95" stroke="green" stroke-width="6"/>${circle(237,95,38,"#e96343")}${circle(237,95,17,"gold")}</g>`,
        `<g class="ball">${circle(110,79,25,"#3484dd")}${circle(100,69,5,"white")}</g>`,
        `<g class="sun">${circle(238,213,22,"gold")}</g><path d="M0 224Q144 156 300 212V300H0Z" fill="#bed8bb"/>`,
      ][story];
      return `${story===0?`<style>
        .frame0,.frame1,.drop{opacity:0}
        @media(prefers-reduced-motion:no-preference){
          .frame0,.frame1,.frame2,.drop,.sprout,.ball,.sun,.sky,.eye{
            animation-duration:6s;animation-iteration-count:infinite;animation-timing-function:linear}
          .frame0{animation-name:first}.frame1{animation-name:middle}.frame2{animation-name:last}
          .drop{animation-name:rain}.sprout{transform-origin:237px 216px;animation-name:grow}
          .ball{animation-name:throwBall}.sun{animation-name:setSun}.sky{animation-name:dusk}.eye{animation-name:closeEye}
        }
        @keyframes first{0%,32%{opacity:1}33%,100%{opacity:0}}
        @keyframes middle{0%,32%,66%,100%{opacity:0}33%,65%{opacity:1}}
        @keyframes last{0%,65%{opacity:0}66%,100%{opacity:1}}
        @keyframes rain{0%,30%{opacity:0;transform:translateY(-90px)}33%{opacity:1}48%{opacity:1;transform:translateY(52px)}49%,100%{opacity:0}}
        @keyframes grow{0%,48%{transform:scale(0)}68%{transform:scale(1.09)}74%,100%{transform:scale(1)}}
        @keyframes throwBall{0%,28%{transform:translate(124px,112px);animation-timing-function:ease-out}49%{transform:translate(59px,-46px);animation-timing-function:ease-in}66%{transform:translateY(0)}69%{transform:translateY(-8px)}73%,100%{transform:translateY(0)}}
        @keyframes setSun{0%,18%{transform:translateY(-168px)}70%,100%{transform:translateY(0)}}
        @keyframes dusk{0%,18%{fill:#f8d89e}43%{fill:#e99868}70%,100%{fill:#858bb7}}
        @keyframes closeEye{0%,65%{opacity:1}66%,100%{opacity:0}}
      </style>`:""}
        <rect width="300" height="300" ${story===2?'class="sky" fill="#858bb7"':'fill="#fff4e2"'}/>
        ${prop}${circle(62,128,34,"#bc8076")}${circle(62,128,20,"#ffd8bd")}${circle(110,166,63,"#d79887")}
        ${story===2?'<path d="M124 150q8 11 16 0" fill="none" stroke="black" stroke-width="4"/><g class="eye" opacity="0"><circle cx="132" cy="150" r="7"/></g>':circle(132,150,6,"black")}
        ${circle(172,173,10,"#512438")}${captions.map((caption,i)=>`<g class="frame${i}">${label(caption,150,267,16)}</g>`).join("")}`;
    }),"svg"),
];

