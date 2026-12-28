/** Words for a job's state on the brand's pages. */
export function jobStatusLabel(j: { status: string; awaitingPayment: boolean }) {
  if (j.awaitingPayment) return "Approved, waiting for payment";
  return (
    {
      draft: "Draft",
      quoted: "Quoted",
      approved: "Paid",
      in_progress: "In progress",
      delivered: "Delivered: waiting for your review",
      accepted: "Done",
      cancelled: "Cancelled",
      failed: "Stopped",
    }[j.status] ?? j.status
  );
}

export const money = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: cents % 100 ? 2 : 0 })}`;
