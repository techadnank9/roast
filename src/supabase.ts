import { createClient } from "@supabase/supabase-js";

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const supabase = url && key ? createClient(url, key) : null;

export type Fight = {
  id: string;
  created_at: string;
  source: "live" | "seed";
  project_name: string | null;
  project_url: string | null;
  pitch: string;
  roast: string;
  comeback: string | null;
  verdict: "survived" | "destroyed" | null;
  verdict_reason: string | null;
  fire: number;
  tomato: number;
  votes: number;
  image_url: string | null;
  icon_url: string | null;
  clip_url: string | null;
};

export async function callRoast(body: Record<string, unknown>): Promise<Fight> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.functions.invoke("roast", { body });
  if (error) {
    let message = "The roaster choked. Try again.";
    try {
      const parsed = await (error as { context?: Response }).context?.json();
      if (parsed?.error) message = parsed.error;
    } catch {
      // keep default
    }
    throw new Error(message);
  }
  if (data?.error) throw new Error(data.error);
  return data.fight as Fight;
}

export async function getVoiceToken(id: string): Promise<string> {
  if (!supabase) throw new Error("Supabase is not configured.");
  const { data, error } = await supabase.functions.invoke("roast", { body: { action: "voice", id } });
  if (error || !data?.token) throw new Error("Voice roaster is offline. Try again.");
  return data.token as string;
}
