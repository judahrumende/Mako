// Only original, fixed public material. No leads, buyer files or model output.
// Training datasets deliberately use fictional organisations and reserved URLs.
export type ProductEdition = { title: string; input: string; summary: string };
const editions = new Map<string, ProductEdition[]>();
function add(id:string,title:string,summary:string,...rows:string[]) {
  const list = editions.get(id) ?? [];
  list.push({title,summary,input:rows.join("\n")});
  editions.set(id,list);
}
export function editionsFor(serviceId:string):ProductEdition[] {
  return (editions.get(serviceId) ?? []).map(e=>({...e}));
}

add("salon-posts","Curly hair launch","Introduce a curl consultation and fill midweek appointments. Replace fictional salon details before use.","Loop Room|curl consultation|Wednesday at noon|Mon to Fri 9 to 5|the reception desk");
add("salon-posts","Weekend barber","Promote beard shaping with a Saturday vacancy. Adapt the fictional hours and booking route.","Clip Corner|beard shaping|Saturday at 9|Thu to Sun 8 to 4|the shop booking page");
add("salon-posts","Evening appointments","Announce late fringe trims to returning clients. Edit the fictional shop details first.","Night Lily|fringe trim|Thursday at 7 pm|Tue to Sat noon to 8|the link in our profile");
add("pet-portraits","Marmalade","Ginger cat portrait for a pantry label or small gift tag.","Marmalade|cat|#de872a");
add("pet-portraits","Pepper","Slate dog portrait for a kennel nameplate.","Pepper|dog|#535965");
add("pet-portraits","Biscuit","Honey dog portrait for a personalised treat jar.","Biscuit|dog|#d4b184");
add("photo-portal","Product shoot","Editable planning example for a ceramics catalogue.","Kiln Room|2 May|5 May|12 May|silhouette, glaze detail, scale in hand, base stamp, grouped set|One colour correction pass|Private download");
add("photo-portal","Family portraits","Plan a short outdoor session and a selection round.","Dune Studio|1 June|7 June|21 June|group, siblings, generations, walking, candid pairs|Select six frames before retouching|Proof gallery");
add("photo-portal","Concert coverage","Coordinate stage coverage with a rapid press handover.","Amp Room|3 March|10 March|11 March|empty stage, opener, soloist, full band, encore|One press crop per selection|Press folder");
add("party-invites","Garden tea","Editable afternoon tea invitation with a wet weather fallback.","Garden tea|8 May at 3 pm|Rose Pavilion|Reply with dietary needs by 1 May|15 May at 3 pm");
add("party-invites","Star party","Host a stargazing evening with a cloudy night alternative.","Moon watch|3 July at 7 pm|Hill lookout|Reserve a telescope slot by 28 June|10 July at 7 pm");
add("party-invites","Picnic games","Invite teams and collect player counts.","Field games|10 April at 10 am|North oval|Send team size by 5 April|17 April at 10 am");
for (const [n,title] of [[2,"Halves first"],[5,"Beginning with fifths"],[9,"Ninths challenge"]] as const)
  add("maths-packs",title,"Practise fraction sums starting with denominator "+n+" and check simplified answers.",title+"|"+n);
function cards(title:string,...facts:string[]){
  add("study-cards",title,"Study "+title.toLowerCase()+" in both directions. References identify cards within this set.",...facts.map((f,i)=>f+"|"+title+" card "+(i+1)));
}
cards("Map reading","Scale|Ratio of map distance to ground distance","Legend|Key explaining map symbols","Contour|Line of equal elevation","Bearing|Direction measured clockwise from north","Latitude|Angular position north or south of the equator","Longitude|Angular position east or west of the prime meridian");
cards("Music theory","Octave|Interval spanning twelve semitones","Rest|Written indication of silence","Tempo|Speed of the beat","Dynamics|Changes in loudness","Timbre|Tone quality of a sound","Chord|Several notes sounding together");
cards("Plant structure","Root|Organ anchoring a plant and absorbing water","Stem|Support carrying leaves and buds","Stoma|Pore controlling gas exchange","Xylem|Tissue moving water and minerals","Phloem|Tissue transporting sugars","Petal|Flower part often used to attract pollinators");
add("studio-workflows","Magazine desk","Route page proofs between layout and editorial.","Monthly issue|Layout designer|Copy editor|Page proof folder");
add("studio-workflows","Exhibition room","Review wall graphics with a curator before fabrication.","Gallery signage|Exhibit designer|Curator|Print proof archive");
add("studio-workflows","Game audio","Track review of short loop mixes by a game team.","Menu music|Sound designer|Game director|Audio review queue");
function notices(id:string,area:string,region:string,first:string,second:string,third:string){
  add(id,area+" deadlines","Fictional training list. Practise ordering notices and spotting prerequisites. No live opportunities.",
    "2027-08-20|"+region+"|"+first+"|Written proposal required|https://example.org/a",
    "2027-07-11|"+region+"|"+second+"|Attend briefing|https://example.org/b",
    "2027-08-01|"+region+"|"+third+"|Submit itemised budget|https://example.org/c");
}
notices("grant-watch","Music","WA","Choir travel","Youth concert","Rehearsal equipment");
notices("grant-watch","Sport","NSW","Club uniforms","Coach development","Equipment library");
notices("grant-watch","Community arts","VIC","Mural paint","Artist residency","Festival lighting");
notices("tender-watch","Library","SA","Shelving","Reading room fitout","Book transport");
notices("tender-watch","Parks","TAS","Mulching","Footpath renewal","Tree inspection");
notices("tender-watch","Events","QLD","Marquee hire","Stage lighting","Waste collection");
add("trade-cv","Workshop support","Practise matching workshop duties to a role. Fictional experience only.","Workshop assistant|stock counts; tool setup; dispatch|Completed stock counts on Fridays; Prepared tool setup sheets");
add("trade-cv","Print production","Find missing finishing skills in a fictional production CV.","Print operator|preflight; colour matching; binding|Handled preflight on brochures; Logged colour matching results");
add("trade-cv","Retail receiving","Identify inventory gaps in a fictional retail application.","Receiving clerk|barcoding; cycle counts; supplier returns|Processed supplier returns; Maintained barcoding log");
add("po-extract","Packaging audit","Find a transposed amount in a fictional carton order.","BOX-2|SM|50|1.25|62.50","BOX-2|LG|30|2.15|64.05","BOX-2|TAPE|4|4.55|18.20");
add("po-extract","Fabric audit","Check discounted unit costs across two fictional orders.","FAB-7|LINEN|7|14.75|103.25","FAB-8|SILK|3|32|96","FAB-8|HEM|12|0.95|12");
add("po-extract","Office audit","Practise finding cent errors in fictional supply lines.","PEN-1|BLUE|12|0.29|3.49","PEN-1|RED|10|0.29|2.90","PEN-1|PAD|6|3.05|18.29");
function episode(title:string,...topics:string[]){
  add("podcast-pack",title,"Fictional episode plan with chapter timings and promotional copy to adapt.",...topics.map((s,i)=>"0"+i*2+":00|Host|"+s+"|https://example.org/show"));
}
episode("Making a zine","Choose a theme","Fold the paper dummy","Plan a cover","Trade copies");
episode("City birds","Look for movement","Listen for repeating calls","Sketch silhouettes","Keep a seasonal list");
episode("The first gig","Plan a short set","Pack spare leads","Soundcheck the room","Invite feedback");
add("reunion-trivia","Kitchen quiz","Four short rounds on everyday food.","Fruit|Which fruit yields cider traditionally?|Apple","Grains|What grain makes risotto?|Rice","Herbs|Which herb flavours classic Genoese pesto?|Basil","Tools|What drains pasta?|Colander");
add("reunion-trivia","Sky quiz","Four short rounds on the night sky.","Planets|Largest planet in our solar system?|Jupiter","Stars|Nearest star to Earth?|Sun","Moons|Which planet does Titan orbit?|Saturn","Tools|What instrument magnifies distant stars?|Telescope");
add("reunion-trivia","Australian animals","Four short rounds on wildlife.","Mammals|Which animal eats eucalyptus leaves and rests in trees?|Koala","Birds|Which large flightless bird shares the Australian coat of arms?|Emu","Reptiles|Which reptile has a blue tongue and short legs?|Blue tongue skink","Oceans|Largest living fish?|Whale shark");
add("phrase-decks","Café Spanish","Practise ordering and paying in Spanish.","La carta|The menu|La carta, por favor.|cafe","Sin leche|Without milk|Un café sin leche.|cafe","La cuenta|The bill|La cuenta, por favor.|cafe","Para llevar|To take away|Un té para llevar.|cafe");
add("phrase-decks","French directions","Learn four phrases for navigating a town.","À droite|To the right|Tournez à droite.|town","À gauche|To the left|Prenez à gauche.|town","Tout droit|Straight ahead|Continuez tout droit.|town","En face de|Opposite|En face de la gare.|town");
add("phrase-decks","Italian shops","Ask about prices and products in Italian.","Quanto costa?|How much does it cost?|Quanto costa questo libro?|shops","Posso pagare?|Can I pay?|Posso pagare con carta?|shops","Cerco|I am looking for|Cerco una borsa.|shops","Avete|Do you have|Avete questo in rosso?|shops");
add("interview-practice","Resolving delays","Practise describing a fictional supplier delay.","Buyer|communication|A parcel was late|Inform the team|I checked dispatch and updated the work schedule|The team switched tasks");
add("interview-practice","Leading a shift","Practise describing delegation with a fictional rush.","Shift lead|delegation|A queue formed|Reduce the wait|I moved a colleague to checkout|The queue cleared");
add("interview-practice","Finding a defect","Practise describing a fictional quality check.","Print assistant|attention to detail|A proof looked pale|Check the print|I compared it with the signed sample|We corrected the colour before printing");
for(const [venue,title] of [["Seaside Inn","Storm Lantern"],["Glass Pavilion","Orchid Study"],["Station Hotel","Last Train"]])
  add("mystery-night",title,"Set the missing painting game at "+venue+". Same underlying puzzle and solution across settings.",venue+"|"+title);
add("wedding-site","Coastal vows","Editable seaside wedding itinerary with tide path instructions.","Alex and River|8 March|Beach pavilion|4 pm|6 pm|Use the raised boardwalk|Reply with guest numbers by 1 February");
add("wedding-site","City ceremony","Editable wedding page with transport between venues.","Kim and Bo|12 April|Town Hall|2 pm|5 pm|Coach leaves the hall at 4 pm|Request a coach seat by 1 March");
add("wedding-site","Orchard lunch","Editable morning ceremony page with lunch plans.","Ari and Pat|2 May|Pear orchard|10 am|noon|Follow signs to west gate|Send dietary needs by 1 April");
function actions(title:string,a:string,b:string,c:string){
  add("meeting-actions",title,"Practise assigning missing deadlines and owners in a fictional action register.","02:05|Kim|2027-04-09|"+a,"04:15|?|2027-04-04|"+b,"06:30|Alex|?|"+c);
}
actions("Exhibit opening","Approve labels","Book lighting","Print invitations");
actions("Stocktake","Count returns","Assign shelves","Reconcile damaged stock");
actions("Show rehearsal","Test microphones","Print set lists","Mark stage positions");
function catalog(title:string,sku:string,a:string,b:string){
  add("alt-text",title,"Illustrative product gallery with two descriptions and an empty decorative entry.","front.jpg|"+sku+"|"+title+"|"+a,"detail.jpg|"+sku+"|"+title+"|"+b,"border.jpg|"+sku+"|"+title+"|decorative");
}
catalog("Trail pack","PACK","green with a roll top","padded straps and mesh pockets");
catalog("Clay vase","VASE","blue with a narrow neck","white speckles on the glaze");
catalog("Desk lamp","LAMP","brass shade on a black base","round dimmer dial");
add("mini-course","Museum notices","Learn to preserve dates and exceptions in a visitor notice.","Writing assistant|Draft a visitor notice|The gallery closes on Monday. The garden remains open. Entry to the garden is free.");
add("mini-course","Project updates","Separate completed and pending work in a short update.","Chat assistant|Summarise progress|The audio is mixed. The video still needs captions. Screening dates depend on final approval.");
add("mini-course","Product copy","Practise writing descriptions without inventing features.","Copy editor|Draft product copy|The pouch is 20 cm wide. It has a brass zip. Two colours are available. The fabric has not been tested for water resistance.");
add("venue-faq","Library desk","Fictional borrowing policies for desk staff training.","Library desk","How long is a loan?|Three weeks.|Loan guide p. 2","Can I renew?|Renew once before the due date.|Loan guide p. 4");
add("venue-faq","Concert hall","Fictional arrival and seating policy reference.","Front desk","Where is the lift?|Beside the foyer stairs.|Access map","When is seating open?|Thirty minutes before curtain.|Ticket guide");
add("venue-faq","Garden visits","Fictional group visit reference for volunteer training.","Visitor centre","Are dogs allowed?|Assistance dogs only.|Entry rules","Where can we picnic?|Use the east lawn.|Visitor map");
function training(title:string,area:string,role:string,skill:string,stock:string){
  add("deal-directory",title+" discounts","Fictional codes for learning expiry and sponsorship filters. No redeemable offers.","2027-04-05",
    area+"|Mock Shop|SAVE|10% off "+stock+"|2027-04-30|sponsored",area+"|Practice Store|PAIR|Two for one|2027-04-05|organic",area+"|Training Mart|OLD|Half price|2027-03-31|organic");
  add("ai-jobs",title+" opportunities","Fictional job board to practise closing date checks. No active openings.","2027-04-05",
    "AWST|"+skill+"|"+role+"|Practice Lab|2027-04-30|https://example.org/lab|organic",
    "AEST|"+skill+"|Lead "+role+"|Training Team|2027-05-01|https://example.org/team|paid",
    "AWST|"+skill+"|Junior "+role+"|Mock Desk|2027-04-03|https://example.org/desk|organic");
}
training("Audio","Music","Audio annotator","Transcription","headphones");
training("Publishing","Books","Language evaluator","Editing","hardcovers");
training("Photography","Camera","Image reviewer","Colour grading","lenses");
for(const [title,words] of [["Coral reef","CORAL TURTLE RAY REEF LAGOON ANEMONE SHARK SPONGE"],["Night sky","STAR ORBIT PLANET COMET MOON VENUS MARS SATURN"],["Kitchen garden","MINT KALE PEA BASIL CARROT LETTUCE GARLIC ONION"]])
  add("word-search",title,"Eight hidden words for a "+title.toLowerCase()+" vocabulary activity.",...words.split(" "));
add("botanical-art","Winter frost","Cool lilac waxflower for a winter invitation.","#aba8ef|#fdde88|#37474b");
add("botanical-art","Summer flame","Coral petals and olive foliage for a bright label.","#fb5833|#511229|#708c31");
add("botanical-art","Blue ink","Tonal blues for a stationery motif.","#3963a3|#bad5e8|#132b42");
add("hobby-guide","Leaf rubbings","Make a collection of textures on paper.","Leaf prints|fallen leaves, paper, crayon","Place a leaf vein side up under paper|Paper lies flat|Use a thinner leaf","Rub with the side of the crayon|Veins appear|Reduce pressure and hold paper still");
add("hobby-guide","Paper chain","Turn spare paper strips into a garland.","Garland|paper strips, tape","Curl a strip into a ring and tape ends|Ring holds|Overlap the ends more","Pass another strip through and tape into a ring|Rings link freely|Use longer strips");
add("hobby-guide","Colour chart","Compare pencil blends on a swatch card.","Swatch card|card, two coloured pencils","Draw three squares and shade the outer two in different colours|Middle is blank|Leave space between squares","Layer both colours lightly in the middle|A third shade appears|Use lighter strokes");
add("tone-editor","Quote follow-up","Ask a supplier to separate delivery costs.","Supplier team|Purchasing team|Could you send a revised quote showing delivery separately by Thursday?");
add("tone-editor","Proof feedback","Request specific changes before print approval.","Design team|Editor|Please replace the cover date and send a fresh proof for review before printing.");
add("tone-editor","Shift handover","Arrange coverage for a late shift.","Team|Shift lead|Please confirm who can cover the front desk from 4 pm until close on Tuesday.");
add("apparel-mockups","Small chest mark","Check a 20% mark on a dark tee.","#122539|#fafafa|20");
add("apparel-mockups","Bold front print","Check a 75% wide graphic on cream.","#fff3db|#653859|75");
add("apparel-mockups","Team emblem","Check a 40% emblem in team colours.","#19614f|#ffbb35|40");
add("nature-hunt","Rock pool walk","Explore shoreline textures from dry land.","Shore|Summer","Shell|A curved spiral","Seaweed|Loose ribbons","Sand|Parallel ripple marks","Rock|Tiny rounded pits");
add("nature-hunt","Backyard safari","Observe small signs of animal life.","Garden|Spring","Ant|A moving line","Spider web|Fine threads","Bird|A feather","Snail|A silver trail");
add("nature-hunt","Autumn woodland","Look for seasonal shapes and textures.","Woodland|Autumn","Leaf|A golden edge","Bark|Deep grooves","Moss|A green cushion","Twig|A forked tip");
function software(title:string,id:string,a:string,b:string,c:string){
  add("release-notes",title,"Fictional release for practising upgrade warnings and fix summaries.","v3.0",id+"-2|added|"+a,id+"-4|breaking|"+b,id+"-9|fixed|"+c);
}
software("Calendar update","CAL","Weekly view available.","Legacy reminders removed.","Corrected leap day display.");
software("Shop update","CART","Gift notes available.","Old checkout links retired.","Updated tax label spacing.");
software("Reader update","BOOK","Added night mode.","Old bookmarks require migration.","Fixed chapter numbering.");
function equipment(title:string,part:string,other:string,connector:string,alt:string){
  add("manual-search",title+" index","Fictional parts lookup exercise using a short revision-specific index.",title+"|Rev C|"+part,"PN-2|"+part+"|8","PN-6|"+other+"|14");
  add("affiliate-guide",title+" connections","Practise connector checks on fictional models. No purchase links.",connector,title+" Mini|"+alt+"|2026-04-01|https://example.org/mini|direct",title+" Plus|"+connector+"|2026-04-01|https://example.org/plus|affiliate");
  add("price-watch",title+" price check","Fictional AUD prices illustrate shipping and availability traps.",title+" Mini new|120|10|100|25|10|available",title+" Plus new|200|10|150|0|20|unavailable",title+" Pro new|350|15|300|15|40|available");
  add("inventory-app",title+" stockroom","Practise reordering and exporting a fictional parts register.","P-2|"+part+"|Bin A|2|5","P-6|"+other+"|Bin B|14|3","P-9|"+connector+" cable|Bin C|0|1");
}
equipment("Camera","Lens cap","Viewfinder","Micro HDMI","USB-C");
equipment("Keyboard","Keycap","Switch","USB-C","USB-A");
equipment("Display","Stand","Mount","DisplayPort","HDMI");
for(const [id,use] of [["digital-paper","scrapbook tiles"],["wallpapers","phone backgrounds"],["stock-art","icon sheet"],["wall-art","panorama"],["stickers","badge sheet"],["hobby-shirts","chest prints"]]){
  for(const [tone,hue] of [["Amber","36"],["Lagoon","169"],["Violet","270"]])
    add(id,tone+" "+use,"Colourway for "+use+" based on a "+hue+" degree hue. All palettes share the same artwork.",hue);
}
add("recipe-box","Picnic snacks","Prepare two simple no-cook snacks and a combined grocery list.","Apple crackers|Snacks|House recipes|1 apple, 6 crackers, 3 slices cheddar|Slice the apple and layer with cheese on crackers.","Bean salad|Lunch|House recipes|1 tin cooked beans, 1 lemon, 1 cucumber|Drain beans and toss with diced cucumber and lemon juice.");
add("recipe-box","Breakfast bowls","Two fruit and cereal combinations for busy mornings.","Berry oats|Breakfast|House recipes|1 cup rolled oats, 1 cup yoghurt, 1 cup berries|Mix oats with yoghurt and top with berries.","Banana crunch|Breakfast|House recipes|1 banana, 1 cup cereal, 1 cup milk|Slice banana over cereal and add milk.");
add("recipe-box","Garden sides","Two fresh salads with citrus dressings.","Carrot ribbons|Side|House recipes|2 carrots, 1 orange|Peel carrots into ribbons and toss with orange segments.","Tomato salad|Side|House recipes|3 tomatoes, 6 basil leaves, 1 lemon|Chop tomatoes and mix with torn basil and a squeeze of lemon.");
add("ebook-localisation","Gallery copy","Compare Australian spelling changes in a gallery description.","The gray wall at the center of the room makes every color glow. Our favorite detail is the traveling band of light across the floor.");
add("ebook-localisation","Travel journal","Check spelling substitutions in a short diary passage.","My neighbor is traveling west to organize a picnic. We packed our favorite biscuits and a map printed in three colors.");
add("ebook-localisation","Café review","Study spelling changes in a short food review.","The flavor reminded me of my favorite market in the center of town. A gray cat watched our table with surprisingly polite behavior.");
add("soundtracks","Slow practice","Play the melody set at 64 BPM to study note lengths.","64");
add("soundtracks","Walking pace","Use the same melodies at 108 BPM for a steady pulse.","108");
add("soundtracks","Fast rehearsal","Practise articulation with the melody set at 148 BPM.","148");
function series(id:string,base:string,extra:string,...variants:string[]){
  variants.forEach((v,i)=>{
    const [persona,title,task]=v.split("|");
    add(id,title,base+" "+task+(i?" "+extra:""),(i?"edition"+i+"/":"")+persona);
  });
}
series("colouring","Shared wildlife drawings.","Includes page activities.","Wren|Wren’s animals|Colour the original forty scenes freely.","Fern|Field sketches|Draw new details around each animal.","Sky|Colour lab|Experiment with colour restrictions.");
series("bedtime","Same koala artwork.","","Kip|The tapping leaf|Read a moonlit rhyme.","Remy|Rain lullaby|Listen for raindrops in a new rhyme.","Nell|Star blanket|Count falling stars in a new rhyme.");
series("solo-rpg","Shared lighthouse map.","Includes a challenge mode.","Reed|Midnight crossing|Explore the regular routes.","Storm|Fuel shortage|Attempt the crossing with less oil.","Bay|Rope rescue|Try to win without climbing the cliffs.");
series("hotel-english","Core reception dialogues.","Includes an extra role-play exercise.","Casa Verde|Reception basics|Practise routine replies.","Vista|Late checkouts|Negotiate a later departure.","Casa Luz|Luggage storage|Ask about storing bags.");
series("novellas","Shared lighthouse story.","Includes a writing exercise.","Iris|The spare minute|Read the original time slip.","Morgan|The visitor|Explore an alternate point of view.","Ellis|The other minute|Plan an alternate ending.");
series("ai-newsletter","Same four core exercises.","Includes an extra practice task.","Paper Desk|Prompt checks|Practise checking answers.","Shelf Check|Retail prompts|Test an inventory count.","Event Edit|Event prompts|Test schedule extraction.");
series("pet-shorts","Same three mouse animations.","Alternate subtitles.","Fig|Garden surprise|Read the original captions.","Jun|Garden questions|Ask what happens next.","Rue|Garden sounds|Act out the sounds in the captions.");
