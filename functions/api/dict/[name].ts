import { handleDictProxy, type PagesEnv } from "../_lib/upstream.ts";

export const onRequest: PagesFunction<PagesEnv> = async (context) => {
  const name = typeof context.params.name === "string" ? context.params.name : "";
  return handleDictProxy(name, context.request, context.env, context);
};
