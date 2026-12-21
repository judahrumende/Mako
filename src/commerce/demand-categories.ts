// These are hypotheses for research. A matching title does not establish
// eligibility, capacity, a price, or permission to bid or contact a buyer.
export type DemandCategory = {id:string;name:string;deliverable:string;remote?:boolean};

const categories:readonly (DemandCategory & {terms:RegExp})[]=[
  {
    id:"web-design",name:"Website design and delivery",remote:true,
    deliverable:"Design a site and validate accessibility, hosting, implementation and support requirements before estimating work.",
    terms:/\b(?:world wide web www site design services|website design services|conception de sites? (?:internet|web)|diseno de sitios web|projektowanie stron internetowych)\b/u
  },
  {
    id:"graphic-design",name:"Graphic design",remote:true,
    deliverable:"Prepare a scoped design package with rights clearance and review any physical print requirements separately.",
    terms:/\b(?:graphic design services|services de conception graphique|prestations de creation graphique|servicios de diseno grafico|uslugi projektowania graficznego)\b/u
  },
  {
    id:"custom-software",name:"Custom software development",remote:true,
    deliverable:"Scope one software project against the published requirements and verify engineering, support and acceptance capacity.",
    terms:/\b(?:custom software development services|developpement de logiciels sur mesure|desarrollo de software a medida|desenvolvimento de software sob medida)\b/u
  },
  {
    id:"document-translation",remote:true,
    name:"Document translation",
    deliverable:"Translate a defined set of non-regulated documents into the requested languages and review the finished text.",
    terms:/\b(?:translation services|document translation|translation of documents|services de traduction|traduction de documents|servicios de traduccion|traduccion de documentos|servicos de traducao|traducao de documentos|uslugi tlumaczeniowe|tlumaczenie dokumentow|переклад документів|послуги перекладу|послуги перекладання)\b/u
  },
  {
    id:"print-production",
    name:"Print production",
    deliverable:"Produce an agreed quantity of printed materials from approved artwork, with proofing and delivery.",
    terms:/\b(?:printing services|printing of brochures|printing of documents|brochure printing|services d impression|prestation d impression|impression de brochures|servicios de impresion|impresion de folletos|servicos de impressao|impressao de materiais|uslugi drukarskie|друкарські послуги)\b/u
  },
  {
    id:"office-cleaning",
    name:"Office and building cleaning",
    deliverable:"Provide scheduled cleaning of specified premises with an agreed checklist, staffing and inspection plan.",
    terms:/\b(?:building cleaning services|office cleaning services|cleaning of offices|nettoyage des bureaux|nettoyage de locaux|limpieza de oficinas|limpieza de edificios|limpeza predial|limpeza de escritorios|sprzatanie biur|прибирання офісів|прибирання будівель)\b/u
  },
  {
    id:"grounds-maintenance",
    name:"Grounds maintenance",
    deliverable:"Maintain specified green spaces on a schedule with agreed mowing, planting and inspection requirements.",
    terms:/\b(?:planting and maintenance services of green areas|maintenance of green areas|entretien des espaces verts|mantenimiento de zonas verdes|manutencao de areas verdes|manutencao de jardins|utrzymanie terenow zielonych|утримання зелених зон)\b/u
  }
];

// Normalisation preserves Cyrillic distinctions and folds Latin accents.
function normal(s:string){
  return s.normalize("NFKC").toLowerCase()
    .replace(/\p{Script=Latin}+/gu,p=>p.normalize("NFD").replace(/\p{M}/gu,""))
    .replace(/ł/g,"l").replace(/[^\p{L}\p{M}\p{N}]+/gu," ").trim();
}
const excluded=/\b(?:medical|medicinal|clinical|hospital|patient|pharmaceutical|legal|court|certified|sworn|nuclear|hazardous|asbestos|biomedical|military|weapons|confidential|diagnostic|juridique|medicale|medica|hospitalaria|juridica|juramentada|juramentado|oficial juramentada|medizinisch|medizinische|gericht|medyczne|przysiegle|медичні|присяжний|військовий)\b/u;
const ambiguous=/\b(?:warehousing|inventory management|distribution services|managed printing|outsourcing de impressao|interpretation services|interpreting services|interpreter|book translation|ebook|e book|not required|not seeking|no longer|cancelled|canceled|awarded|award notice|annulation|anulado|revoked|wycofane|скасовано)\b/u;

// JavaScript's word boundary is ASCII-only. Match Unicode word edges for
// Ukrainian terms as well as the Latin-language expressions above.
const patterns=new Map<RegExp,RegExp>();
function unicodeMatch(re:RegExp,value:string){
  const previous=patterns.get(re);
  if(previous)return previous.test(value);
  const source=re.source.replace(/\\b/g,"");
  const compiled=new RegExp("(?<![\\p{L}\\p{M}\\p{N}])(?:"+source+")(?![\\p{L}\\p{M}\\p{N}])","u");
  patterns.set(re,compiled);
  return compiled.test(value);
}

export function demandCategory(title:string):DemandCategory|undefined{
  if(typeof title!=="string"||!title.trim()||title.length>2000)return;
  const value=normal(title);
  if(unicodeMatch(excluded,value)||unicodeMatch(ambiguous,value))return;
  const matches=categories.filter(c=>unicodeMatch(c.terms,value));
  // A bundled request needs its own scope review.
  if(matches.length!==1)return;
  const {id,name,deliverable,remote}=matches[0];
  return {id,name,deliverable,remote};
}
