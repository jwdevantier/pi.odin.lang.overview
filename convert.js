#!/usr/bin/env node
/**
 * convert.js
 *
 * Fetches the Odin language overview page (https://odin-lang.org/docs/overview/)
 * and converts it into a formatted Markdown document.
 *
 * Conversion rules:
 *  - The page's Table of Contents is retained and placed at the top of the
 *    document. Every TOC entry is assigned a unique hierarchical identifier of
 *    the form `[1]`, `[5.1]`, `[5.1.1]`, ... matching its nesting depth.
 *  - Each actual section header in the body is prefixed with the same identifier
 *    it received in the TOC, so every identifier appears exactly twice: once in
 *    the TOC and once at the section header.
 *  - Every code example is rendered as a fenced ```odin block, regardless of the
 *    original source language of the snippet.
 *
 * Usage:
 *   node convert.js [url-or-file] [outFile]
 *
 * Defaults: url = https://odin-lang.org/docs/overview/, outFile = overview.md
 */

"use strict";

const fs = require("fs");
const path = require("path");
const https = require("https");
const http = require("http");

const cheerio = require("cheerio");
const TurndownService = require("turndown");
const gfm = require("turndown-plugin-gfm");

const DEFAULT_URL = "https://odin-lang.org/docs/overview/";
const DEFAULT_OUT = "overview.md";

// ---------------------------------------------------------------------------
// HTML fetching
// ---------------------------------------------------------------------------

function fetchHtml(target) {
  return new Promise((resolve, reject) => {
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      resolve(fs.readFileSync(target, "utf8"));
      return;
    }
    const client = target.startsWith("https") ? https : http;
    client.get(target, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // follow redirect
        res.resume();
        fetchHtml(new URL(res.headers.location, target).toString())
          .then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) {
        reject(new Error(`HTTP ${res.statusCode} for ${target}`));
        return;
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      res.on("error", reject);
    }).on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Turndown setup
// ---------------------------------------------------------------------------

function createTurndown(idMap) {
  const td = new TurndownService({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "_",
    strongDelimiter: "**",
  });
  td.use([gfm.gfm]);

  // Headings: prefix with the TOC identifier when the heading's id is part of
  // the TOC. The replacement string is inserted verbatim by turndown, so the
  // `[n]` token is not subject to turndown's character escaping.
  td.addRule("headingWithTocId", {
    filter: ["h1", "h2", "h3", "h4", "h5", "h6"],
    replacement: function (content, node) {
      const level = Number(node.tagName.charAt(1));
      const id = node.getAttribute("id");
      const token = id && idMap[id] ? `[${idMap[id]}] ` : "";
      const text = content.replace(/\s+/g, " ").trim();
      return `\n\n${"#".repeat(level)} ${token}${text}\n\n`;
    },
  });

  // Code blocks: every code example becomes a fenced ```odin block.
  td.addRule("fencedOdnCodeBlock", {
    filter: function (node) {
      return (
        node.nodeName === "PRE" &&
        node.firstChild &&
        node.firstChild.nodeName === "CODE"
      );
    },
    replacement: function (content, node) {
      const code = node.firstChild;
      const text = code.textContent.replace(/\n$/, "");
      return `\n\n\`\`\`odin\n${text}\n\`\`\`\n\n`;
    },
  });

  return td;
}

// ---------------------------------------------------------------------------
// TOC parsing (with hierarchical numbering)
// ---------------------------------------------------------------------------

/**
 * Recursively walk the TOC `<ul>`/`<li>` structure, assigning hierarchical
 * numbers and producing both the id->number map and the TOC markdown lines.
 *
 * @param {cheerio.Root} $         cheerio instance
 * @param {cheerio.Cheerio} $ul    the current <ul> to walk
 * @param {string} prefix         the parent's number ("" at top level)
 * @param {number} depth          nesting depth (0 at top level)
 * @param {Record<string,string>} idMap  map populated with id -> number
 * @param {TurndownService} td    turndown instance for inline title conversion
 * @param {string[]} out           accumulated TOC markdown lines
 */
function walkToc($, $ul, prefix, depth, idMap, td, out) {
  let n = 0;
  $ul.children("li").each(function () {
    n += 1;
    const $li = $(this);
    const $a = $li.children("a").first();
    const href = $a.attr("href") || "";
    const id = href.replace(/^#/, "");
    const number = prefix ? `${prefix}.${n}` : String(n);
    if (id) idMap[id] = number;

    const titleHtml = $a.html() || "";
    const titleMd = td.turndown(titleHtml).replace(/\s+/g, " ").trim();
    out.push(`${"  ".repeat(depth)}- [${number}] ${titleMd}`);

    const $subUl = $li.children("ul").first();
    if ($subUl.length) {
      walkToc($, $subUl, number, depth + 1, idMap, td, out);
    }
  });
}

// ---------------------------------------------------------------------------
// Article preprocessing
// ---------------------------------------------------------------------------

/**
 * Preprocess the article DOM in-place:
 *  - strip the `#` anchor links from every heading;
 *  - normalise every code block so it will render as a fenced ```odin block
 *    (extract the raw text from highlight.js spans and drop the original
 *    language class).
 */
function preprocessArticle($, $article) {
  // Remove the "#" permalink anchors that hugo appends to every heading.
  $article.find("h1,h2,h3,h4,h5,h6").find("a.text-decoration-none").remove();

  // Normalise all <pre><code> blocks: collapse highlight.js spans into the
  // raw source text and tag them as odin.
  $article.find("pre").each(function () {
    const $pre = $(this);
    const $code = $pre.find("code").first();
    if ($code.length) {
      const raw = $code.text();
      $code.empty();
      $code.text(raw); // re-insert as escaped text
      $code.removeClass();
      $code.addClass("language-odin");
      $code.removeAttr("style data-lang");
    }
    $pre.removeAttr("style tabindex");
  });

  // Unwrap `<div class="highlight">` so the `<pre>` becomes a direct child of
  // the article body (turndown handles it cleanly that way).
  $article.find("div.highlight").each(function () {
    const $div = $(this);
    const $pre = $div.find("pre").first();
    if ($pre.length) $div.replaceWith($pre);
  });
}

// ---------------------------------------------------------------------------
// Index building (overview.index.json)
// ---------------------------------------------------------------------------

/**
 * Build a section index for the generated markdown so downstream tools can
 * locate and slice sections by id without re-parsing the document.
 *
 * Each indexed section is a header of the form `## [N] ...`, `### [N.M] ...`,
 * or `#### [N.M.K] ...`. `endLine` is the last line before the next header at
 * the same or a shallower depth, so fetching a parent id spans its whole
 * chapter and fetching a leaf id spans just that subsection.
 *
 * Line numbers are 1-indexed and inclusive. `sourceMtime` is left as 0 for the
 * caller to fill in once the markdown file has been written to disk.
 *
 * @param {string} mdText      the full markdown document
 * @param {string} sourceFile  basename of the markdown file (for metadata)
 * @returns {object} the index
 */
function buildIndex(mdText, sourceFile) {
  const lines = mdText.split("\n");
  const lineCount = lines.length;

  // TOC block: from the "## Table of Contents" header up to (but excluding)
  // the "---" separator that divides the TOC from the article body, with any
  // trailing blank lines trimmed.
  let tocStart = -1;
  let sepLine = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (tocStart === -1) {
      if (trimmed === "## Table of Contents") tocStart = i + 1; // 1-indexed
      continue;
    }
    if (trimmed === "---") {
      sepLine = i + 1;
      break;
    }
  }
  if (tocStart === -1) throw new Error("Could not find '## Table of Contents' header.");
  if (sepLine === -1) throw new Error("Could not find '---' separator after the TOC.");
  let tocEnd = sepLine - 1;
  while (tocEnd > tocStart && lines[tocEnd - 1].trim() === "") tocEnd--;

  // Section headers: ^(#{2,4}) \[<id>] <title>
  const headerRe = /^(#{2,4}) \[([\d.]+)\] (.+)$/;
  const sections = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(headerRe);
    if (!m) continue;
    sections.push({
      id: m[2],
      title: m[3],
      depth: m[1].length,
      startLine: i + 1,
    });
  }

  // endLine: the line before the next section at same-or-shallower depth, else
  // the end of the document.
  for (let i = 0; i < sections.length; i++) {
    let end = lineCount;
    for (let j = i + 1; j < sections.length; j++) {
      if (sections[j].depth <= sections[i].depth) {
        end = sections[j].startLine - 1;
        break;
      }
    }
    sections[i].endLine = end;
  }

  return {
    generatedAt: new Date().toISOString(),
    sourceFile,
    sourceMtime: 0, // filled in by the caller after the file is written
    lineCount,
    toc: { startLine: tocStart, endLine: tocEnd },
    sections,
  };
}

// ---------------------------------------------------------------------------
// Conversion entry point
// ---------------------------------------------------------------------------

/**
 * Fetch the Odin overview page, render it to Markdown, and write both
 * `outFile` (the markdown) and a sibling `*.index.json` section index.
 *
 * Usable both from the CLI (`node convert.js [target] [outFile]`) and in-process
 * (imported by the pi extension's `/odin-fetch-overview` command).
 *
 * @param {string} [target]  URL or local HTML file path (default: the official page)
 * @param {string} [outFile] output markdown path (default: overview.md)
 * @returns {Promise<{mdFile: string, indexFile: string, bytes: number, tocEntries: number, sections: number}>}
 */
async function convert(target, outFile) {
  target = target || DEFAULT_URL;
  outFile = outFile || DEFAULT_OUT;

  console.error(`Fetching ${target} ...`);
  const html = await fetchHtml(target);

  const $ = cheerio.load(html, { decodeEntities: true });

  const $article = $("div.odin-article").first();
  if (!$article.length) {
    throw new Error("Could not find <div class=odin-article> in the page.");
  }

  // We need a turndown instance for inline title conversion during TOC
  // construction. The id map is populated as a side effect of walkToc.
  const idMap = {};
  const tocLines = [];
  const td = createTurndown(idMap);

  const $tocNav = $("#TableOfContents").first();
  if (!$tocNav.length) {
    throw new Error("Could not find <nav id=TableOfContents> in the page.");
  }
  const $topUl = $tocNav.children("ul").first();
  walkToc($, $topUl, "", 0, idMap, td, tocLines);

  // Preprocess the article body, then convert it to markdown.
  preprocessArticle($, $article);
  const bodyMd = td.turndown($article.html());

  // Assemble the final document.
  const title = "Overview";
  const parts = [];
  parts.push(`# ${title}\n`);
  parts.push("## Table of Contents\n");
  parts.push(tocLines.join("\n"));
  parts.push("\n\n---\n");
  parts.push(bodyMd.trim());
  parts.push("\n");

  const out = parts.join("\n");
  fs.writeFileSync(outFile, out);

  // Build and write the section index alongside the markdown so downstream
  // tools can locate and slice sections by id without re-parsing the document.
  const indexFile = /\.md$/i.test(outFile)
    ? outFile.replace(/\.md$/i, ".index.json")
    : outFile + ".index.json";
  const index = buildIndex(out, path.basename(outFile));
  index.sourceMtime = fs.statSync(outFile).mtimeMs;
  fs.writeFileSync(indexFile, JSON.stringify(index, null, 2) + "\n");
  console.error(
    `Wrote ${outFile} (${out.length} bytes, ${Object.keys(idMap).length} TOC entries) ` +
      `and ${indexFile} (${index.sections.length} sections).`,
  );
  return {
    mdFile: outFile,
    indexFile,
    bytes: out.length,
    tocEntries: Object.keys(idMap).length,
    sections: index.sections.length,
  };
}

if (require.main === module) {
  convert(process.argv[2], process.argv[3]).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { buildIndex, convert };