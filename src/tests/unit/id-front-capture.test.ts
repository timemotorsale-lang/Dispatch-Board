import { describe, expect, it } from "vitest";
import { compareIdSides, emptyIdFields, frontIdFieldsFromText } from "@/features/mobile-capture/id-capture-fields";

describe("front-of-ID field suggestions", () => {
  it("reads labeled fields and preserves four-digit years", () => {
    const fields = frontIdFieldsFromText("SYNTHETIC ID\nName: JAMIE EXAMPLE\nID number: TEST1234\nIssuing state: IL\nDOB: 04/21/1990\nEXP: 04/21/2030\nAddress: 100 SAMPLE STREET");
    expect(fields).toEqual({ ...emptyIdFields(), fullName: "JAMIE EXAMPLE", licenseNumber: "TEST1234", issuingState: "IL", dateOfBirth: "04/21/1990", expirationDate: "04/21/2030", address: "100 SAMPLE STREET" });
  });
  it("reads numbered dates, an address continuation, and labeled secondary details", () => {
    const fields = frontIdFieldsFromText("MINNESOTA DRIVER LICENSE\n1 EXAMPLE\n2 TAYLOR\n3 DOB 05/21/1990\n4a ISS 2024-06-01\n4b EXP 04/21/2030\n8: 100 SAMPLE STREET\nST PAUL, MN 55101\nClass:C\nRestrictions: B\nEyes: BLU");
    expect(fields).toMatchObject({ fullName: "TAYLOR EXAMPLE", issuingState: "MN", address: "100 SAMPLE STREET, ST PAUL, MN 55101", dateOfBirth: "05/21/1990", issueDate: "2024-06-01", expirationDate: "04/21/2030", licenseClass: "C", restrictions: "B", eyeColor: "BLU" });
  });
  it("leaves unread fields blank instead of inventing values", () => {
    expect(frontIdFieldsFromText("")).toEqual(emptyIdFields());
    expect(frontIdFieldsFromText("DRIVER LICENSE\nILLINOIS DEPARTMENT").licenseNumber).toBe("");
  });
  it("keeps a house number of 8 and reads multiple dates from one OCR row", () => {
    const fields = frontIdFieldsFromText("8 SAMPLE STREET\nST PAUL MN 55101\nDOB: 04.21.1990 EXP: 04/21/2030");
    expect(fields).toMatchObject({ address: "8 SAMPLE STREET, ST PAUL MN 55101", dateOfBirth: "04/21/1990", expirationDate: "04/21/2030" });
  });
  it("retains numbered street names and reads wrapped PO boxes and inline states", () => {
    expect(frontIdFieldsFromText("4a 06/01/2024\n8 1 Street NW").address).toBe("8 1 Street NW");
    expect(frontIdFieldsFromText("Address:\nPO BOX 123\nID number: TEST1234    STATE: IL")).toMatchObject({ address: "PO BOX 123", issuingState: "IL" });
  });
  it("distinguishes agreement, mismatch, and fields not read on both sides", () => {
    const front = { ...emptyIdFields(), fullName: "EXAMPLE JAMIE", licenseNumber: "TEST-1234" };
    expect(compareIdSides(front, { name: "JAMIE EXAMPLE", number: "TEST1234", state: "IL" }).map((item) => item.status)).toEqual(["MATCH", "MATCH", "NOT_READ"]);
    expect(compareIdSides(front, { name: "DIFFERENT PERSON", number: "OTHER", state: "IL" }).map((item) => item.status)).toEqual(["MISMATCH", "MISMATCH", "NOT_READ"]);
  });
});
