import type { CookieOptionsWithName } from "@supabase/ssr";

/**
 * LATO only talks to Supabase from the server, so session cookies can be
 * HttpOnly: page scripts (and any injected script) can never read the tokens.
 */
export const sessionCookieOptions: CookieOptionsWithName = {
  name: "lato-auth",
  path: "/",
  sameSite: "lax",
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
};
