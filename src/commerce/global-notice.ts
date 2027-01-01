// Public procurement metadata only. Times are UTC epoch milliseconds.
export type GlobalNotice={
  id:string;buyerId:string;buyer:string;country:string;title:string;
  url:string;published:number;deadline:number;
  status?:"open"|"withdrawn"|"renewed";renewedAt?:number;
};
