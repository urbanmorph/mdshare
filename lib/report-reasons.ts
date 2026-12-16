// What a reader may report, shared by the report dialog and the server (lib/report.ts).

export const REPORT_REASONS = ["spam", "phishing", "malware", "illegal", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const NOTE_MAX = 500;

/** The dialog's label for each reason, in the order shown. */
export const REASON_LABELS: Record<ReportReason, string> = {
  spam: "Spam or advertising",
  phishing: "Phishing or a scam",
  malware: "Malware or a harmful download",
  illegal: "Illegal content",
  other: "Something else",
};
