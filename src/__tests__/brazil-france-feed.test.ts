import {describe,expect,it,vi} from "vitest";
import {fetchBrazil,parseBrazilNotices} from "../commerce/brazil-feed.js";
import {fetchFrance,parseFranceNotices} from "../commerce/france-feed.js";

const now=Date.parse("2026-12-20T14:00:00Z");
const br={situacaoCompraId:1,numeroControlePNCP:"46585964000102-1-000252/2026",
  orgaoEntidade:{cnpj:"46585964000102",razaoSocial:"Municipio de Juquia"},
  objetoCompra:"Limpeza de arquivos CSV",dataPublicacaoPncp:"2026-12-13T10:00:00",
  dataAberturaProposta:"2026-12-13T10:00:00",dataEncerramentoProposta:"2026-12-23T08:30:00"};
const fr={famille:"FNS",nature:"APPEL_OFFRE",etat:"INITIAL",idweb:"26-123234",
  nomacheteur:"Ville de Paris",objet:"Nettoyage de fichiers CSV",dateparution:"2026-12-18",
  datelimitereponse:"2027-01-07T15:00:00+00:00"};

describe("Brazil and France public procurement",()=>{
  it("requires matching Brazilian organisation IDs and current proposal windows",()=>{
    const rows=parseBrazilNotices({data:[br,br,{...br,orgaoEntidade:{...br.orgaoEntidade,cnpj:"00000000000000"}},
      {...br,situacaoCompraId:2},{...br,dataEncerramentoProposta:"2026-12-19T08:00:00"},
      {...br,dataAberturaProposta:"2026-12-22T08:00:00"}]},now);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({buyerId:"br-cnpj:46585964000102",country:"BR",
      url:"https://www.pncp.gov.br/app/editais/46585964000102/2026/252",
      deadline:Date.parse("2026-12-23T08:30:00-03:00")});
    expect(()=>parseBrazilNotices({},now)).toThrow();
  });
  it("limits French notices to initial national calls and labels name identity provisional",()=>{
    const rows=parseFranceNotices({results:[fr,fr,{...fr,famille:"JOUE"},{...fr,etat:"ANNULATION"},
      {...fr,datelimitereponse:"2026-12-19T00:00:00Z"}]},now);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({country:"FR",url:"https://www.boamp.fr/pages/avis/?q=idweb:26-123234"});
    expect(rows[0].buyerId).toMatch(/^fr-name:[a-f0-9]{64}$/);
    expect(()=>parseFranceNotices({},now)).toThrow();
  });
  it("uses bounded public API requests and handles failed responses",async()=>{
    const fetch=vi.spyOn(globalThis,"fetch");
    try{
      fetch.mockImplementation(async input=>{
        const url=new URL(String(input));
        if(url.hostname==="www.pncp.gov.br"){
          expect(url.searchParams.get("tamanhoPagina")).toBe("50");
          return Response.json({data:[],paginasRestantes:0});
        }
        expect(url.hostname).toBe("boamp-datadila.opendatasoft.com");
        expect(url.searchParams.get("where")).toContain("'FNS'");
        return Response.json({results:[],total_count:0});
      });
      const signal=new AbortController().signal;
      expect(await fetchBrazil(signal)).toEqual([]);
      expect(await fetchFrance(signal)).toEqual([]);
      fetch.mockResolvedValue(Response.json({}, {status:503}));
      await expect(fetchFrance(signal)).rejects.toThrow("503");
    }finally{fetch.mockRestore();}
  },20000);
});
