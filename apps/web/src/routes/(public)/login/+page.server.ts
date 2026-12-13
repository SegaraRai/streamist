import { redirect } from "@sveltejs/kit";

import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ fetch, url }) => {
  const response = await fetch("/api/session");
  const returnTo = url.searchParams.get("returnTo");
  if (response.ok) {
    redirect(303, returnTo?.startsWith("/") ? returnTo : "/");
  }
  return {};
};
