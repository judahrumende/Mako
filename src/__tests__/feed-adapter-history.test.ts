import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {describe,expect,it,vi} from "vitest";
import {parseAmericasNotices} from "../commerce/americas-feed.js";
import {parseBrazilNotices} from "../commerce/brazil-feed.js";
import {parseCanadaNotices} from "../commerce/canada-feed.js";
import {polishNotices,ukrainianNotice} from "../commerce/eastern-feed.js";
import {parseEuropeNotices} from "../commerce/europe-feed.js";
import {parseFranceNotices} from "../commerce/france-feed.js";
import type {GlobalNotice} from "../commerce/global-notice.js";
import {publicSourceHistory,publishPublicFeeds,type Feed} from "../commerce/shared-discovery.js";
import {parseWorldBank} from "../commerce/world-bank-feed.js";

// Synthetic source records. Each second variant is no longer open at the source
// while its original deadline is still ahead.
const now=Date.parse("2026-12-20T14:00:00Z"),signal=new AbortController().signal;

const world={id:"OP00487910",notice_type:"Request for Expression of Interest",notice_status:"Published",
  noticedate:"16-Dec-2026",project_ctry_name:"Tajikistan",contact_organization:"Energy Facilities Project Group",
  bid_description:"Financial management specialist",submission_deadline_date:"2027-01-04T00:00:00Z",
  submission_deadline_time:"17:00"};
const europe={"publication-number":"123456-2026","publication-date":"2026-12-18+01:00","notice-type":"cn-standard",
  "buyer-identifier":["12345"],"buyer-country":["FRA"],"buyer-name":{fra:["Ville de Lyon"]},
  "notice-title":{eng:"CSV cleanup services"},"deadline-receipt-tender-date-lot":["2027-01-20+01:00"]};
const americas={entidad:"Municipio de Bogota",nit_entidad:"899999061",id_del_proceso:"CO1.REQ.12345",
  nombre_del_procedimiento:"Servicio de limpieza de datos",fecha_de_publicacion_del:"2026-12-19T10:00:00.000",
  fecha_de_recepcion_de:"2026-12-23T10:00:00.000",estado_resumen:"Presentación de oferta",
  estado_de_apertura_del_proceso:"Abierto",
  urlproceso:{url:"https://community.secop.gov.co/Public/Tendering/OpportunityDetail/Index?noticeUID=CO1.NTC.12345"}};
const canada=(status:string)=>[
  ["title-titre-eng","referenceNumber-numeroReference","publicationDate-datePublication",
    "tenderClosingDate-appelOffresDateCloture","tenderStatus-appelOffresStatut-eng",
    "contractingEntityName-nomEntitContractante-eng","noticeURL-URLavis-eng"],
  ["CSV cleanup","MX-443841357513","2026-12-19","2026-12-23T10:00:00",status,"Public Works",
    "https://www.merx.com/public/solicitations/3776296409/abstract?language=EN"],
].map(row=>row.map(value=>'"'+value+'"').join(",")).join("\r\n");
const brazil={situacaoCompraId:1,numeroControlePNCP:"46585964000102-1-000252/2026",
  orgaoEntidade:{cnpj:"46585964000102",razaoSocial:"Municipio de Juquia"},objetoCompra:"Limpeza de arquivos CSV",
  dataPublicacaoPncp:"2026-12-13T10:00:00",dataAberturaProposta:"2026-12-13T10:00:00",
  dataEncerramentoProposta:"2026-12-23T08:30:00"};
const france={famille:"FNS",nature:"APPEL_OFFRE",etat:"INITIAL",idweb:"26-123234",nomacheteur:"Ville de Paris",
  objet:"Nettoyage de fichiers CSV",dateparution:"2026-12-18",datelimitereponse:"2027-01-07T15:00:00+00:00"};
const uuid="08df5c09-0973-2e54-2a2b-3b0001da8508",hex=uuid.replaceAll("-","");
const poland={objectId:uuid,tenderId:"ocds-148610-"+uuid,organizationCountry:"PL",noticeType:"ContractNotice",
  publicationDate:"2026-12-19T10:00:00Z",submittingOffersDate:"2026-12-23T10:00:00Z",
  organizationName:"Example office",orderObject:"CSV cleanup",organizationId:"123"};
const ukraine={id:hex,status:"active.tendering",title:"CSV cleanup",tenderID:"UA-2026-12-19-001082-a",
  tenderPeriod:{startDate:"2026-12-19T10:00:00Z",endDate:"2026-12-23T10:00:00Z"},
  procuringEntity:{name:"Example office",identifier:{scheme:"UA-EDR",id:"05475854"}}};
const ukrainian=(data:object)=>{const row=ukrainianNotice({data},hex,now);return row?[row]:[];};

const cases:{feed:Feed;open:()=>GlobalNotice[];nonopen:()=>GlobalNotice[]}[]=[
  {feed:"world",open:()=>parseWorldBank({procnotices:[world]},now),
    nonopen:()=>parseWorldBank({procnotices:[{...world,notice_status:"Cancelled"}]},now)},
  {feed:"europe",open:()=>parseEuropeNotices({notices:[europe]},now),
    nonopen:()=>parseEuropeNotices({notices:[{...europe,"notice-type":"can-standard"}]},now)},
  {feed:"americas",open:()=>parseAmericasNotices([americas],now),
    nonopen:()=>parseAmericasNotices([{...americas,estado_de_apertura_del_proceso:"Cerrado"}],now)},
  {feed:"canada",open:()=>parseCanadaNotices(canada("Open"),now),
    nonopen:()=>parseCanadaNotices(canada("Cancelled"),now)},
  {feed:"brazil",open:()=>parseBrazilNotices({data:[brazil]},now),
    nonopen:()=>parseBrazilNotices({data:[{...brazil,situacaoCompraId:2}]},now)},
  {feed:"france",open:()=>parseFranceNotices({results:[france]},now),
    nonopen:()=>parseFranceNotices({results:[{...france,etat:"ANNULATION"}]},now)},
  {feed:"poland",open:()=>polishNotices([poland],now),
    nonopen:()=>polishNotices([{...poland,outdated:true}],now)},
  {feed:"ukraine",open:()=>ukrainian(ukraine),nonopen:()=>ukrainian({...ukraine,status:"cancelled"})},
];

describe("public feed adapters in source history",()=>{
  it.each(cases)("records a filtered $feed notice as an omission, never a renewal or withdrawal",async({feed,open,nonopen})=>{
    const home=mkdtempSync(join(tmpdir(),"mako-feed-history-"));
    vi.stubEnv("ARCHIPELAGO_HOME",home);
    try{
      const [row]=open();
      expect(row.deadline).toBeGreaterThan(now+1000);
      await publishPublicFeeds({[feed]:[row]},signal,now);
      const filtered=nonopen();
      expect(filtered).toEqual([]);
      await publishPublicFeeds({[feed]:filtered},signal,now+1000);

      const history=publicSourceHistory(feed,row.id,10,now+1000);
      expect(history.currentState).toBe("unconfirmed");
      expect(history.changes.map(change=>change.kind)).toEqual(["sample-omission","observed"]);
      expect(history.changes[1]).toMatchObject({publishedAt:row.published,deadline:row.deadline,renewedAt:null});
    }finally{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true});}
  });
});
