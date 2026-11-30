import { timingSafeEqualStr } from "../../../../shared/discord.ts";
import type { DiscordUser } from "../../../../shared/types.ts";
import {
  OAUTH_STATE_COOKIE_NAME,
  clearOAuthStateCookie,
  createSessionCookie,
  isDiscordOAuthConfigured,
  isHttpsRequest,
  readCookie,
} from "../../_lib/discordAuth.ts";
import type { PagesEnv } from "../../_lib/upstream.ts";

interface DiscordTokenResponse {
  access_token?: string;
  token_type?: string;
}

interface DiscordUserApi {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

interface DiscordGuildApi {
  id: string;
}

function redirectWithError(origin: string, code: string, secure: boolean): Response {
  const headers = new Headers({
    Location: `${origin}/?auth_error=${encodeURIComponent(code)}`,
    "Cache-Control": "no-store",
  });
  headers.append("Set-Cookie", clearOAuthStateCookie(secure));
  return new Response(null, { status: 302, headers });
}

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  const url = new URL(request.url);
  const origin = url.origin;
  const secure = isHttpsRequest(request);

  if (!isDiscordOAuthConfigured(env)) {
    return redirectWithError(origin, "not_configured", secure);
  }

  const code = url.searchParams.get("code")?.trim();
  const state = url.searchParams.get("state")?.trim();
  const expectedState = readCookie(request, OAUTH_STATE_COOKIE_NAME);

  if (!code || !state || !expectedState || !timingSafeEqualStr(state, expectedState)) {
    return redirectWithError(origin, "invalid_state", secure);
  }

  const redirectUri = `${origin}/api/auth/discord/callback`;
  const tokenBody = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID!.trim(),
    client_secret: env.DISCORD_CLIENT_SECRET!.trim(),
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri,
  });

  let tokenData: DiscordTokenResponse;
  try {
    const tokenRes = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: tokenBody.toString(),
    });
    if (!tokenRes.ok) {
      return redirectWithError(origin, "token_exchange_failed", secure);
    }
    tokenData = (await tokenRes.json()) as DiscordTokenResponse;
  } catch {
    return redirectWithError(origin, "token_exchange_failed", secure);
  }

  if (!tokenData.access_token) {
    return redirectWithError(origin, "token_exchange_failed", secure);
  }

  const authHeader = { Authorization: `Bearer ${tokenData.access_token}` };

  // Fetch Discord user profile
  let apiUser: DiscordUserApi;
  try {
    const userRes = await fetch("https://discord.com/api/users/@me", { headers: authHeader });
    if (!userRes.ok) {
      return redirectWithError(origin, "profile_fetch_failed", secure);
    }
    apiUser = (await userRes.json()) as DiscordUserApi;
  } catch {
    return redirectWithError(origin, "profile_fetch_failed", secure);
  }

  // Optional guild membership gate
  const requiredGuildId = env.DISCORD_ALLOWED_GUILD_ID?.trim();
  if (requiredGuildId) {
    try {
      const guildsRes = await fetch("https://discord.com/api/users/@me/guilds", {
        headers: authHeader,
      });
      if (!guildsRes.ok) {
        return redirectWithError(origin, "guild_check_failed", secure);
      }
      const guilds = (await guildsRes.json()) as DiscordGuildApi[];
      if (!Array.isArray(guilds) || !guilds.some((g) => g.id === requiredGuildId)) {
        return redirectWithError(origin, "guild_not_member", secure);
      }
    } catch {
      return redirectWithError(origin, "guild_check_failed", secure);
    }
  }

  const avatarUrl = apiUser.avatar
    ? `https://cdn.discordapp.com/avatars/${apiUser.id}/${apiUser.avatar}.png?size=64`
    : null;

  const user: DiscordUser = {
    id: apiUser.id,
    username: apiUser.username,
    globalName: apiUser.global_name ?? null,
    avatarUrl,
  };

  const sessionCookie = await createSessionCookie(
    user,
    env.DISCORD_SESSION_SECRET!.trim(),
    secure,
  );
  const headers = new Headers({
    Location: `${origin}/`,
    "Cache-Control": "no-store",
  });
  headers.append("Set-Cookie", sessionCookie);
  headers.append("Set-Cookie", clearOAuthStateCookie(secure));
  return new Response(null, { status: 302, headers });
};
