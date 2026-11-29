// Spend shapes shared by the server and the web page, with no Node imports.
export interface BillSummary {
  account: string;
  billId: string;
  date: string;
  net: number;
  tax: number;
  gross: number;
  currency: string;
}

export interface SpendMonth {
  month: string;
  net: number;
  tax: number;
  gross: number;
  bills: number;
}

export interface SpendReport {
  source: "live" | "sample";
  currency: string;
  generatedAt: string;
  months: SpendMonth[];
  /** The map's estimate of what the estate costs per month today. */
  runRate: number;
  /** Mean net of the last three finished months with bills. */
  recentAverage: number | null;
  /** Change of the last finished month against the one before, in percent. */
  lastChange: number | null;
  biggestBills: Array<{ account: string; billId: string; date: string; net: number }>;
  summary: string;
  notes: string[];
}
