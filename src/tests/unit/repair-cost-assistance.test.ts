import {describe,expect,it} from "vitest";
import {calculateTechnicianAllocation,parseRateRequest} from "@/server/diagnostics/repair-cost-assistance-domain";
const clocks=[{technicianId:"a",name:"Tech A",minutes:90,clockIds:["clock-a"]},{technicianId:"b",name:"Tech B",minutes:45,clockIds:["clock-b"]}];
describe("technician cost allocation",()=>{
 it("calculates each technician cost using exact minutes and cent precision",()=>{
  expect(calculateTechnicianAllocation(clocks,[{id:"b",rate:"42.50"},{id:"a",rate:"30"}])).toEqual({lines:[{technicianId:"a",name:"Tech A",minutes:90,clockIds:["clock-a"],rateCents:3000,cents:4500},{technicianId:"b",name:"Tech B",minutes:45,clockIds:["clock-b"],rateCents:4250,cents:3188}],totalCents:7688});
 });
 it("requires exactly one explicit rate per technician, including zero only if explicit",()=>{
  for(const invalid of [[{id:"a",rate:"30"}],[{id:"a",rate:"30"},{id:"a",rate:"42"}],[{id:"a",rate:"-1"},{id:"b",rate:"0"}],[{id:"a",rate:""},{id:"b",rate:"0"}],[{id:"a",rate:"30"},{id:"z",rate:"42"}]])expect(calculateTechnicianAllocation(clocks,invalid)).toBeNull();
  expect(calculateTechnicianAllocation(clocks,[{id:"a",rate:"0"},{id:"b",rate:"0"}])?.totalCents).toBe(0);
 });
 it("rejects missing clocks, non-integer time and unsupported costs",()=>{
  expect(calculateTechnicianAllocation([],[])).toBeNull();
  expect(calculateTechnicianAllocation([{...clocks[0],minutes:1.1}],[{id:"a",rate:"30"}])).toBeNull();
  expect(calculateTechnicianAllocation([{...clocks[0],clockIds:[]}],[{id:"a",rate:"30"}])).toBeNull();
  expect(calculateTechnicianAllocation(clocks,[{id:"a",rate:"10000.01"},{id:"b",rate:"30"}])).toBeNull();
 });
 it("validates source form request format",()=>{
  expect(parseRateRequest("")).toBeNull();
  expect(parseRateRequest('[{"id":"a","rate":"30","ignored":"x"}]')).toEqual([{id:"a",rate:"30"}]);
  for(const value of ["bad","[]","{}",'[{"id":"a","rate":30}]'])expect(()=>parseRateRequest(value)).toThrow(/Invalid labor/);
 });
});
