import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { inboundAttachmentCount, inboundAttachmentIds, inboxAttachments } from "@/features/collections/domain/inbox-attachments";
import { InboxAttachments } from "@/features/collections/ui/inbox-attachments";

const providerUrl = "https://api.twilio.com/2010-04-01/Accounts/test/Media/private";
const shownDoc = { id: "safe-id", ownerId: "account-a", fileName: "card.jpg" };
const otherDoc = { id: "other-id", ownerId: "account-b", fileName: "other.jpg" };

describe("Collections inbox attachments", () => {
  it("returns only saved account-owned documents and status, never raw provider URLs", () => {
    const raw = [
      { url: providerUrl, savedDocumentId: "safe-id", contentType: "image/jpeg" },
      { url: providerUrl, savedDocumentId: "other-id" },
      { url: providerUrl, savedDocumentId: "missing-doc" },
      { url: providerUrl, savedDocumentId: null },
      { url: providerUrl, contentType: "application/zip" },
      null
    ];
    const result = inboxAttachments(raw, "account-a", new Map([[shownDoc.id, shownDoc], [otherDoc.id, otherDoc]]));
    expect(result).toEqual([
      { index: 0, state: "SAVED", documentId: "safe-id", fileName: "card.jpg" },
      { index: 1, state: "UNAVAILABLE" },
      { index: 2, state: "UNAVAILABLE" },
      { index: 3, state: "PENDING" },
      { index: 4, state: "UNAVAILABLE" },
      { index: 5, state: "UNAVAILABLE" }
    ]);
    expect(JSON.stringify(result)).not.toContain(providerUrl);
    expect(JSON.stringify(result)).not.toContain("other.jpg");
    expect(inboundAttachmentIds(raw)).toEqual(["safe-id", "other-id", "missing-doc"]);
    expect(inboundAttachmentCount(raw)).toBe(6);
  });

  it("does not resolve a saved document for an unmatched number", () => {
    const result = inboxAttachments([{ savedDocumentId: "safe-id" }], null, new Map([[shownDoc.id, shownDoc]]));
    expect(result).toEqual([{ index: 0, state: "UNAVAILABLE" }]);
    const html = renderToStaticMarkup(<InboxAttachments attachments={[{ index: 0, state: "PENDING" }]} accountId={null} sendingMode="DRY_RUN" />);
    expect(html).toContain("No linked account for this message");
    expect(html).not.toContain("href=");
  });

  it("shows private links and manual upload guidance without triggering remote media in review mode", () => {
    const html = renderToStaticMarkup(<InboxAttachments accountId="account-a" sendingMode="DRY_RUN" attachments={[
      { index: 0, state: "SAVED", documentId: "safe-id", fileName: "card.jpg" },
      { index: 1, state: "PENDING" },
      { index: 2, state: "UNAVAILABLE" }
    ]} />);
    expect(html).toContain('/api/collections/accounts/account-a/documents/safe-id');
    expect(html).toContain("Open card.jpg");
    expect(html).toContain("Remote media downloads are off");
    expect(html).toContain("Unavailable for preview");
    expect(html).toContain('/collections/accounts/account-a?view=insurance&amp;sheet=proof');
    expect(html).not.toContain(providerUrl);
  });

  it("directs pending live attachments to the existing insurance proof workflow", () => {
    const html = renderToStaticMarkup(<InboxAttachments accountId="account-a" sendingMode="LIVE" attachments={[{ index: 0, state: "PENDING" }]} />);
    expect(html).toContain("Review insurance proof");
    expect(html).not.toContain("Remote media downloads are off");
    expect(html).not.toContain("/api/collections");
  });
});
