import { handleMarketProxy, type PagesEnv } from "../_lib/upstream.ts";

export const onRequest: PagesFunction<PagesEnv> = async (context) => {
  const raw = context.params.path;
  const subPath = Array.isArray(raw) ? raw.join("/") : raw ?? "";
  return handleMarketProxy(subPath, context.request, context.env, context);
};
