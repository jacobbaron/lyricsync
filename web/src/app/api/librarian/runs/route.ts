import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveAuth } from "@/lib/auth/resolve";
import { loadLibrary } from "@/lib/librarian/context";
import { TAG_KINDS, loadTags, resolveTagPath } from "@/lib/librarian/tags";
import { withUsage } from "@/lib/usage/log";

export const runtime = "nodejs";

// The librarian is a Claude agent (a daily scheduled task), not code here.
// These routes only store what it proposes and what a person decides.

// ── GET /api/librarian/runs ─────────────────────────────────────────────────
// Recent runs, newest first. ?status=open for ones still waiting on review.
async function handleGET(request: Request) {
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const status = new URL(request.url).searchParams.get("status");
  let q = auth.supabase
    .from("librarian_runs")
    .select("id, library_id, clip_ids, digest, model, status, created_at, reviewed_at")
    .order("created_at", { ascending: false })
    .limit(20);
  if (status) q = q.eq("status", status);
  const { data, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ runs: data ?? [] });
}

// ── POST /api/librarian/runs ────────────────────────────────────────────────
// Record one librarian pass: the clips it covered, the digest it posted, and
// its tags + song links.
//
// The librarian's calls apply by default (Jacob, 2026-12-13: "if I don't
// respond, go with what you think; I just want to be aware and able to
// comment"). So by default a tag is stored status 'approved', source 'agent',
// reviewed_by null (= live but not yet seen by a person), new taxonomy
// segments are created 'active', and song links 'confirmed' with
// created_by 'librarian'. Per item, `propose: true` keeps it 'proposed'
// instead: for guesses the agent wants a person to settle (a new song, a
// low-confidence call). The run stays 'open' until a person reviews it.
// Covered clips get librarian_reviewed_at so tomorrow's queue skips them.
const TagProposal = z.object({
  clip_id: z.string().uuid(),
  tag: z.string().trim().min(1).max(300), // path, e.g. "Studio build / Acoustic panels / Hanging"
  kind: z.enum(TAG_KINDS).optional(), // for newly created segments
  definition: z.string().max(1000).optional(), // for a newly created leaf
  start_s: z.number().min(0).nullable().optional(),
  end_s: z.number().min(0).nullable().optional(),
  note: z.string().max(1000).optional(),
  confidence: z.number().min(0).max(1).optional(),
  evidence: z.string().max(2000).optional(),
  propose: z.boolean().optional(),
});
const SongProposal = z.object({
  clip_id: z.string().uuid(),
  song_id: z.string().uuid(),
  method: z.enum(["lyrics", "audio_sync", "stem_match", "melody", "mention", "session", "human"]),
  confidence: z.number().min(0).max(1).optional(),
  evidence: z.string().max(2000).optional(),
  start_s: z.number().min(0).nullable().optional(),
  end_s: z.number().min(0).nullable().optional(),
  propose: z.boolean().optional(),
});
// A rewrite of a clip's description (clips.visual_description). Gemini writes
// the first one; the librarian corrects it with what it knows from tagging
// (names, songs, what's really going on, no transcript hallucinations). A
// description a person wrote is never overwritten.
const DescriptionRewrite = z.object({
  clip_id: z.string().uuid(),
  description: z.string().trim().min(1).max(1000),
  reason: z.string().max(1000).optional(),
});
const Body = z.object({
  library_id: z.string().uuid().optional(),
  clip_ids: z.array(z.string().uuid()).max(500),
  digest: z.string().max(20000).optional(),
  model: z.string().max(100).optional(),
  tokens_in: z.number().int().nonnegative().optional(),
  tokens_out: z.number().int().nonnegative().optional(),
  cost_usd: z.number().nonnegative().optional(),
  tags: z.array(TagProposal).max(2000).default([]),
  songs: z.array(SongProposal).max(500).default([]),
  descriptions: z.array(DescriptionRewrite).max(500).default([]),
  dry_run: z.boolean().optional(),
});

async function handlePOST(request: Request) {
  const parsed = Body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid request body", issues: parsed.error.issues }, { status: 400 });
  }
  const auth = await resolveAuth(request);
  if (!auth) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { supabase } = auth;
  const b = parsed.data;

  try {
    const library = await loadLibrary(supabase, b.library_id);
    if (!library) return NextResponse.json({ error: "No library" }, { status: 404 });

    // Every referenced clip must be visible to the caller and in this library.
    const allClips = [...new Set([...b.clip_ids, ...b.tags.map((t) => t.clip_id), ...b.songs.map((s) => s.clip_id), ...b.descriptions.map((d) => d.clip_id)])];
    if (allClips.length) {
      const { data: found, error } = await supabase.from("clips").select("id, library_id").in("id", allClips);
      if (error) throw new Error(error.message);
      const ok = new Set((found ?? []).filter((c) => c.library_id === library.id).map((c) => c.id));
      const missing = allClips.filter((id) => !ok.has(id));
      if (missing.length) return NextResponse.json({ error: "Unknown clips", clip_ids: missing }, { status: 400 });
    }
    if (b.dry_run) {
      return NextResponse.json({
        dry_run: true,
        clips: allClips.length,
        tags: b.tags.length,
        songs: b.songs.length,
        descriptions: b.descriptions.length,
      });
    }

    const { data: run, error: runErr } = await supabase
      .from("librarian_runs")
      .insert({
        library_id: library.id,
        clip_ids: b.clip_ids,
        digest: b.digest ?? null,
        model: b.model ?? null,
        tokens_in: b.tokens_in ?? null,
        tokens_out: b.tokens_out ?? null,
        cost_usd: b.cost_usd ?? null,
        status: "open",
        created_by: "librarian",
      })
      .select("id")
      .single();
    if (runErr) throw new Error(runErr.message);

    const tags = await loadTags(supabase, library.id);
    const newTags: string[] = [];
    const rows = [];
    for (const p of b.tags) {
      const { tag, created } = await resolveTagPath(supabase, library.id, tags, p.tag, {
        kind: p.kind,
        definition: p.definition,
        createdBy: "librarian",
        status: p.propose ? "proposed" : "active",
      });
      if (created) newTags.push(p.tag);
      rows.push({
        clip_id: p.clip_id,
        tag_id: tag.id,
        start_s: p.start_s ?? null,
        end_s: p.end_s ?? null,
        note: p.note ?? null,
        status: p.propose ? "proposed" : "approved",
        source: "agent",
        confidence: p.confidence ?? null,
        evidence: p.evidence ?? null,
        run_id: run.id,
        created_by: "librarian",
      });
    }
    // Whole-clip tags already on the clip (any status) are left alone, so a
    // re-run never resurrects something a person rejected.
    let inserted = 0;
    let skipped = 0;
    if (rows.length) {
      const { data: existing } = await supabase
        .from("clip_tags")
        .select("clip_id, tag_id, start_s")
        .in("clip_id", [...new Set(rows.map((r) => r.clip_id))]);
      const have = new Set((existing ?? []).filter((e) => e.start_s == null).map((e) => `${e.clip_id}:${e.tag_id}`));
      // Also drop repeats within this batch (same clip, tag and start), which
      // would otherwise trip the unique index and fail the whole insert.
      const batch = new Set<string>();
      const fresh = rows.filter((r) => {
        const k = `${r.clip_id}:${r.tag_id}:${r.start_s ?? ""}`;
        if (batch.has(k)) return false;
        batch.add(k);
        return r.start_s != null || !have.has(`${r.clip_id}:${r.tag_id}`);
      });
      skipped = rows.length - fresh.length;
      if (fresh.length) {
        const { error } = await supabase.from("clip_tags").insert(fresh);
        if (error) throw new Error(error.message);
        inserted = fresh.length;
      }
    }

    let songsInserted = 0;
    if (b.songs.length) {
      const { data: existing } = await supabase
        .from("clip_songs")
        .select("clip_id, song_id, start_s")
        .in("clip_id", [...new Set(b.songs.map((s) => s.clip_id))]);
      const have = new Set((existing ?? []).filter((e) => e.start_s == null).map((e) => `${e.clip_id}:${e.song_id}`));
      const seenSongs = new Set<string>();
      const fresh = b.songs
        .filter((s) => {
          const k = `${s.clip_id}:${s.song_id}:${s.start_s ?? ""}`;
          if (seenSongs.has(k)) return false;
          seenSongs.add(k);
          return s.start_s != null || !have.has(`${s.clip_id}:${s.song_id}`);
        })
        .map((s) => ({
          clip_id: s.clip_id,
          song_id: s.song_id,
          start_s: s.start_s ?? null,
          end_s: s.end_s ?? null,
          method: s.method,
          confidence: s.confidence ?? null,
          evidence: s.evidence ?? null,
          status: s.propose ? "proposed" : "confirmed",
          created_by: "librarian",
          run_id: run.id,
        }));
      if (fresh.length) {
        const { error } = await supabase.from("clip_songs").insert(fresh);
        if (error) throw new Error(error.message);
        songsInserted = fresh.length;
      }
    }

    // Description rewrites: skip ones a person wrote, record before/after on
    // the run so a correction can be reviewed or reverted.
    const descriptionLog: { clip_id: string; before: string | null; after: string; reason: string | null }[] = [];
    const descriptionsSkipped: string[] = [];
    if (b.descriptions.length) {
      const ids = [...new Set(b.descriptions.map((d) => d.clip_id))];
      const { data: current, error } = await supabase
        .from("clips")
        .select("id, visual_description, visual_description_source")
        .in("id", ids);
      if (error) throw new Error(error.message);
      const byId = new Map((current ?? []).map((c) => [c.id, c]));
      for (const d of b.descriptions) {
        const c = byId.get(d.clip_id);
        if (c?.visual_description_source === "human") {
          descriptionsSkipped.push(d.clip_id);
          continue;
        }
        if (c?.visual_description === d.description) continue;
        const { error: upErr } = await supabase
          .from("clips")
          .update({ visual_description: d.description, visual_description_source: "librarian" })
          .eq("id", d.clip_id);
        if (upErr) throw new Error(upErr.message);
        descriptionLog.push({ clip_id: d.clip_id, before: c?.visual_description ?? null, after: d.description, reason: d.reason ?? null });
      }
      if (descriptionLog.length) {
        const { error: logErr } = await supabase.from("librarian_runs").update({ descriptions: descriptionLog }).eq("id", run.id);
        if (logErr) throw new Error(logErr.message);
      }
    }

    if (b.clip_ids.length) {
      const { error } = await supabase
        .from("clips")
        .update({ librarian_reviewed_at: new Date().toISOString() })
        .in("id", b.clip_ids);
      if (error) throw new Error(error.message);
    }

    return NextResponse.json(
      {
        run_id: run.id,
        tags_proposed: inserted,
        tags_skipped: skipped,
        new_tags: newTags,
        songs_proposed: songsInserted,
        descriptions_rewritten: descriptionLog.length,
        descriptions_skipped_human: descriptionsSkipped,
      },
      { status: 201 },
    );
  } catch (err) {
    return NextResponse.json({ error: (err as Error).message }, { status: 500 });
  }
}

export const GET = withUsage("/api/librarian/runs", "GET", handleGET);
export const POST = withUsage("/api/librarian/runs", "POST", handlePOST);
