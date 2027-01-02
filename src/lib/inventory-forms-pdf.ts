import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage, type PDFImage } from "pdf-lib";
import type { InventoryForm } from "./inventory-forms-catalog";
import { INVENTORY_FORM_DESIGNS, type InventoryFormDesignField } from "./inventory-forms-design";

export type InventoryFormsContext = {
  vehicleId: string; vehicleLabel: string; historicalCycle?: boolean;
  vin?: string | null; stockNumber?: string | null; color?: string | null;
  mileage?: number | string | null; location?: string | null; acquisitionDate?: string | null;
  purchasePrice?: string | null; sellingPrice?: string | null;
  year?: number | string | null; make?: string | null; model?: string | null;
};
export type InventoryFormInputs = Record<string, Record<string, string>>;
const navy=rgb(.094,.169,.271), blue=rgb(.16,.30,.45), grey=rgb(.32,.38,.45), line=rgb(.66,.71,.77), pale=rgb(.945,.955,.97), black=rgb(.06,.07,.09);
const W=612,H=792,M=36,R=576,C=540;
function wrap(value:string,font:PDFFont,size:number,width:number):string[] {
  const lines:string[]=[];
  for(const paragraph of value.replace(/\r\n?/g,"\n").replace(/\t/g,"    ").split("\n")){
    let row="";
    for(const char of paragraph){
      if(font.widthOfTextAtSize(row+char,size)>width){
        const space=row.lastIndexOf(" ");
        if(space>0){lines.push(row.slice(0,space));row=row.slice(space+1);}
        else {lines.push(row);row="";}
      }
      row+=char;
    }
    lines.push(row);
  }
  return lines;
}
const present=(v:unknown):string=>v==null?"":String(v).trim();
type Layout={pdf:PDFDocument; font:PDFFont; bold:PDFFont; logo:PDFImage; fillable:boolean; blankPreview:boolean};
function text(l:Layout,p:PDFPage,value:string,x:number,top:number,size=10,strong=false,color=black) {
  p.drawText(value,{x,y:H-top,size,font:strong?l.bold:l.font,color});
}
function right(l:Layout,p:PDFPage,value:string,x:number,top:number,size=9,strong=false,color=grey) {
  text(l,p,value,x-(strong?l.bold:l.font).widthOfTextAtSize(value,size),top,size,strong,color);
}
function rule(p:PDFPage,x:number,t:number,w:number,color=line) {p.drawLine({start:{x,y:H-t},end:{x:x+w,y:H-t},thickness:.6,color});}
function rect(p:PDFPage,x:number,t:number,w:number,h:number,fill?:ReturnType<typeof rgb>){p.drawRectangle({x,y:H-t-h,width:w,height:h,borderWidth:.55,borderColor:line,...(fill?{color:fill}:{})});}
// AcroForm widgets use the same printable cell geometry as the paper template.
function editable(l:Layout,p:PDFPage,name:string,value:string,x:number,t:number,w:number,h:number,size=10,multiline=false,fill=rgb(1,1,1)) {
  const field=l.pdf.getForm().createTextField(name);
  if(multiline) field.enableMultiline();
  field.disableScrolling();
  // Keep the field content within its visible area; no hidden scroll-only text.
  field.setText(value);
  field.addToPage(p,{x:x+1,y:H-t-h+1,width:w-2,height:h-2,font:l.font,borderWidth:0,backgroundColor:fill,textColor:black});
  field.setFontSize(size);
}
function brand(l:Layout,p:PDFPage) {
  const h=173*l.logo.height/l.logo.width;
  p.drawImage(l.logo,{x:M,y:H-30-h,width:173,height:h});
  text(l,p,"Premier Automotive Group - Trusted Since 1955",M,30+h+10,7,false,grey);
  right(l,p,"TIME MOTOR SALES",R,36,11,true,navy);
  right(l,p,"1101 E. Lake Street, Minneapolis, MN 55407",R,49);
  right(l,p,"612-724-3631 | info@timemotors.net",R,61);
  right(l,p,"www.timemotors.net",R,73);
  rule(p,M,87,C,navy);
}
function foot(l:Layout,p:PDFPage,f:InventoryForm,page:number,extra="") {
  rule(p,M,750,C);
  if(extra) text(l,p,extra,M,762,7.5,false,grey);
  text(l,p,"TMS | "+f.id+" | Revision "+f.version+(l.fillable?" | Editable working copy":""),M,774,7.5,false,grey);
  right(l,p,"Page "+page,R,774,7.5,false,grey);
}
function band(l:Layout,p:PDFPage,title:string,t:number){p.drawRectangle({x:M,y:H-t-17,width:C,height:17,color:pale});text(l,p,title,M+6,t+12,9.3,true,blue);}
function title(l:Layout,p:PDFPage,label:string,t=108,size=18){const rows=wrap(label.toUpperCase(),l.bold,size,C);rows.forEach((v,i)=>text(l,p,v,M,t+i*(size+3),size,true,navy));return t+rows.length*(size+3);}
function box(l:Layout,p:PDFPage,label:string,value:string,x:number,t:number,w:number,h=18,fs=10,name?:string) {
  const labels=wrap(label,l.bold,8.1,w); if(labels.length>1) throw Error("Review the form label: "+label);
  text(l,p,label,x,t,8.1,true,grey);rect(p,x,t+4,w,h);
  const rows=wrap(value,l.font,fs,w-8);
  if(value && rows.length>Math.max(1,Math.floor((h-3)/(fs+2))))throw Error("Form field is too long for the printed cell: "+label+". Shorten the value or attach a signed addendum.");
  if(l.fillable && name) editable(l,p,name,value,x,t+4,w,h,fs);
  else if(value)rows.forEach((v,i)=>text(l,p,v,x+4,t+4+fs+2+i*(fs+2),fs));
}
function bill(l:Layout,f:InventoryForm,ctx:InventoryFormsContext,v:Record<string,string>) {
  const p=l.pdf.addPage([W,H]);brand(l,p);
  text(l,p,"INVENTORY BILL OF SALE",M,108,18,true,navy);
  text(l,p,"Vehicle acquisition / purchase for resale",M,121,9.4,false,grey);
  right(l,p,"DRAFT - NOT FOR SIGNING",R,108,8.5,true,rgb(.60,.24,.18));
  const b=(key:string,label:string,x:number,t:number,w:number,defaultValue="",fs=10)=>box(l,p,label,v[key]||defaultValue,x,t,w,18,fs,(f.fields.some(field=>field.key===key)||(l.blankPreview&&["year","make","model","stock","vin"].includes(key)))?f.id+"__"+key:undefined);
  band(l,p,"Purchase transaction",132);b("acq_date","Acquisition date",36,161,112,present(ctx.acquisitionDate));b("purchase_price","Total purchase price",156,161,120,present(ctx.purchasePrice));b("payment_method","Payment method",284,161,105);b("payment_reference","Check / transaction ref.",397,161,179);
  b("amount_received","Amount received by seller",36,196,113);b("payment_status","Payment status / terms",157,196,170);b("delivery","Delivery / possession",335,196,241,"",9);
  band(l,p,"Buyer and seller information",225);b("buyer","Purchasing dealer",36,254,394,"Time Motor Sales Inc");b("dealer_no","MN dealer license no.",438,254,138,"39116");b("buyer_address","Dealer street address, city, state, ZIP",36,286,540,"1101 E. Lake Street, Minneapolis, MN 55407");
  b("seller_1","Seller / legal owner 1",36,318,324);b("seller_dealer_number","Seller dealer no. (if applicable)",368,318,208);b("seller_1_address","Seller 1 street address, city, state, ZIP",36,350,540);b("seller_2","Seller / legal owner 2 (if applicable)",36,382,244);b("seller_2_address","Seller 2 street address, city, state, ZIP",288,382,288,"",8.4);
  band(l,p,"Vehicle identification",411);b("year","Year",36,440,49,present(ctx.year));b("make","Make",93,440,97,present(ctx.make));b("model","Model",198,440,115,present(ctx.model));b("body_style","Body style",321,440,113);b("stock","Stock no.",442,440,134,present(ctx.stockNumber));
  b("vin","Vehicle identification number (VIN)",36,472,267,present(ctx.vin));b("plate","Plate no.",311,472,154);b("reg_state","Registration state",473,472,103);b("title_no","Title no. (if available)",36,504,175);b("title_state","Title state",219,504,78);b("title_brand","Title brand / status",305,504,104);b("odometer","Odometer reading / unit",417,504,159);
  b("mileage_status","Mileage status (official disclosure separate)",36,536,267,"",8.5);b("lien_status","Lien status",311,536,265);
  band(l,p,"Lien, payoff and additional terms (if applicable)",565);b("lienholder","Lienholder",36,594,208);b("payoff_reference","Payoff reference",252,594,111);b("payoff_amount","Payoff amount",371,594,101);b("payoff_valid","Valid through",480,594,96);b("payoff_terms","Payment / lien-release instructions",36,626,540);
  const clause="By signing, seller sells and dealer purchases the identified vehicle on the stated terms. Seller represents authority to sell, subject to disclosed liens, and acknowledges receipt only of the amount recorded as received. The parties will complete applicable title and odometer documents separately.";
  wrap(clause,l.font,8.4,C).forEach((row,i)=>text(l,p,row,M,657+i*10,8.4));
  const sigs=[["Seller 1 signature","seller_1_print",36],["Seller 2 signature (if applicable)","seller_2_print",219],["Authorized dealer signature","buyer_rep",402]] as const;
  for(const [label,key,x] of sigs){rule(p,x,702,114,navy);rule(p,x+120,702,51,navy);text(l,p,label,x,713,7.2,false,grey);text(l,p,"Date",x+120,713,7.2,false,grey);box(l,p,key==="buyer_rep"?"Printed name / capacity":"Printed name",v[key]||"",x,726,171,15,8.5,f.id+"__"+key);}
  foot(l,p,f,1,"Additional sellers: attach signed addendum with names and addresses. Keep required purchase, title and odometer records.");
  // Review watermark remains on every output even if the PDF is printed or downloaded.
}
function blankIdentity(l:Layout,p:PDFPage,f:InventoryForm,t:number,page:number) {
  // First page contains editable identity placeholders; continuation pages do not
  // create duplicate Acrobat field names.
  const row=(label:string,key:string,x:number,w:number,y:number)=>{
    const labelWidth=l.bold.widthOfTextAtSize(label,8)+5;
    text(l,p,label,x,y,8,true,grey);
    rule(p,x+labelWidth,y+2,w-labelWidth);
    if(l.fillable&&page===1)editable(l,p,f.id+"__blank_"+key,"",x+labelWidth,y-11,w-labelWidth,13,8);
  };
  row("Year / make / model","vehicle",M,300,t);row("VIN","vin",M+310,230,t);
  row("Stock","stock",M,130,t+18);row("Color","color",M+140,125,t+18);
  row("Odometer","odometer",M+275,115,t+18);row("Location","location",M+400,140,t+18);
  row("Acquired","acquired",M,180,t+36);
  return t+44;
}
function identity(l:Layout,p:PDFPage,ctx:InventoryFormsContext,t:number,publicOnly=false) {
  const label=present(ctx.vehicleLabel)||"Vehicle";
  const rows=wrap(label,l.bold,13,C);
  rows.forEach((v,i)=>text(l,p,v,M,t+i*15,13,true,navy));t+=rows.length*15+2;
  const facts=[["VIN",ctx.vin],["Stock",ctx.stockNumber],["Color",ctx.color],["Odometer",ctx.mileage],...(!publicOnly?[["Location",ctx.location],["Acquired",ctx.acquisitionDate]]:[])] as [string,unknown][];
  const parts=facts.filter(([,v])=>!publicOnly||present(v)).map(([k,v])=>k+": "+(present(v)||"Not recorded"));
  for(const row of wrap(parts.join("   |   "),l.font,9,C)){text(l,p,row,M,t,9,false,grey);t+=12;}
  if(ctx.historicalCycle){text(l,p,"Closed cycle - current vehicle facts, not a historical snapshot.",M,t+2,8.5,true,grey);t+=14;}
  return t+3;
}
function worksheet(l:Layout,f:InventoryForm,ctx:InventoryFormsContext,values:Record<string,string>) {
  const design=INVENTORY_FORM_DESIGNS[f.id]; if(!design)throw Error("No purpose-built design is registered for "+f.id);
  let p:PDFPage;let y=0,pg=0;let activeSection="";
  const page=()=>{p=l.pdf.addPage([W,H]);pg++;brand(l,p);y=title(l,p,f.label+(pg>1?" (continued)":""));y+=1;text(l,p,f.reviewOnly?"DRAFT - NOT FOR SIGNING":"Internal working copy - not an issued approval or authorization",M,y,9,false,grey);y+=18;y=l.blankPreview?blankIdentity(l,p,f,y,pg):identity(l,p,ctx,y);foot(l,p,f,pg);};
  const ensure=(h:number)=>{if(y+h>731){page();if(activeSection){band(l,p!,activeSection+" (continued)",y);y+=22;}}};
  const fieldMap=new Map(f.fields.map(field=>[field.key,field]));
  const lookup=(d:InventoryFormDesignField)=>{const field=fieldMap.get(d.key);if(!field)throw Error("Incorrect template field "+d.key);return field;};
  const drawRow=(ds:InventoryFormDesignField[])=>{
    const widths=ds.length===2?[266,266]:[C];
    // Long content is continued in a full-width record, rather than clipping or shrinking text.
    const specs=ds.map((d,i)=>{const field=lookup(d),w=widths[i],value=values[d.key]||"",rows=wrap(value,l.font,10,w-12),labels=wrap(field.label,l.bold,8.8,w-10);const min=d.kind==="narrative"?40:d.kind==="checklist"?27:20;return {d,field,w,value,rows,labels,min,h:Math.max(min,rows.length*13+8)+labels.length*11+6};});
    if(specs.some(a=>a.h>420)){for(const a of specs){const full=wrap(a.value,l.font,10,C-12);let start=0;do{ensure(52);const label=a.field.label+(start?" (continued)":"");const lab=wrap(label,l.bold,8.8,C-10);const capacity=Math.max(1,Math.floor((729-y-lab.length*11-12)/13));const slice=full.slice(start,start+capacity);const h=Math.max(a.min,slice.length*13+8);lab.forEach((v,i)=>text(l,p,v,M,y+9+i*11,8.8,true,grey));const t=y+lab.length*11+3;rect(p,M,t,C,h);if(l.fillable) editable(l,p,f.id+"__"+a.d.key+(start?"__part"+start:""),slice.join("\n"),M,t,C,h,10,true);else slice.forEach((v,i)=>text(l,p,v,M+6,t+13+i*13,10));y=t+h+7;start+=slice.length;}while(start<full.length);}return;}
    const h=Math.max(...specs.map(a=>a.h));ensure(h+4);
    let x=M;for(const a of specs){a.labels.forEach((v,i)=>text(l,p,v,x,y+9+i*11,8.8,true,grey));const t=y+a.labels.length*11+3;const bh=y+h-4-t;rect(p,x,t,a.w,bh);
      if(l.fillable) editable(l,p,f.id+"__"+a.d.key,a.value,x,t,a.w,bh,10,a.d.kind==="narrative" || a.d.kind==="checklist" || a.rows.length>1);
      else if(a.value)a.rows.forEach((v,i)=>text(l,p,v,x+6,t+13+i*13,10));
      else if(a.d.kind==="narrative"){for(let t2=t+14;t2<t+bh-3;t2+=13)rule(p,x+6,t2,a.w-12);}
      else if(a.d.kind==="checklist"){text(l,p,"OK / Issue / N/A / Notes:",x+5,t+13,8,false,grey);}
      x+=a.w+8;
    }y+=h+3;
  };
  page();for(const section of design.sections){activeSection="";ensure(95);activeSection=section.title;band(l,p!,section.title,y);y+=22;
    for(let i=0;i<section.fields.length;i++){const d=section.fields[i];if(d.width===1&&section.fields[i+1]?.width===1){drawRow([d,section.fields[++i]]);}else drawRow([d]);}
    y+=4;
  }
  activeSection="";if(design.acknowledgment?.length){ensure(65);band(l,p!,"Completion / acknowledgment",y);y+=38;
    const w=(C-(design.acknowledgment.length-1)*12)/design.acknowledgment.length;
    design.acknowledgment.forEach((v,i)=>{const x=M+i*(w+12);rule(p!,x,y,w,navy);if(l.fillable && !f.reviewOnly) editable(l,p!,f.id+"__acknowledgment_"+i,"",x,y-18,w,18,9);wrap(v,l.font,8,w).forEach((row,j)=>text(l,p!,row,x,y+12+j*10,8,false,grey));});
  }
}
function tag(l:Layout,f:InventoryForm,ctx:InventoryFormsContext,v:Record<string,string>){
  const p=l.pdf.addPage([W,H]);const compact=f.id==="key-tag", hanger=f.id==="mirror-hanger";
  const x=compact?135:90,w=compact?342:432,t=100,h=compact?190:hanger?398:f.id==="lot-hold-tag"?325:275;
  rect(p,x,t,w,h,pale);if(hanger){p.drawCircle({x:x+w/2,y:H-t-34,size:19,borderColor:line,borderWidth:1});}
  const top=t+(hanger?72:29);text(l,p,f.label.toUpperCase(),x+16,top,13,true,navy);
  const stock=l.blankPreview?"Stock no.":present(ctx.stockNumber)||"Stock not recorded";
  const stockRows=wrap(stock,l.bold,compact?25:32,w-32);
  if(stockRows.length>1)throw Error("Form field is too long for the printed tag: Stock number");
  stockRows.forEach((row,i)=>text(l,p,row,x+16,top+38+i*30,compact?25:32,true,navy));
  if(l.blankPreview){const sx=x+16+(compact?125:155),sw=x+w-16-sx;rule(p,sx,top+40,sw);if(l.fillable)editable(l,p,f.id+"__blank_stock","",sx,top+13,sw,26,18,false,pale);}
  let y=top+75;
  if(l.blankPreview){text(l,p,"Vehicle",x+16,y,10);rule(p,x+65,y+2,w-81);if(l.fillable)editable(l,p,f.id+"__blank_vehicle","",x+65,y-13,w-81,15,10,false,pale);y+=16;}
  const guard=(label:string,extra=0)=>{if(y+extra>t+h-12)throw Error("Form field is too long for the printed tag: "+label);};for(const row of l.blankPreview?[]:wrap(present(ctx.vehicleLabel),l.font,14,w-32)){guard("Vehicle identity");text(l,p,row,x+16,y,14);y+=16;}
  if(l.blankPreview){guard("VIN",12);text(l,p,"VIN",x+16,y,9);rule(p,x+65,y+2,w-81);if(l.fillable)editable(l,p,f.id+"__blank_vin","",x+65,y-11,w-81,13,9,false,pale);y+=14;}
  if(ctx.vin)for(const row of wrap("VIN: "+ctx.vin,l.font,9,w-32)){guard("VIN");text(l,p,row,x+16,y,9);y+=12;}
  for(const field of f.fields){const value=v[field.key]||"";if(l.fillable){guard(field.label,26);text(l,p,field.label,x+16,y,10);rule(p,x+16,y+21,w-32);editable(l,p,f.id+"__"+field.key,value,x+16,y+3,w-32,18,10,false,pale);y+=28;continue;}for(const row of wrap(field.label+": "+value,l.font,10,w-32)){if(y>t+h-15)throw Error("Form field is too long for the printed tag: "+field.label);text(l,p,row,x+16,y,10);y+=13;}if(!value){guard(field.label);rule(p,x+16,y,w-32);y+=12;}}
  if(f.id==="lot-hold-tag"){guard("Hold disclaimer",30);text(l,p,"IDENTIFICATION ONLY",x+16,y+10,10,true,navy);text(l,p,"Does not create, change or release a hold.",x+16,y+25,9);}
  foot(l,p,f,1,f.id==="lot-hold-tag"?"Identification only. Does not create, change or release an operational hold.":"Cut along the outer border. Vehicle inventory identification only.");
}
function sticker(l:Layout,f:InventoryForm,ctx:InventoryFormsContext,v:Record<string,string>){
  const p=l.pdf.addPage([W,H]);brand(l,p);let y=title(l,p,f.label,108,16)+15;
  const vehicle=l.blankPreview?"Year / make / model":present(ctx.vehicleLabel)||"Vehicle";
  for(const row of wrap(vehicle,l.bold,f.id==="windshield-display"?32:25,C)){text(l,p,row,M,y, f.id==="windshield-display"?32:25,true,navy);y+=36;}
  if(l.blankPreview){rule(p,M,y,C);if(l.fillable)editable(l,p,f.id+"__blank_vehicle","",M,y-24,C,24,16);y+=9;}
  const manualPrice=present(v.asking_price);
  if(manualPrice && !/^\$?\d{1,3}(,\d{3})*(\.\d{1,2})?$|^\$?\d+(\.\d{1,2})?$/.test(manualPrice))throw Error("Form field is too long or invalid for the printed presentation: Enter an asking price in USD.");
  const amount=manualPrice ? Number(manualPrice.replace(/[$,]/g,"")) : null;
  if(amount!==null && (!Number.isFinite(amount)||amount<=0||amount>10000000))throw Error("Form field is too long or invalid for the printed presentation: Check the asking price.");
  const price=amount!==null ? new Intl.NumberFormat("en-US",{style:"currency",currency:"USD",maximumFractionDigits:2}).format(amount) : present(ctx.sellingPrice);
  if(f.id!=="feature-sheet"){const h=f.id==="windshield-display"?180:f.id==="window-compact"?75:115;rect(p,M,y,C,h,pale);text(l,p,l.fillable||l.blankPreview?"Asking price (verify before display)":price?(manualPrice?"Confirmed asking price":"Recorded asking price"):"Ask for current price",M+14,y+24,12,true,blue);if(l.fillable){editable(l,p,f.id+"__asking_price",price,M+12,y+32,C-24,h-38,Math.min(f.id==="windshield-display"?48:30,h-45),false,pale);}else if(price)for(const [i,row] of wrap(price,l.bold,f.id==="windshield-display"?55:35,C-28).entries())text(l,p,row,M+14,y+(f.id==="windshield-display"?104:65)+i*38,f.id==="windshield-display"?55:35,true,navy);y+=h+20;}
  if(f.id!=="windshield-display"){band(l,p,"Vehicle details",y);y+=32;
    if(l.blankPreview){
      const fields=[["VIN","vin",M,266],["Stock number","stock",M+274,266],["Exterior color","color",M,266],["Odometer","odometer",M+274,266]] as const;
      for(const [i,[label,key,x,w]] of fields.entries()){
        const t=y+Math.floor(i/2)*19, lx=l.bold.widthOfTextAtSize(label,9)+6;
        text(l,p,label,x,t,9,true,grey);rule(p,x+lx,t+2,w-lx);
        if(l.fillable)editable(l,p,f.id+"__blank_"+key,"",x+lx,t-11,w-lx,13,9);
      }y+=38;
    }else{const details=[["VIN",ctx.vin],["Stock number",ctx.stockNumber],["Exterior color",ctx.color],["Odometer",ctx.mileage]].filter(([,val])=>present(val));for(const [k,val] of details){for(const row of wrap(k+": "+present(val),l.font,12,C)){text(l,p,row,M+6,y,12);y+=17;}}}}
  for(const field of f.fields){if(field.key==="asking_price")continue;
    const value=v[field.key];if(l.fillable){y+=8;band(l,p,field.label,y);y+=23;const h=Math.max(36,wrap(value||"",l.font,11,C-12).length*14+8);if(y+h>680)throw Error("Form field is too long for the printed presentation: "+field.label);rect(p,M,y,C,h);editable(l,p,f.id+"__"+field.key,value||"",M,y,C,h,11,true);y+=h;}else if(value){y+=8;band(l,p,field.label,y);y+=32;for(const row of wrap(value,l.font,11,C-12)){if(y>680)throw Error("Form field is too long for the printed presentation: "+field.label);text(l,p,row,M+6,y,11);y+=15;}}
    else if(f.id==="feature-sheet"||l.blankPreview){y+=8;band(l,p,field.label,y);y+=23;const h=l.blankPreview?36:48;rect(p,M,y,C,h);rule(p,M+6,y+16,C-12);rule(p,M+6,y+32,C-12);y+=h;}
  }
  y=Math.max(y+20, f.id==="window-compact"?420:590);
  if(y>705)throw Error("Presentation content is too long for one page.");
  text(l,p,"Time Motor Sales  |  612-724-3631  |  www.timemotors.net",M,y,12,true,navy);
  text(l,p,l.blankPreview?"Blank preview; verify all vehicle facts before use. Not a statutory Buyers Guide or warranty.":"Vehicle facts are based on recorded inventory details. Not a statutory Buyers Guide or warranty.",M,y+15,8.3,false,grey);
  foot(l,p,f,1);
}
async function renderFormsPdf(forms:readonly InventoryForm[],context:InventoryFormsContext,inputs:InventoryFormInputs={},options:{fillable?:boolean;blankPreview?:boolean}={}):Promise<Uint8Array>{
  if(!forms.length)throw Error("Select at least one form.");
  if(forms.some(f=>f.status!=="ready"))throw Error("Select only ready forms for PDF output.");
  const pdf=await PDFDocument.create({updateMetadata:false});
  pdf.setTitle(options.blankPreview?"TMS Blank Form Preview":"TMS Inventory Forms");pdf.setAuthor("Time Motor Sales");pdf.setCreationDate(new Date(0));pdf.setModificationDate(new Date(0));
  const l:Layout={pdf,fillable:options.fillable===true,blankPreview:options.blankPreview===true,font:await pdf.embedFont(StandardFonts.Helvetica),bold:await pdf.embedFont(StandardFonts.HelveticaBold),logo:await pdf.embedPng(await readFile(join(process.cwd(),"public","brand","time-motor-sales-horizontal.png")))};
  try{for(const f of forms){const v=inputs[f.id]||{};if(f.layout==="billOfSale")bill(l,f,context,v);else if(f.layout==="tag")tag(l,f,context,v);else if(f.layout==="sticker")sticker(l,f,context,v);else worksheet(l,f,context,v);}}
  catch(e){if(e instanceof Error&&e.message.includes("WinAnsi cannot encode"))throw Error("Some recorded text contains characters not supported by the PDF font. Use Latin-script text or an approved localized template.");throw e;}
  if(l.blankPreview) for(const p of pdf.getPages()) right(l,p,"BLANK TEMPLATE PREVIEW - NO VEHICLE ATTACHED",R,17,8,true,grey);
  if(l.fillable) pdf.getForm().updateFieldAppearances(l.font);
  return pdf.save({useObjectStreams:false});
}

export function renderInventoryFormsPdf(forms:readonly InventoryForm[],context:InventoryFormsContext,inputs:InventoryFormInputs={},options:{fillable?:boolean}={}) {
  return renderFormsPdf(forms,context,inputs,options);
}
/** Never pass a real vehicle context or input data to the blank-preview renderer. */
export function renderBlankInventoryFormsPdf(forms:readonly InventoryForm[],options:{fillable?:boolean}={}) {
  if(forms.some(form=>form.sourceUrl||form.status!=="ready"))throw Error("Select only native TMS forms.");
  return renderFormsPdf(forms,{vehicleId:"",vehicleLabel:""},{},{...options,blankPreview:true});
}
