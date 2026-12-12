import { renderToStaticMarkup } from "@/tests/helpers/render-with-app-router";
import { describe, expect, it } from "vitest";

import { ClaimsWorkspaceReview } from "@/features/inventory/claims-workspace-review";
import { ClaimRepairWorkflow } from "@/features/inventory/claim-repair-workflow";
import type { AuthenticatedUser } from "@/server/auth/store";
import {
  attachClaimEvidence,
  createInsuranceClaim,
  createInMemoryClaimsWorkspaceRepository,
  getClaimWorkspaceReadModel
} from "@/server/claims-workspace/service";

const actor: AuthenticatedUser = {
  duties: { all: [], direct: [], roleDefaults: [] },
  email: "advisor@example.com",
  id: "advisor-1",
  isActive: true,
  name: "Eli Manager",
  roles: ["Service Advisor"]
};

describe("claims workspace review", () => {
  it("waits for workflow state before offering an executable next action", () => {
    const html = renderToStaticMarkup(<ClaimRepairWorkflow claimId="claim-demo-1" />);
    expect(html).toContain("Next Action");
    expect(html).toContain("Checking claim workflow");
    expect(html).not.toContain("Adoption review");
    expect(html).not.toContain("Review workflow");
  });
  it("lands on the claim, one primary action, and files, with detailed tools available", async () => {
    const model = await getClaimWorkspaceReadModel(actor, "claim-demo-1", {
      repository: createInMemoryClaimsWorkspaceRepository()
    });
    const html = renderToStaticMarkup(<ClaimsWorkspaceReview model={model} />);

    expect(html).toContain("Back to Claim Desk");
    expect(html).toContain("Claim # " + model.claim.claimNumber);
    expect(html.match(/<h2>Next Action<\/h2>/g)).toHaveLength(1);
    expect(html).toContain("Get communication permission");
    expect(html).toContain('aria-controls="claim-documents"');
    expect(html).toMatch(/<details id="claim-documents"[^>]*><summary>Files /);
    expect(html).not.toMatch(/<details id="claim-documents"[^>]*\sopen(?:=|\s|>)/);
    expect(html).toContain("Add files");
    expect(html).toContain("Add photos");
    expect(html).toContain("Claim details");
    expect(html).toContain("Requirements");
    expect(html).toContain("Handoff Readiness");
    expect(html).toContain(">Carrier</button>");
    expect(html).toContain(">Estimate</button>");
    expect(html).toContain(">Payments</button>");
    expect(html).toContain(">Activity</button>");
    expect(html.indexOf('id="claim-documents"')).toBeLessThan(html.indexOf('id="claim-snapshot"'));
    for (const duplicate of ["Current claim", "Current blocker", "Integration review", "Save claim", "Claim communication permission needed"]) {
      expect(html).not.toContain(duplicate);
    }
  });

  it("opens a scoped detail editor with the save inside the form", async () => {
    const model = await getClaimWorkspaceReadModel(actor, "claim-demo-1", {
      repository: createInMemoryClaimsWorkspaceRepository()
    });
    const html = renderToStaticMarkup(<ClaimsWorkspaceReview model={model} requestedTool="snapshot" />);
    expect(html).toMatch(/<details id="claim-snapshot"[^>]+open=""/);
    expect(html).toMatch(/<form[^>]*>.*type="submit">Save changes<\/button>.*<\/form>/s);
  });

  it("shows a staff name instead of the internal owner id", async () => {
    const model = await getClaimWorkspaceReadModel(actor, "claim-demo-1", {
      repository: createInMemoryClaimsWorkspaceRepository()
    });
    const html = renderToStaticMarkup(<ClaimsWorkspaceReview model={model} />);

    expect(html).toContain("Eli Manager");
    expect(html).not.toContain("advisor-1");
  });

  it("keeps uploaded estimates reviewable without treating proposals as approved", async () => {
    const repository = createInMemoryClaimsWorkspaceRepository();
    const model = await attachClaimEvidence(actor, "claim-demo-1", {
      category: "ESTIMATE",
      documentLibraryId: "doc-state-farm-estimate",
      fileName: "state-farm-estimate.pdf",
      notes: "State Farm estimate total approved repairs $5,344.16.",
      relationshipTargets: ["CLAIM", "REPAIR_ORDER"],
      status: "RECEIVED",
      title: "State Farm approved repair estimate"
    }, { repository });
    const html = renderToStaticMarkup(<ClaimsWorkspaceReview model={{ ...model, documentStorageReady: true }} />);

    expect(html).toContain(">Estimate</button>");
    expect(html).toContain("<summary>Files ");
    expect(html).toContain("Add files");
    expect(html).toContain('multiple=""');
    expect(model.estimateReview.proposedAmountCents).toBe(534416);
    expect(model.estimateReview.approvedAmountCents).toBeNull();
    expect(html).toContain("View document");
    expect(html).toContain(">View summary</button>");
    expect(html).toContain("state-farm-estimate.pdf");
  });

  it("keeps original file links available for document-backed evidence", async () => {
    const repository = createInMemoryClaimsWorkspaceRepository();
    const model = await attachClaimEvidence(actor, "claim-demo-1", {
      category: "ESTIMATE",
      documentLibraryId: "doc-state-farm-estimate",
      fileName: "state-farm-estimate.pdf",
      notes: "State Farm estimate total approved repairs $5,344.16.",
      relationshipTargets: ["CLAIM", "REPAIR_ORDER"],
      status: "RECEIVED",
      title: "State Farm approved repair estimate"
    }, { repository });
    const html = renderToStaticMarkup(<ClaimsWorkspaceReview model={{ ...model, documentStorageReady: false }} />);

    expect(html).toContain("View document");
    expect(html).toContain(`/api/claims-workspace/claims/${model.claim.id}/evidence/`);
  });

  it("shows stored claim photos as reviewable thumbnails and keeps non-image documents in the file list", async () => {
    const repository = createInMemoryClaimsWorkspaceRepository();
    await attachClaimEvidence(actor, "claim-demo-1", {
      category: "VIN_PHOTO", documentLibraryId: "doc-vin", fileName: "vin.jpg", title: "VIN photo",
    }, { repository });
    await attachClaimEvidence(actor, "claim-demo-1", {
      category: "GENERAL_DOCUMENT", documentLibraryId: "doc-picture", fileName: "support.png", title: "Support photo",
    }, { repository });
    const model = await attachClaimEvidence(actor, "claim-demo-1", {
      category: "GENERAL_DOCUMENT", documentLibraryId: "doc-pdf", fileName: "carrier.pdf", title: "Carrier PDF",
    }, { repository });
    const html = renderToStaticMarkup(<ClaimsWorkspaceReview model={model} />);
    expect(html).toContain('aria-label="Saved claim photos"');
    expect(html).toContain('aria-label="Review photo: vin.jpg"');
    expect(html).toContain('aria-label="Review photo: support.png"');
    expect(html).not.toContain('aria-label="Review photo: carrier.pdf"');
    expect(html).toContain("View document");
    const vin = model.evidence.find(item => item.fileName === "vin.jpg");
    expect(html).toContain(`src="/api/claims-workspace/claims/claim-demo-1/evidence/${vin?.id}/content"`);
  });

  it("opens exactly the requested claim tool from the staff queue", async () => {
    const model = await getClaimWorkspaceReadModel(actor, "claim-demo-1", { repository: createInMemoryClaimsWorkspaceRepository() });
    const authorization = renderToStaticMarkup(<ClaimsWorkspaceReview model={model} requestedTool="repair-authorization" />);
    expect(authorization).toContain("Attach signed repair authorization");
    expect(authorization).toContain('name="category" value="AUTHORIZATION"');
    expect(authorization).not.toContain('aria-label="Claim customer authorization"');
    const carrier = renderToStaticMarkup(<ClaimsWorkspaceReview model={model} requestedTool="carrier" />);
    expect(carrier).toContain("Save carrier details");
    expect(carrier).toContain('name="claimNumber"');
    const photo = renderToStaticMarkup(<ClaimsWorkspaceReview model={model} requestedTool="vin-photo" />);
    expect(photo).toContain('aria-label="VIN photos"');
    const closed = renderToStaticMarkup(<ClaimsWorkspaceReview model={{ ...model, claim: {...model.claim, status: "CLOSED" } }} requestedTool="repair-authorization" />);
    expect(closed).not.toContain("Attach signed repair authorization");
  });

  it("opens the associated repair task from a ready claim handoff", async () => {
    const repository = createInMemoryClaimsWorkspaceRepository([]);
    const created = await createInsuranceClaim(actor, {
      carrierName: "Progressive",
      claimNumber: "MN-70002",
      customerName: "Ready Customer",
      description: "Left front damage.",
      ownerUserId: "advisor-1",
      vehicleMake: "Nissan",
      vehicleModel: "Rogue",
      vehicleVin: "VIN-READY-002",
      vehicleYear: "2020"
    }, { repository });

    for (const [category, title] of [
      ["AUTHORIZATION", "Signed customer authorization"],
      ["DAMAGE_PHOTO", "Damage photo set"],
      ["VIN_PHOTO", "VIN photo"],
      ["ODOMETER_PHOTO", "Odometer photo"],
      ["INSURANCE_CARD", "Insurance card"],
      ["CLAIM_IDENTITY", "Claim number"]
    ] as const) {
      await attachClaimEvidence(actor, created.readModel.claim.id, {
        category,
        relationshipTargets: ["CLAIM", "CUSTOMER", "VEHICLE"],
        status: "RECEIVED",
        title
      }, { repository });
    }

    const model = await getClaimWorkspaceReadModel(actor, created.readModel.claim.id, { repository });
    const createHtml = renderToStaticMarkup(<ClaimsWorkspaceReview model={model} />);
    expect(createHtml).toContain("Get communication permission");
    expect(createHtml).not.toContain("Execute Next Tasks");
    expect(createHtml).not.toContain("Open associated task");

    const html = renderToStaticMarkup(
      <ClaimsWorkspaceReview model={{
        ...model,
        associatedRepairTask: {
          href: "/tasks/task-repair-start",
          id: "task-repair-start",
          status: "IN_PROGRESS",
          title: "Start approved repairs for Ready Customer"
        }
      }} />
    );

    expect(html).toContain("View assigned task");
    expect(html).toContain('href="/tasks/task-repair-start?claimId=');
    expect(html).toContain("returnTo=");
    expect(html.match(/<h2>Next Action<\/h2>/g)).toHaveLength(1);
    expect(html).not.toContain("Create repair planning task");
  });

  it("opens in safe mode when claim details are temporarily limited", () => {
    const html = renderToStaticMarkup(
      <ClaimsWorkspaceReview loadError="Claim data could not be loaded. The workspace opened in safe mode." />
    );

    expect(html).toContain("Claim details are temporarily unavailable");
    expect(html).toContain("Retry from Claim Desk");
    expect(html).not.toContain("Execute Next Tasks");
  });
});
