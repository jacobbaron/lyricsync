export const dynamic = "force-dynamic";

import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { loadMulticamSong } from "@/lib/songs/multicam";
import { MulticamPlayer } from "./MulticamPlayer";

// Multicam song view: the song's master bounce plays, and every phone video of
// the chosen take plays in sync over it. Tap a phone to switch angle, or see
// them all in a grid. Data: lib/songs/multicam.ts.

export default async function AnglesPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ take?: string }>;
}) {
  const { id } = await params;
  const { take } = await searchParams;
  const supabase = await createClient();
  const song = await loadMulticamSong(supabase, id);
  if (!song) notFound();
  return <MulticamPlayer song={song} initialTake={take ?? null} />;
}
