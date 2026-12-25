export type CostCandidate = {
  status:"AVAILABLE"|"UNAVAILABLE";
  cents:number|null;
  reference:string;
  detail:string;
  sources?:{id:string;kind:string;label:string}[];
};
export type TechnicianClock = {technicianId:string;name:string;minutes:number;clockIds:string[]};
export type SourceCandidate = CostCandidate & {token:string};
export type CostAssistance = {labor:TechnicianClock[];laborToken:string;parts:SourceCandidate;vendor:SourceCandidate};
export type TechnicianRate = {id:string;rate:string};

export function calculateTechnicianAllocation(clocks:TechnicianClock[],rates:TechnicianRate[]){
  if(!clocks.length||rates.length!==clocks.length||new Set(clocks.map(c=>c.technicianId)).size!==clocks.length||new Set(rates.map(r=>r.id)).size!==rates.length)return null;
  const lines=[];
  for(const clock of clocks){
    const rate=rates.find(r=>r.id===clock.technicianId)?.rate;
    if(typeof rate!=="string"||!/^\d{1,5}(\.\d{1,2})?$/.test(rate)||!Number.isSafeInteger(clock.minutes)||clock.minutes<0||!clock.clockIds.length)return null;
    const rateCents=Math.round(Number(rate)*100);
    if(rateCents<0||rateCents>1_000_000)return null;
    const cents=Math.round(clock.minutes*rateCents/60);
    if(!Number.isSafeInteger(cents)||cents>100_000_000)return null;
    lines.push({technicianId:clock.technicianId,name:clock.name,minutes:clock.minutes,clockIds:[...clock.clockIds].sort(),rateCents,cents});
  }
  const totalCents=lines.reduce((n,v)=>n+v.cents,0);
  return Number.isSafeInteger(totalCents)&&totalCents<=100_000_000?{lines,totalCents}:null;
}
export function parseRateRequest(value:unknown):TechnicianRate[]|null{
  if(value===undefined||value==="")return null;
  if(typeof value!=="string"||value.length>50_000)throw Error("Invalid labor allocation. Calculate again.");
  try{
    const values:unknown=JSON.parse(value);
    if(!Array.isArray(values)||!values.length||values.length>1000||values.some(v=>!v||typeof v.id!=="string"||typeof v.rate!=="string"))throw Error();
    return values.map(v=>({id:v.id,rate:v.rate}));
  }catch{throw Error("Invalid labor allocation. Calculate again.");}
}
