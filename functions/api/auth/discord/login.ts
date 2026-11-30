import {
  createOAuthStateCookie,
  isDiscordOAuthConfigured,
  isHttpsRequest,
} from "../../_lib/discordAuth.ts";
import { jsonResponse, type PagesEnv } from "../../_lib/upstream.ts";

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  if (!isDiscordOAuthConfigured(env)) {
    return jsonResponse({ error: "Discord OAuth2 is not configured on the server." }, 503);
  }

  const origin = new URL(request.url).origin;
  const redirectUri = `${origin}/api/auth/discord/callback`;
  const stateBytes = crypto.getRandomValues(new Uint8Array(16));
  const state = [...stateBytes].map((b) => b.toString(16).padStart(2, "0")).join("");

  const scopes = env.DISCORD_ALLOWED_GUILD_ID?.trim() ? "identify guilds" : "identify";
  const authUrl = new URL("https://discord.com/oauth2/authorize");
  authUrl.searchParams.set("client_id", env.DISCORD_CLIENT_ID!.trim());
  authUrl.searchParams.set("redirect_uri", redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", scopes);
  authUrl.searchParams.set("state", state);

  return new Response(null, {
    status: 302,
    headers: {
      Location: authUrl.toString(),
      "Set-Cookie": createOAuthStateCookie(state, isHttpsRequest(request)),
      "Cache-Control": "no-store",
    },
  });
};
