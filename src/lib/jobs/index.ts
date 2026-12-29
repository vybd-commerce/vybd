// Jobs: fixed-price work a brand orders, paid by checkout, done by a Vybd operator (or, later, through vybd-work).
// Other modules import from "@/lib/jobs" only.
export { JOB_TRANSITIONS, JOB_TYPES } from "./registry";
export {
  applyWorkEvent,
  decideInWork,
  postNow,
  postPendingWork,
  pricingWords,
  quoteWork,
  reviewWorkTask,
  workFor,
} from "./ecosystem";
export {
  approveJob,
  checkoutUrlFor,
  payWithTestCheckout,
  cancelJob,
  getJob,
  listJobs,
  loadJob,
  markJobPaid,
  opsAct,
  opsJob,
  opsQueue,
  quoteJob,
  reviewJob,
  type JobView,
} from "./service";
export { devCheckoutAllowed, stripe } from "./stripe";
