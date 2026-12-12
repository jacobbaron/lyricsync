// Parse a lyric sheet as people actually write it into structured lines.
//
// Sheets arrive in many shapes: "[chorus]" or "Chorus" headers, chord lines
// above lyrics ("D.   G"), singer tags ("Syd:", "Both:"), backing vocals in
// parentheses, stage notes ("(4 measures)", "Guitar solo (4 rounds)"). The raw
// text is always stored verbatim; this parser derives:
//   lines     — [{section, text, singer, backing, chords}] for display/captions
//   sungText  — plain sung lines, one per line, for the lyric aligner

export interface LyricLine {
  section: string | null;
  text: string;
  singer: string | null;
  backing: boolean;
  chords: string | null;
}

const SECTION_WORDS =
  "intro|verse|pre-?chorus|chorus|post-?chorus|bridge|breakdown|outro|hook|refrain|instrumental|interlude|solo|tag|vamp";
const BRACKET_HEADER = /^\s*\[([^\]]+)\]\s*$/;
const WORD_HEADER = new RegExp(`^\\s*((?:${SECTION_WORDS})(?:\\s*\\d+)?)\\s*:?\\s*$`, "i");
const CHORD_TOKEN =
  /^(\|:?|:?\||[A-G](?:#|b)?(?:maj|min|m|dim|aug|sus)?\d*(?:\/[A-G](?:#|b)?)?\.?|E?min\.?|N\.C\.)$/;
const SINGER_PREFIX = /^\s*(jacob|syd|sydney|both|all)\s*:\s*/i;
// Whole-line notes that aren't sung.
const STAGE_NOTE =
  /^\s*(\(.*\)|tempo\s*:.*|.*\b(?:solo|measures?|rounds?|bars?)\b.*\(.*|guitar solo.*|\(?\d+\s*(?:measures?|bars?)\)?)\s*$/i;

function isChordLine(line: string): boolean {
  const tokens = line.trim().split(/\s+/).filter(Boolean);
  return tokens.length > 0 && tokens.every((t) => CHORD_TOKEN.test(t));
}

function normalizeSection(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ").replace(/^pre ?chorus/, "prechorus");
}

export function parseLyricSheet(raw: string): { lines: LyricLine[]; sungText: string } {
  const lines: LyricLine[] = [];
  let section: string | null = null;
  let pendingChords: string | null = null;
  let singer: string | null = null as string | null;

  const rows = raw.replace(/\r\n?/g, "\n").split("\n");
  for (const row of rows) {
    const trimmed = row.trim();
    if (!trimmed) {
      pendingChords = null;
      continue;
    }

    const bracket = trimmed.match(BRACKET_HEADER);
    const word = trimmed.match(WORD_HEADER);
    if (bracket || word) {
      section = normalizeSection((bracket ?? word)![1]);
      pendingChords = null;
      singer = null;
      continue;
    }
    if (isChordLine(trimmed)) {
      pendingChords = trimmed.replace(/\s+/g, " ");
      continue;
    }

    let text = trimmed;
    // A bare singer tag on its own line ("Syd:") sets the singer for what follows.
    const bareSinger = text.match(/^(jacob|syd|sydney|both|all)\s*:?\s*$/i);
    if (bareSinger) {
      singer = bareSinger[1].toLowerCase();
      continue;
    }
    let lineSinger: string | null = singer;
    // Inside a part-tagged song a missing colon still marks a singer change
    // ("Jacob But someday"), as long as a capitalised lyric follows.
    const loosePrefix = singer ? text.match(/^(Jacob|Syd|Sydney|Both)\s+(?=[A-Z])/) : null;
    if (loosePrefix) {
      lineSinger = loosePrefix[1].toLowerCase();
      singer = lineSinger;
      text = text.slice(loosePrefix[0].length).trim();
    }
    const prefix = text.match(SINGER_PREFIX);
    if (prefix) {
      lineSinger = prefix[1].toLowerCase();
      singer = lineSinger;
      text = text.slice(prefix[0].length).trim();
      if (!text) continue;
    }

    if (STAGE_NOTE.test(text) && !/^\(.*\)$/.test(text)) {
      continue; // e.g. "Tempo: 105", "Guitar solo (4 rounds) ("
    }

    const fullyParenthesized = /^\(.*\)$/.test(text);
    const isNoteOnly =
      fullyParenthesized && /\b(measures?|bars?|instrumental|vamp|key|solo|rounds?)\b/i.test(text);
    if (isNoteOnly) continue;

    lines.push({
      section,
      text,
      singer: lineSinger === "sydney" ? "syd" : lineSinger,
      backing: fullyParenthesized,
      chords: pendingChords,
    });
    pendingChords = null;
  }

  const sungText = lines
    .filter((l) => !l.backing)
    .map((l) => l.text.replace(/\([^)]*\)/g, "").replace(/\s+/g, " ").trim())
    .filter((t) => t.length > 0)
    .join("\n");

  return { lines, sungText };
}
