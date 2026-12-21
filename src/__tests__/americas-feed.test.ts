import {afterEach,describe,expect,it,vi} from "vitest";
import {americasUrl,fetchAmericas,parseAmericasNotices} from "../commerce/americas-feed.js";

const now=Date.parse("2026-12-20T12:00:00Z");
const row={
  entidad:"Municipio de Bogotá",nit_entidad:"899999061",id_del_proceso:"CO1.REQ.12345",
  nombre_del_procedimiento:"Servicio de limpieza de datos",
  fecha_de_publicacion_del:"2026-12-19T10:00:00.000",
  fecha_de_recepcion_de:"2026-12-21T10:00:00.000",
  estado_resumen:"Presentación de oferta",estado_de_apertura_del_proceso:"Abierto",
  urlproceso:{url:"https://community.secop.gov.co/Public/Tendering/OpportunityDetail/Index?noticeUID=CO1.NTC.12345"}
};
afterEach(()=>vi.unstubAllGlobals());
describe("Colombia SECOP II",()=>{
  it("uses Colombian local dates, stable organisation IDs and official notice links",()=>{
    const rows=parseAmericasNotices([row,row],now);
    expect(rows).toEqual([{id:"co-secop:CO1.REQ.12345",buyerId:"co-nit:899999061",
      buyer:row.entidad,country:"CO",title:row.nombre_del_procedimiento,url:row.urlproceso.url,
      published:Date.parse("2026-12-19T15:00:00Z"),deadline:Date.parse("2026-12-21T15:00:00Z")}]);
  });
  it("rejects stale, closed, unidentified and untrusted notices",()=>{
    expect(parseAmericasNotices([
      {...row,estado_resumen:"Adjudicado"},
      {...row,estado_de_apertura_del_proceso:"Cerrado"},
      {...row,fecha_de_recepcion_de:"2026-12-19T10:00:00"},
      {...row,fecha_de_publicacion_del:"2026-10-01T10:00:00"},
      {...row,nit_entidad:"No definido"},
      {...row,urlproceso:{url:"https://evil.example/Public/Tendering/OpportunityDetail/Index?noticeUID=CO1.NTC.12345"}},
      {...row,urlproceso:{url:row.urlproceso.url+"&email=test@example.com"}}
    ],now)).toEqual([]);
    expect(()=>parseAmericasNotices({},now)).toThrow();
  });
  it("bounds oversized result sets",()=>{
    const rows=Array.from({length:2001},(_,i)=>({...row,id_del_proceso:"CO1.REQ."+i}));
    expect(parseAmericasNotices(rows,now)).toHaveLength(2000);
  });
  it("projects only research fields and handles source failures",async()=>{
    const url=new URL(americasUrl(now));
    expect(url.hostname).toBe("www.datos.gov.co");
    expect(url.searchParams.get("$limit")).toBe("2000");
    expect(url.searchParams.get("$select")).not.toMatch(/contact|email|telefono/i);
    vi.stubGlobal("fetch",vi.fn(async()=>new Response("unavailable",{status:503})));
    await expect(fetchAmericas(AbortSignal.timeout(1000))).rejects.toThrow("HTTP 503");
    vi.stubGlobal("fetch",vi.fn(async()=>new Response("[]",{headers:{"content-length":"9000000"}})));
    await expect(fetchAmericas(AbortSignal.timeout(1000))).rejects.toThrow("too large");
  });
});
