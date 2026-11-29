/**
 * Checking that a quote is really in the text it claims to come from: the ad,
 * or the person's profile brief. Every fact the AI reads from an ad, and
 * every judgment it makes about a job, carries a quote, and code checks it
 * here. A quote that isn't there means the AI made it up or misread, so what
 * it backs counts as unknown. Tying claims to checked quotes is the most
 * reliable guard against an AI inventing things about a job.
 *
 * Forgiving about what copying text changes, strict about the words:
 * - case, spacing and line breaks don't count;
 * - curly and straight quote marks, and the different dashes, are the same;
 * - "…" (or "...") skips text: each piece must be there, in order.
 *
 * Code only, no AI.
 */

/**
 * Text as compared, keeping its lines: lower case, one kind of quote mark and
 * dash, single spaces, and a run of space holding a line break as one "\n".
 */
export function normaliseLines(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B\u2032\u0060\u00B4]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033\u00AB\u00BB]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/[\u00A0\s]+/g, (run) => (/[\n\r\u2028\u2029]/.test(run) ? "\n" : " "))
    .trim();
}

/** Text as compared, on one line. The same length as `normaliseLines`, so places match. */
export const normaliseForQuote = (s: string): string => normaliseLines(s).replace(/\n/g, " ");

/** The fewest letters or digits a quote can have: "a" is in every ad, "Go" is a skill. */
const MIN_PIECE = 2;

export interface QuoteMatch {
  ok: boolean;
  /** Where the quote starts and ends in the normalised text (when ok), the same in `normaliseLines`. */
  start?: number;
  end?: number;
  /** Why it failed: "not in the text", "too short". */
  why?: string;
}

/** Finds a quote in a text, piece by piece when it skips text with "…". */
export function findQuote(text: string, quote: string): QuoteMatch {
  const hay = normaliseForQuote(text);
  const pieces = normaliseForQuote(quote)
    .split(/\s*(?:\u2026|\.\.\.)\s*/)
    .map((p) => p.replace(/^["']+|["']+$/g, "").trim())
    .filter(Boolean);
  if (!pieces.length || pieces.join("").replace(/[^\p{L}\p{N}]/gu, "").length < MIN_PIECE) return { ok: false, why: "too short" };
  let from = 0;
  let start: number | undefined;
  for (const piece of pieces) {
    const at = hay.indexOf(piece, from);
    if (at < 0) return { ok: false, why: "not in the text" };
    start ??= at;
    from = at + piece.length;
  }
  return { ok: true, start, end: from };
}

/** True when the quote is in the text. */
export const quoteIsIn = (text: string, quote: string): boolean => findQuote(text, quote).ok;
