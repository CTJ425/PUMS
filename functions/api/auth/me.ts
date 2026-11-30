import type { DiscordAuthStatus } from "../../../shared/types.ts";
import { getDiscordSession, isDiscordOAuthConfigured } from "../_lib/discordAuth.ts";
import { jsonResponse, type PagesEnv } from "../_lib/upstream.ts";

export const onRequestGet: PagesFunction<PagesEnv> = async ({ request, env }) => {
  const configured = isDiscordOAuthConfigured(env);
  if (!configured) {
    const body: DiscordAuthStatus = {
      configured: false,
      authenticated: false,
      user: null,
      guildRestricted: false,
    };
    return jsonResponse(body, 200);
  }

  const session = await getDiscordSession(request, env);
  const body: DiscordAuthStatus = {
    configured: true,
    authenticated: Boolean(session),
    user: session?.user ?? null,
    guildRestricted: Boolean(env.DISCORD_ALLOWED_GUILD_ID?.trim()),
  };
  return jsonResponse(body, 200);
};
