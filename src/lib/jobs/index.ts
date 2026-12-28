// Jobs: fixed-price work a brand orders, paid by checkout, done by a Vybd operator (or, later, through vybd-work).
// Other modules import from "@/lib/jobs" only.
export { JOB_TRANSITIONS, JOB_TYPES, canTransition, jobType } from "./registry";
export {
  approveJob,
  awaitingPayment,
  checkoutUrlFor,
  payWithTestCheckout,
  cancelJob,
  getJob,
  listJobs,
  markJobPaid,
  opsAct,
  opsJob,
  opsQueue,
  quoteJob,
  reviewJob,
  type JobView,
} from "./service";
export { devCheckoutAllowed, stripe, stripeConfigured } from "./stripe";
