import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { classifyDirectory, directorySummary, parseCustomerDirectory } from "@/server/crm-next/customer-directory-import-parser";

async function workbook(count = 1, broken = false) {
  const w = new ExcelJS.Workbook();
  const s = w.addWorksheet("All Customers");
  s.getCell("A1").value = "All Customers";
  s.getCell("A6").value = "Run Date: 12/21/2026 7:16 AM";
  for (let i = 0; i < count; i++) {
    const n = 8 + i * 7;
    s.getCell(n, 1).value = `Synthetic Customer ${i}`;
    s.getCell(n, 4).value = "Sales Rep";
    s.getCell(n, 6).value = "Inquiry Type";
    s.getCell(n, 8).value = "Created";
    s.getCell(n, 17).value = "AAN Printed Date";
    s.getCell(n + 1, 1).value = `test${i}@example.test`;
    s.getCell(n + 1, 6).value = "Status";
    s.getCell(n + 2, 1).value = `H: (651) 555-${String(i).padStart(4,"0")}  C: (612) 555-${String(i).padStart(4,"0")}`;
    s.getCell(n + 2, 4).value = broken ? "Wrong" : "Source";
    s.getCell(n + 3, 10).value = "Income";
    s.getCell(n + 3, 11).value = "private financial value";
    s.getCell(n + 4, 10).value = "Work Phone";
    s.getCell(n + 5, 8).value = "Visit Date";
  }
  return new Uint8Array(await w.xlsx.writeBuffer());
}

describe("printed CRM directory import", () => {
  it("extracts 2,977 multi-row customer blocks, not 17,867 layout lines, and discards unrelated sensitive fields", async () => {
    const report = await parseCustomerDirectory(await workbook(2977), "All Customers.xlsx");
    expect(report.customers).toHaveLength(2977);
    expect(report.customers[0]).toEqual({row:8,name:"Synthetic Customer 0",phone:"+16125550000",homePhone:"+16515550000",email:"test0@example.test"});
    expect(JSON.stringify(report)).not.toContain("private financial value");
    expect(report.customers[2976].row).toEqual(20840);
  }, 30000);
  it("rejects a malformed printed block rather than silently skipping records", async () => {
    await expect(parseCustomerDirectory(await workbook(1,true),"All Customers.xlsx")).rejects.toThrow(/layout at row 8/);
  });
  it("accepts standardized customer-only CSV and Excel from other applications", async () => {
    const csv = new TextEncoder().encode("Customer Name,Phone,Home Phone,Email,Report Date\nSynthetic Customer,6125550100,6515550100,synthetic@example.test,2020-12-21\nOther Customer,,,,2020-12-21");
    const parsed = await parseCustomerDirectory(csv, "other-crm.csv");
    expect(parsed).toMatchObject({ reportDate: "2020-12-21", customers: [{ row: 2, name: "Synthetic Customer", phone: "+16125550100", homePhone: "+16515550100", email: "synthetic@example.test" }, { row: 3, name: "Other Customer", phone: null, email: null }] });
    expect(directorySummary(classifyDirectory(parsed.customers, []))).toEqual({ total: 2, new: 1, existing: 0, review: 1 });
    const w = new ExcelJS.Workbook(); const s = w.addWorksheet("Contacts");
    s.addRow(["Full Name", "Mobile Phone", "Report Date"]); s.addRow(["Excel Customer", 6125550101, new Date("2020-12-21")]);
    expect(await parseCustomerDirectory(new Uint8Array(await w.xlsx.writeBuffer()), "contacts.xlsx")).toMatchObject({ reportDate: "2020-12-21", customers: [{ row: 2, name: "Excel Customer", phone: "+16125550101" }] });
  });
  it("rejects financial columns, duplicates, malformed dates and mixed report dates", async () => {
    const parse = (csv: string) => parseCustomerDirectory(new TextEncoder().encode(csv), "contacts.csv");
    await expect(parse("Customer Name,Phone,Report Date,Balance\nName,6125550100,2020-12-21,100")).rejects.toThrow(/unrelated columns/);
    await expect(parse("Name,Phone,Report Date,constructor\nName,6125550100,2020-12-21,100")).rejects.toThrow(/unrelated columns/);
    await expect(parse("Customer Name,Name,Phone,Report Date\nName,Name,6125550100,2020-12-21")).rejects.toThrow(/duplicate headers/);
    await expect(parse("Name,Phone,Report Date\nName,6125550100,2020-02-31")).rejects.toThrow(/valid/);
    await expect(parse("Name,Phone,Report Date\nName,6125550100,2020-12-21\nOther,6125550101,2020-12-22")).rejects.toThrow(/same valid/);
  });
  it("skips existing identities including alternate contact points, repeated source contacts and missing contacts", () => {
    const rows = [
      {row:8,name:"Existing Name",phone:"+16125550010",homePhone:null,email:null},
      {row:15,name:"Other Name",phone:"+16125550011",homePhone:"+16515550011",email:null},
      {row:22,name:"A",phone:"+16125550012",homePhone:null,email:null},
      {row:29,name:"B",phone:"+16125550012",homePhone:null,email:null},
      {row:36,name:"C",phone:null,homePhone:null,email:null},
      {row:43,name:"Unique",phone:null,homePhone:null,email:"unique@example.test"}
    ];
    const result = classifyDirectory(rows,[{displayName:"existing name",phoneNumber:null,email:null,contactPoints:[{type:"PHONE",normalizedValue:"+16515550011"}]}]);
    expect(result.map(r=>r.result)).toEqual(["EXISTING","EXISTING","REVIEW","REVIEW","REVIEW","NEW"]);
    expect(directorySummary(result)).toEqual({total:6,new:1,existing:2,review:3});
  });
});
