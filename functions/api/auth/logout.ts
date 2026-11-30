import {
  clearSessionCookie,
  isHttpsRequest,
  verifySameOrigin,
} from "../_lib/discordAuth.ts";
import { jsonResponse, type PagesEnv } from "../_lib/upstream.ts";

export const onRequestPost: PagesFunction<PagesEnv> = async ({ request }) => {
  if (!verifySameOrigin(request)) {
    return jsonResponse({ error: "Invalid request origin" }, 403);
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Set-Cookie": clearSessionCookie(isHttpsRequest(request)),
    },
  });
};
