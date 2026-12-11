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
