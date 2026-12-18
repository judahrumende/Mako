export type Product = {
  id:string;
  scope:string;
  inputGuide:string;
  example:string;
  keywords:string[];
  build:(input:string)=>{filename:string;content:string;mime:string};
  check:(input:string,content:string)=>boolean;
};
