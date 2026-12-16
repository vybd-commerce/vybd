// M1 identity and tenancy. Other modules import from "@/lib/identity" only (rule 1).
export * from "./oauth";
export * from "./scopes";
export { createBrand, listBrands } from "./brands";
// Web sign-in helpers live at "@/lib/session": they load Auth.js and Next.js, which the worker and
// library code must not import.
export { can, canSee, roleCan } from "./permissions";
