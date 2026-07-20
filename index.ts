// odin-lang-overview — tools for consuming the Odin language overview document.
//
//   odin_lang_overview_toc      — return the table of contents
//   odin_lang_overview_section  — read a section by id (e.g. "9.2", "11", "5.1.1")
//   odin_lang_overview_find     — locate sections whose title/body match a JS regex
//
// The overview content is NOT shipped with this extension (copyright: it is
// fetched from the official site by each user for their own use). Build it with
// the `/odin-fetch-overview` command (or `node convert.js`), which writes
// overview.md and overview.index.json next to this file.
//
// overview.md and overview.index.json are resolved RELATIVE TO THIS FILE (the
// extension's own location via import.meta.url, symlink-collapsed), not the
// agent's cwd — so the tools work no matter where pi is launched from.
//
// Error policy:
//   - Fatal / human-fixable (docs missing, stale, or malformed): the tools
//     RETURN a result with `terminate: true` and a "stop, ask the user to run
//     /odin-fetch-overview" message — so the agent pauses instead of improvising
//     workarounds. (Throwing would set isError but still let the model react,
//     which is where "desperate gambits" come from.)
//   - Recoverable / model-fixable (unknown id, invalid regex, missing param):
//     thrown normally so the model can self-correct in its next turn.
//
// Load with:  pi -e .   (or symlink this directory into ~/.pi/agent/extensions/)
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const DOC_FILE = "overview.md";
const INDEX_FILE = "overview.index.json";

// Resolve the artifacts relative to this extension file. realpathSync collapses
// any symlink so a symlinked extension still finds the real overview.md.
const EXT_DIR = realpathSync(dirname(fileURLToPath(import.meta.url)));
const DOC_PATH = join(EXT_DIR, DOC_FILE);
const INDEX_PATH = join(EXT_DIR, INDEX_FILE);

interface Section {
  id: string;
  title: string;
  depth: number;
  startLine: number;
  endLine: number;
}

interface OverviewIndex {
  generatedAt: string;
  sourceFile: string;
  sourceMtime: number;
  lineCount: number;
  toc: { startLine: number; endLine: number };
  sections: Section[];
}

interface Cache {
  index: OverviewIndex;
  lines: string[];
  docMtime: number;
}

/** Uniform return shape for all three tools (keeps the inferred TDetails stable). */
interface TextResult {
  content: { type: "text"; text: string }[];
  details: Record<string, unknown>;
  terminate?: boolean;
}

// Single module-level cache: EXT_DIR is fixed at load time, and we reload only
// when overview.md's mtime changes (e.g. after `/odin-fetch-overview` re-runs).
let cache: Cache | null = null;

const SNIPPET_MAX = 120;

const TOC_PREAMBLE = [
  "Table of contents for the Odin language overview.",
  "",
  "To read a section, call `odin_lang_overview_section` with a section id from the list above",
  '(e.g. "9.2", "11", or "5.1.1"). You may issue several `odin_lang_overview_section` calls in',
  'the same turn. Fetching a parent id (e.g. "9") returns that entire chapter; fetching a leaf',
  'id (e.g. "9.2") returns just that subsection. Use `odin_lang_overview_find` to locate sections',
  "that mention a term anywhere in their body (it accepts a JS regex).",
].join("\n");

const FATAL_MESSAGE =
  "The Odin language overview is not available: overview.md and/or overview.index.json are " +
  "missing or stale next to this extension.\n\n" +
  "Stop, and ask the user to run `/odin-fetch-overview` (or `node convert.js` in the extension " +
  "directory) to fetch & build them, then continue. Do not attempt workarounds or alternative " +
  "ways to answer.";

/** Return lines [startLine, endLine] inclusive (1-indexed), joined with "\n". */
function sliceLines(lines: string[], startLine: number, endLine: number): string {
  return lines.slice(startLine - 1, endLine).join("\n");
}

/** Trim and cap a line for use as a match snippet. */
function snippetOf(line: string): string {
  const t = line.trim();
  return t.length > SNIPPET_MAX ? t.slice(0, SNIPPET_MAX) + "\u2026" : t;
}

/**
 * A fatal, human-fixable result: tells the model to stop and ask the user to
 * build the overview, and terminates the tool batch so the agent pauses (when
 * every result in the batch is terminating) instead of improvising.
 */
function fatalResult(): TextResult {
  return {
    content: [{ type: "text", text: FATAL_MESSAGE }],
    details: { fatal: true },
    terminate: true,
  };
}

/** Load the index + document afresh. Returns null if anything is missing/stale. */
function loadFresh(): Cache | null {
  if (!existsSync(INDEX_PATH) || !existsSync(DOC_PATH)) return null;
  let index: OverviewIndex;
  try {
    index = JSON.parse(readFileSync(INDEX_PATH, "utf8")) as OverviewIndex;
  } catch {
    return null;
  }
  if (!index || !Array.isArray(index.sections) || !index.toc) return null;
  const stat = statSync(DOC_PATH);
  // Guard against a stale index: if overview.md has been regenerated since the
  // index was built, line numbers no longer line up.
  if (index.sourceMtime && Math.abs(stat.mtimeMs - index.sourceMtime) > 1000) return null;
  const lines = readFileSync(DOC_PATH, "utf8").split("\n");
  return { index, lines, docMtime: stat.mtimeMs };
}

/** Return the cache (or null if the docs aren't usable), reloading on mtime change. */
function getCache(): Cache | null {
  if (!existsSync(DOC_PATH)) return null;
  const docMtime = statSync(DOC_PATH).mtimeMs;
  if (cache && cache.docMtime === docMtime) return cache;
  cache = loadFresh();
  return cache;
}

export default function odinLangOverviewExtension(pi: ExtensionAPI) {
  // -- /odin-fetch-overview command ------------------------------------------
  // Fetches the overview from the official site and builds overview.md +
  // overview.index.json next to this extension. Uses a dynamic import so
  // cheerio/turndown are only loaded when the command actually runs.
  pi.registerCommand("odin-fetch-overview", {
    description:
      "Fetch the Odin language overview from odin-lang.org and build overview.md + " +
      "overview.index.json (required before the odin_lang_overview_* tools work). " +
      "Optional arg: a URL or local HTML file path.",
    handler: async (args, ctx) => {
      const target = (args ?? "").trim() || undefined;
      ctx.ui.notify("odin-fetch-overview: fetching & converting…", "info");
      try {
        const { convert } = await import("./convert.js");
        const res = await convert(target, DOC_PATH);
        cache = null; // invalidate so the tools reload the freshly built files
        const msg =
          `The Odin language overview has been built. ` +
          "The odin_lang_overview_* tools are now usable; proceed with the user's request.";
        ctx.ui.notify(
          `odin-fetch-overview: built ${res.mdFile} + ${res.indexFile} ` +
            `(${res.sections} sections, ${res.bytes} bytes).`,
          "info",
        );
        // Inject into the conversation (not just a TUI toast) so the model sees
        // on its next turn that the docs are ready and it need not ask again.
        pi.sendMessage(
          { customType: "odin-lang-overview", content: msg, display: true },
          { deliverAs: "nextTurn" },
        );
      } catch (e) {
        const msg =
          `odin-fetch-overview failed: ${(e as Error).message}. ` +
          "The odin_lang_overview_* tools remain unavailable.";
        ctx.ui.notify(`odin-fetch-overview failed: ${(e as Error).message}`, "error");
        pi.sendMessage(
          { customType: "odin-lang-overview", content: msg, display: true },
          { deliverAs: "nextTurn" },
        );
      }
    },
  });

  // -- session_start: hint if the docs aren't built --------------------------
  pi.on("session_start", (_event, ctx) => {
    if (ctx.hasUI && (!existsSync(DOC_PATH) || !existsSync(INDEX_PATH))) {
      ctx.ui.notify(
        "odin-lang-overview: overview.md not built — run /odin-fetch-overview to fetch & build it.",
        "info",
      );
    }
  });

  // -- odin_lang_overview_toc ------------------------------------------------
  pi.registerTool({
    name: "odin_lang_overview_toc",
    label: "Odin Overview TOC",
    description:
      "Return the table of contents of the Odin language overview document, " +
      "with a short note on how to read individual sections. " +
      "Use this first to discover section ids, then call odin_lang_overview_section " +
      "(one or more, in the same turn) to read the sections you need.",
    promptSnippet: "Return the Odin language overview table of contents",
    promptGuidelines: [
      "Use odin_lang_overview_toc to list the Odin overview's section ids before reading any section.",
    ],
    parameters: Type.Object({}),
    async execute(): Promise<TextResult> {
      const c = getCache();
      if (!c) return fatalResult();
      const tocText = sliceLines(c.lines, c.index.toc.startLine, c.index.toc.endLine);
      const text = `${TOC_PREAMBLE}\n\n${tocText}\n`;
      return {
        content: [{ type: "text", text }],
        details: { sectionCount: c.index.sections.length },
      };
    },
  });

  // -- odin_lang_overview_section --------------------------------------------
  pi.registerTool({
    name: "odin_lang_overview_section",
    label: "Odin Overview Section",
    description:
      'Read a section of the Odin language overview by its id, e.g. "9.2", "11", or "5.1.1". ' +
      'A parent id (e.g. "11") returns the entire chapter; a leaf id (e.g. "11.6") returns just ' +
      "that subsection, from its header through the line before the next sibling (or parent) " +
      "section. Issue multiple odin_lang_overview_section calls in one turn to read several " +
      "sections at once.",
    promptSnippet: "Read a section of the Odin language overview by id",
    promptGuidelines: [
      "Use odin_lang_overview_section to read a specific Odin overview section by id (from the table of contents).",
    ],
    parameters: Type.Object({
      id: Type.String({
        description: 'Section id, e.g. "9.2", "11", or "5.1.1". Find valid ids with odin_lang_overview_toc.',
      }),
    }),
    async execute(_toolCallId, params): Promise<TextResult> {
      const c = getCache();
      if (!c) return fatalResult();
      const id = String(params.id ?? "").trim();
      if (!id) throw new Error("Missing required parameter `id`.");
      const section = c.index.sections.find((s) => s.id === id);
      if (!section) {
        throw new Error(
          `No section with id "${id}" in the Odin overview. ` +
            "Call odin_lang_overview_toc to see the valid section ids.",
        );
      }
      const text = sliceLines(c.lines, section.startLine, section.endLine).replace(/\s+$/, "");
      return {
        content: [{ type: "text", text }],
        details: {
          id: section.id,
          title: section.title,
          startLine: section.startLine,
          endLine: section.endLine,
        },
      };
    },
  });

  // -- odin_lang_overview_find -----------------------------------------------
  pi.registerTool({
    name: "odin_lang_overview_find",
    label: "Odin Overview Find",
    description:
      "Find sections of the Odin language overview whose title or body matches a JavaScript " +
      "regular expression. Returns matching section ids, titles, per-section matching-line " +
      "counts, and the first matching line (truncated) for each — not the full text. Use " +
      "odin_lang_overview_section to read matched sections. Use this when a concept is mentioned " +
      "across many sections and isn't obvious from section titles.",
    promptSnippet: "Find Odin overview sections matching a JS regex (title or body)",
    promptGuidelines: [
      "Use odin_lang_overview_find to locate Odin overview sections that mention a term anywhere " +
        "(query is a JS regex); then read them with odin_lang_overview_section.",
    ],
    parameters: Type.Object({
      query: Type.String({
        description:
          'JS regular expression pattern, e.g. "context", "\\ballocator\\b", "#partial\\s+switch". ' +
          "Unanchored (matches substrings) by default.",
      }),
      flags: Type.Optional(
        Type.String({
          description:
            'JS regex flags. Default "i" (case-insensitive). "g" is ignored (matching lines are ' +
            'counted, one per line). Examples: "", "i", "im".',
        }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: "Maximum sections to return. Default 20, hard cap 50.",
        }),
      ),
    }),
    async execute(_toolCallId, params): Promise<TextResult> {
      const c = getCache();
      if (!c) return fatalResult();
      const pattern = String(params.query ?? "");
      if (!pattern) throw new Error("Missing required parameter `query`.");
      // Strip `g` (we count matching lines, one per line). Reset lastIndex
      // before each test so any sticky/global behavior stays line-local.
      const userFlags = String(params.flags ?? "i").replace(/g/g, "");
      let re: RegExp;
      try {
        re = new RegExp(pattern, userFlags);
      } catch (e) {
        throw new Error(
          `Invalid regex /${pattern}/${userFlags}: ${(e as Error).message}. ` +
            "`query` must be a valid JS regular expression pattern.",
        );
      }
      const limit = Math.min(Math.max(1, Math.floor(Number(params.limit ?? 20)) || 20), 50);

      const matches: Array<{ id: string; title: string; count: number; snippet: string }> = [];
      for (const s of c.index.sections) {
        let count = 0;
        let snippet = "";
        for (let ln = s.startLine; ln <= s.endLine; ln++) {
          const line = c.lines[ln - 1];
          if (line === undefined) continue;
          re.lastIndex = 0;
          if (re.test(line)) {
            count++;
            if (!snippet) snippet = snippetOf(line);
          }
        }
        if (count > 0) matches.push({ id: s.id, title: s.title, count, snippet });
      }

      const total = matches.length;
      const shown = matches.slice(0, limit);
      const flagDisplay = userFlags || "(none)";
      const out: string[] = [];
      out.push(
        `Searched section titles + bodies with /${pattern}/${flagDisplay} ` +
          `(${total} section${total === 1 ? "" : "s"} matched).`,
      );
      out.push("");
      if (shown.length === 0) {
        out.push("(no matches)");
      } else {
        for (const m of shown) {
          out.push(`- [${m.id}] ${m.title} — ${m.count} matching line${m.count === 1 ? "" : "s"}`);
          if (m.snippet) out.push(`    ${m.snippet}`);
        }
        if (total > shown.length) {
          out.push("");
          out.push(`(Showing ${shown.length} of ${total}. Refine your query or raise \`limit\`.)`);
        }
      }
      out.push("");
      out.push(
        "Call `odin_lang_overview_section` with one or more of these ids to read the full text; " +
          "you may batch several calls in one turn.",
      );
      return {
        content: [{ type: "text", text: out.join("\n") }],
        details: { total, shown: shown.length, ids: shown.map((m) => m.id) },
      };
    },
  });
}
