import type * as mandate from "../../commerce/commercial-mandate.js";

export function activeCommercialTerm(startedAt=Date.now()) {
  return {launch:startedAt,enabled:1,revision:1,binding:"fixture",lastCheck:null,report:null,
    term_run_id:"00000000-0000-4000-8000-000000000099",term_version:1,term_started_at:startedAt,
    expires_at:startedAt+30*86_400_000} satisfies Parameters<typeof mandate.commercialTermActive>[0] & {
      enabled:number;revision:number;binding:string;lastCheck:null;report:null;
    };
}
