export type ShadowPeriods = {
  revision: string;
  lockedThrough: string | null;
  currentId: string | null;
  history: {
    id: string; through: string; closedBy: string; closedAt: string; reviewReference: string; reviewedRevision: string | null;
    reopenedBy: string | null; reopenedAt: string | null; reopenReason: string | null;
  }[];
};
