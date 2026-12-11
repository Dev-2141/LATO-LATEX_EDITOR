"use server";

import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { allowAttempt } from "@/lib/security/rate-limit";

const word = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^\p{L}[\p{L}'’-]*$/u);
const SPELL_LANGUAGES = ["en-US", "en-GB", "es", "nl", "off"] as const;

/** The signed-in person's own dictionary. */
export async function myWords(): Promise<string[]> {
  const { supabase } = await requireUser();
  const { data } = await supabase.from("user_words").select("word").order("word").limit(5000);
  return (data ?? []).map((r) => r.word as string);
}

export async function addWord(input: string): Promise<{ ok: boolean; error?: string }> {
  const parsed = word.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That doesn't look like a single word." };
  const { supabase, user } = await requireUser();
  if (!(await allowAttempt([{ key: `words:user:${user.id}`, max: 120, windowSeconds: 600 }]))) {
    return { ok: false, error: "You're adding words very quickly. Try again in a few minutes." };
  }
  const { error } = await supabase.from("user_words").insert({ word: parsed.data });
  if (error && error.code !== "23505") {
    return { ok: false, error: error.code === "23514" && /full/.test(error.message) ? error.message : "Couldn't add the word." };
  }
  return { ok: true };
}

export async function removeWord(input: string): Promise<{ ok: boolean }> {
  const parsed = word.safeParse(input);
  if (!parsed.success) return { ok: false };
  const { supabase } = await requireUser();
  const { error } = await supabase.from("user_words").delete().eq("word", parsed.data);
  return { ok: !error };
}

/** The project's spelling language. Only the owner can change it (Row Level Security). */
export async function setSpellLanguage(input: { projectId: string; lang: string }): Promise<{ ok: boolean }> {
  const parsed = z.object({ projectId: z.uuid(), lang: z.enum(SPELL_LANGUAGES) }).safeParse(input);
  if (!parsed.success) return { ok: false };
  const { supabase } = await requireUser();
  const { data } = await supabase
    .from("projects")
    .update({ spell_language: parsed.data.lang })
    .eq("id", parsed.data.projectId)
    .select("id")
    .maybeSingle();
  return { ok: Boolean(data) };
}
