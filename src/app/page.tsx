import { redirect } from "next/navigation";
import { listBrands } from "@/lib/identity";
import { requirePrincipal } from "@/lib/session";

/** Home: the person's first brand, or create one. */
export default async function Home() {
  const { userId } = await requirePrincipal("/");
  const brands = await listBrands(userId);
  redirect(brands.length ? `/brands/${brands[0].id}` : "/brands/new");
}
