export const financialInstitutions = {
  WELLS_FARGO: {
    name: "Wells Fargo",
    help: "https://www.wellsfargo.com/help/online-banking/activity-faqs/#how-can-i-download-my-account-history",
    helpLabel: "Wells Fargo download instructions",
    fileHint: "Download account activity for this account and date range. Use the matching statement for opening and ending balances."
  },
  CAPITAL_ONE: {
    name: "Capital One",
    help: "https://www.capitalone.com/learn-grow/business-resources/capital-one-business-and-quickbooks-integration/",
    helpLabel: "Capital One business transaction guidance",
    fileHint: "Download the activity for the whole account, not just one employee card. Use the matching statement to verify dates and signs."
  },
  OTHER: {
    name: "Other institution",
    help: null,
    helpLabel: null,
    fileHint: "Use an account-level transaction export and verify it against the matching statement."
  }
} as const;
export type FinancialInstitution = keyof typeof financialInstitutions;
