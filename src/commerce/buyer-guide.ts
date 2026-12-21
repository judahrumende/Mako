import {allServices} from "./service-catalog.js";
import {localPath,translated,type Language} from "./offer-translations.js";

// Each comparison points to a real catalogue scope. Only currently published
// offers appear, so a withdrawn offer disappears with its guide entry.
const groups=[
  {id:"operations",offers:["csv-cleanup","po-extract","inventory-app"],
    en:["Operations and stock","Choose CSV cleanup for exact duplicate rows and spacing. Choose order checks for recalculating supplied purchase-order lines. An inventory app is for maintaining a local stock register."],
    es:["Operaciones e inventario","Elige limpieza de CSV para filas duplicadas y espacios. La revisión de pedidos recalcula líneas de compra. La aplicación de inventario sirve para mantener un registro local de existencias."],
    fr:["Opérations et stocks","Choisissez le nettoyage CSV pour les doublons exacts et les espaces. Le contrôle des commandes recalcule les lignes fournies. L’application de stock sert à tenir un registre local."],
    pt:["Operações e estoque","Escolha limpeza de CSV para linhas duplicadas e espaços. A revisão de pedidos recalcula linhas de compra. O aplicativo de inventário mantém um registro local de estoque."]},
  {id:"retail",offers:["alt-text","price-watch","apparel-mockups"],
    en:["Retail and ecommerce","Use product alt text to link image descriptions to SKUs. Compare delivered prices with price watch. A clothing mockup provides an editable design file for printing."],
    es:["Comercio y tiendas online","El texto alternativo vincula descripciones de imágenes a SKU. Compara precios con envío con la herramienta de precios. La maqueta de ropa ofrece un archivo editable para impresión."],
    fr:["Commerce et vente en ligne","Le texte alternatif relie les descriptions d’images aux références. Comparez les prix livrés avec l’outil de prix. Une maquette de vêtement fournit un fichier modifiable pour l’impression."],
    pt:["Varejo e comércio online","O texto alternativo liga descrições de imagens aos SKUs. Compare preços com frete na ferramenta de preços. O mockup de roupa fornece um arquivo editável para impressão."]},
  {id:"services",offers:["feedback-analysis","venue-faq","salon-posts"],
    en:["Customer-facing services","Analyse existing survey ratings and comments with feedback analysis. A venue FAQ answers practical questions from supplied information. Salon posts provide editable promotional text."],
    es:["Servicios al cliente","Analiza valoraciones y comentarios existentes con el análisis de encuestas. Las preguntas frecuentes usan información del local. Las publicaciones para salones ofrecen textos promocionales editables."],
    fr:["Services à la clientèle","Analysez les notes et commentaires existants avec l’analyse des avis. Une FAQ répond aux questions pratiques à partir des informations fournies. Les publications pour salons proposent des textes modifiables."],
    pt:["Serviços ao cliente","Analise notas e comentários existentes com a análise de pesquisas. A FAQ responde a perguntas práticas com informações fornecidas. As publicações para salões oferecem textos editáveis."]},
  {id:"publishing",offers:["webvtt","sitemap","markdown-outline"],
    en:["Publishing and websites","Convert timed SRT captions to WebVTT for video. Build an XML sitemap from a supplied URL list. A Markdown outline extracts headings and line numbers from text."],
    es:["Publicación y sitios web","Convierte subtítulos SRT a WebVTT para vídeo. Crea un mapa XML con una lista de URL. El índice Markdown extrae títulos y números de línea del texto."],
    fr:["Publication et sites web","Convertissez les sous-titres SRT en WebVTT pour la vidéo. Créez un plan XML à partir d’une liste d’URL. Le plan Markdown extrait les titres et leurs numéros de ligne."],
    pt:["Publicação e sites","Converta legendas SRT para WebVTT em vídeos. Crie um mapa XML a partir de uma lista de URLs. O índice Markdown extrai títulos e números de linha do texto."]},
  {id:"planning",offers:["calendar","meeting-actions","studio-workflows"],
    en:["Teams and planning","Convert event details into a calendar file. Sort meeting commitments and flag missing owners or dates. Studio workflows describe manual handovers in JSON."],
    es:["Equipos y planificación","Convierte detalles de eventos en un archivo de calendario. Ordena compromisos y señala responsables o fechas ausentes. Los flujos de estudio describen entregas manuales en JSON."],
    fr:["Équipes et planification","Convertissez les détails d’événements en fichier calendrier. Classez les engagements et repérez les responsables ou dates manquants. Les procédures décrivent les passations manuelles en JSON."],
    pt:["Equipes e planejamento","Converta detalhes de eventos em arquivo de calendário. Ordene compromissos e identifique responsáveis ou datas ausentes. Os fluxos descrevem entregas manuais em JSON."]}
 ,
  {"id": "education", "offers": ["maths-packs", "study-cards", "phrase-decks", "mini-course", "word-search"], "en": ["Education and tutoring", "Compare the available offers and their inputs and outputs."], "es": ["Educación y tutoría", "Compara las ofertas disponibles y sus datos de entrada y resultados."], "fr": ["Éducation et soutien scolaire", "Comparez les offres disponibles, leurs données et leurs résultats."], "pt": ["Educação e tutoria", "Compare as ofertas disponíveis e seus dados de entrada e resultados."]},
  {"id": "hospitality", "offers": ["hotel-english", "recipe-box", "wedding-site", "party-invites"], "en": ["Hospitality and events", "Compare the available offers and their inputs and outputs."], "es": ["Hostelería y eventos", "Compara las ofertas disponibles y sus datos de entrada y resultados."], "fr": ["Hôtellerie et événements", "Comparez les offres disponibles, leurs données et leurs résultats."], "pt": ["Hospitalidade e eventos", "Compare as ofertas disponíveis e seus dados de entrada e resultados."]},
  {"id": "media", "offers": ["podcast-pack", "release-notes", "soundtracks", "pet-shorts", "ai-newsletter", "ebook-localisation", "novellas", "bedtime"], "en": ["Media and publishing studios", "Compare the available offers and their inputs and outputs."], "es": ["Estudios de medios y publicación", "Compara las ofertas disponibles y sus datos de entrada y resultados."], "fr": ["Studios de médias et édition", "Comparez les offres disponibles, leurs données et leurs résultats."], "pt": ["Estúdios de mídia e publicação", "Compare as ofertas disponíveis e seus dados de entrada e resultados."]},
  {"id": "design", "offers": ["pet-portraits", "photo-portal", "botanical-art", "digital-paper", "wallpapers", "stock-art", "wall-art", "stickers", "hobby-shirts", "colouring"], "en": ["Design and illustration", "Compare the available offers and their inputs and outputs."], "es": ["Diseño e ilustración", "Compara las ofertas disponibles y sus datos de entrada y resultados."], "fr": ["Design et illustration", "Comparez les offres disponibles, leurs données et leurs résultats."], "pt": ["Design e ilustração", "Compare as ofertas disponíveis e seus dados de entrada e resultados."]},
  {"id": "career", "offers": ["trade-cv", "interview-practice", "ai-jobs", "grant-watch", "tender-watch", "deal-directory"], "en": ["Recruitment and business research", "Compare the available offers and their inputs and outputs."], "es": ["Selección e investigación empresarial", "Compara las ofertas disponibles y sus datos de entrada y resultados."], "fr": ["Recrutement et recherche commerciale", "Comparez les offres disponibles, leurs données et leurs résultats."], "pt": ["Recrutamento e pesquisa empresarial", "Compare as ofertas disponíveis e seus dados de entrada e resultados."]},
  {"id": "recreation", "offers": ["hobby-guide", "nature-hunt", "solo-rpg", "mystery-night", "reunion-trivia", "affiliate-guide", "tone-editor", "manual-search"], "en": ["Learning and entertainment content", "Compare the available offers and their inputs and outputs."], "es": ["Contenido educativo y de entretenimiento", "Compara las ofertas disponibles y sus datos de entrada y resultados."], "fr": ["Contenu éducatif et divertissement", "Comparez les offres disponibles, leurs données et leurs résultats."], "pt": ["Conteúdo educativo e de entretenimento", "Compare as ofertas disponíveis e seus dados de entrada e resultados."]}
] as const;
const labels={
  en:["Find an offer by task","Browse the buyer guide","Compare the inputs and outputs before requesting a quote. Each link opens the approved scope and price."],
  es:["Encuentra una oferta por tarea","Ver la guía","Compara los datos y resultados antes de pedir presupuesto. Cada enlace muestra el alcance y precio aprobados."],
  fr:["Trouver une offre par tâche","Voir le guide","Comparez les données et les résultats avant de demander un devis. Chaque lien présente le périmètre et le prix approuvés."],
  pt:["Encontre uma oferta por tarefa","Ver o guia","Compare dados e resultados antes de pedir orçamento. Cada link mostra o escopo e o preço aprovados."]
} as const;
const esc=(s:string)=>s.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");

// Pages are generated only for groups containing currently approved offers.
// Partial groups use the individual scopes rather than describing withdrawn offers.
export function industryPages(lang:Language,approved:readonly string[]){
  const allowed=new Set(approved);
  return groups.map(group=>{
    const offers=group.offers.filter(id=>allowed.has(id));
    return {id:group.id,title:group[lang][0],description:offers.length===group.offers.length?group[lang][1]:labels[lang][2],offers};
  }).filter(group=>group.offers.length);
}

export function industryLinks(lang:Language,approved:readonly string[],offer?:string){
  const pages=industryPages(lang,approved).filter(g=>!offer||g.offers.some(id=>id===offer));
  return pages.length?`<nav aria-label="${labels[lang][0]}"><ul>${pages.map(g=>
    `<li><a href="${localPath(lang,"/industries/"+g.id)}">${esc(g.title)}</a></li>`).join("")}</ul></nav>`:"";
}

export function industryContent(lang:Language,page:ReturnType<typeof industryPages>[number]){
  return `<h1>${esc(page.title)}</h1><p>${esc(page.description)}</p><ul>${page.offers.map(id=>{
    const service=translated(allServices.find(s=>s.id===id)!,lang);
    return `<li><h2><a href="${localPath(lang,"/services/"+id)}">${esc(service.name)}</a></h2><p>${esc(service.scope)}</p></li>`;
  }).join("")}</ul>`;
}

export function buyerGuide(lang:Language,approved:readonly string[]){
  const allowed=new Set(approved);
  const visible=groups.map(group=>({group,offers:group.offers.filter(id=>allowed.has(id))})).filter(g=>g.offers.length);
  if(!visible.length)return "";
  const [title,link,intro]=labels[lang];
  return `<p><a href="#buyer-guide">${link}</a></p>
    <section id="buyer-guide"><h2>${title}</h2><p>${intro}</p>
    <ul>${visible.map(({group})=>`<li><a href="#guide-${group.id}">${esc(group[lang][0])}</a> · <a href="${localPath(lang,"/industries/"+group.id)}">${link}</a></li>`).join("")}</ul>
    ${visible.map(({group,offers})=>`<section id="guide-${group.id}"><h3>${esc(group[lang][0])}</h3>
      ${offers.length===group.offers.length?`<p>${esc(group[lang][1])}</p>`:""}<ul>${offers.map(id=>{
        const service=allServices.find(s=>s.id===id)!;
        const local=translated(service,lang);
        return `<li><a href="${localPath(lang,"/services/"+id)}">${esc(local.name)}</a> · ${esc(local.scope)}</li>`;
      }).join("")}</ul></section>`).join("")}</section>`;
}
