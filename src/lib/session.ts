// M1's web session helpers, kept out of "@/lib/identity" so non-web code (the worker, library modules)
// never loads Auth.js or Next.js. Import from pages, routes and server actions only.
export { requirePrincipal, getPrincipal, type Principal } from "./identity/session";
