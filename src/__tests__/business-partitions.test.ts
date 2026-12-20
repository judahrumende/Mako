import {expect,it} from "vitest";
import {planCsvPartitions,assembleCsvPartitions} from "../commerce/business-partitions.js";

const input='name,value\n A ,1\nB,2\nA,1\n=SUM,3\nC,4';
const ranges=[
  {id:"first",start:0,end:2,output:"first",dependsOn:[]},
  {id:"second",start:2,end:5,output:"second",dependsOn:[]},
];

it("requires complete independent nonconflicting coverage",()=>{
  expect(planCsvPartitions(input,ranges).map(p=>p.id)).toEqual(["first","second"]);
  expect(()=>planCsvPartitions(input,[ranges[0],{...ranges[1],start:1}])).toThrow();
  expect(()=>planCsvPartitions(input,[ranges[0],{...ranges[1],start:3}])).toThrow();
  expect(()=>planCsvPartitions(input,[ranges[0],{...ranges[1],output:"first"}])).toThrow();
  expect(()=>planCsvPartitions(input,[ranges[0],{...ranges[1],dependsOn:["first"]}])).toThrow();
});

it("assembles out of order with one header and deduplicates across boundaries",()=>{
  const parts=[
    {id:"second",content:'"name","value"\r\n"A","1"\r\n"\'=SUM","3"\r\n"C","4"\r\n'},
    {id:"first",content:'"name","value"\r\n"A","1"\r\n"B","2"\r\n'},
  ];
  expect(assembleCsvPartitions(input,ranges,parts).content)
    .toBe('"name","value"\r\n"A","1"\r\n"B","2"\r\n"\'=SUM","3"\r\n"C","4"\r\n');
  expect(()=>assembleCsvPartitions(input,ranges,parts.slice(1))).toThrow();
  expect(()=>assembleCsvPartitions(input,ranges,[...parts,parts[0]])).toThrow();
  expect(()=>assembleCsvPartitions(input,ranges,[{...parts[0],content:"unverified"},parts[1]])).toThrow();
});
