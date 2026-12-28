// Jobs: fixed-price work a brand orders, paid by checkout, done by a Vybd operator (or, later, through vybd-work).
// Other modules import from "@/lib/jobs" only.
export { JOB_TRANSITIONS, JOB_TYPES, canTransition, describeJob, jobType } from "./registry";
export {
  WORK_PREFIX,
  applyWorkEvent,
  decideInWork,
  eventEffect,
  findTemplate,
  isWorkType,
  postNow,
  postPendingWork,
  pricingWords,
  quoteWork,
  reviewWorkTask,
  upfrontCents,
  workFor,
} from "./ecosystem";
export {
  approveJob,
  awaitingPayment,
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
export { devCheckoutAllowed, stripe, stripeConfigured } from "./stripe";
