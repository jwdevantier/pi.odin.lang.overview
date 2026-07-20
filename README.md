# odin-lang-overview

A [pi](https://github.com/earendil-works/pi-coding-agent) extension that lets the
agent read the [Odin language overview](https://odin-lang.org/docs/overview/).
It converts the HTML to markdown, builds a TOC and an index and provides tools
to view the TOC, fetch a chapter/section/subsection and search across the
content.

Even small LLMs like Qwen 3.6 35BA3B deftly use the tools when answering
questions and coding.

> **No overview content is shipped.** `overview.md` and `overview.index.json`
> are build artifacts (gitignored). Each user fetches the overview from
> odin-lang.org for their own use with `/odin-fetch-overview` (or
> `node convert.js`). The package redistributes none of the source content.

## Tools

* `odin_lang_overview_toc`
  * Returns the table of contents, with a note on how to use the section tool (and nudging parallel calls). Call this first.
* `odin_lang_overview_section`
  * Reads one section by id, e.g. `"9.2"`, `"11"`, `"5.1.1"`. A parent id returns the whole chapter; a leaf id returns just that subsection (from its header through the line before the next sibling/parent section).
* `odin_lang_overview_find`
  * Locates sections whose title or body matches a **JS regular expression**. Returns ids, titles, per-section matching-line counts, and the first matching line — not the full text. Use it for cross-cutting concepts (`context`, `allocator`, `transmute`) that aren't obvious from titles.


### Error behavior

- **Fatal / human-fixable** (docs missing, stale, or malformed): the tools
  *return* a result with `terminate: true` and a "stop, ask the user to run
  `/odin-fetch-overview`, do not attempt workarounds" message. This pauses the
  agent (it ends the tool batch rather than letting the model improvise a
  workaround), so the user can build the docs and continue. (Throwing would set
  `isError` but still hand the turn back to the model — that's where
  "desperate gambits" come from.)
- **Recoverable / model-fixable** (unknown section id, invalid regex, missing
  param): thrown normally, so the model self-corrects (calls `toc`, fixes the
  regex).

## Build the overview

From inside pi:

```
/odin-fetch-overview            # fetches from odin-lang.org, builds overview.md + overview.index.json
```

Or from the shell:

```sh
node convert.js            # writes overview.md AND overview.index.json into this directory
```

The extension caches the document in memory and reloads it automatically when
`overview.md`'s mtime changes (e.g. after a re-fetch). The index records
`overview.md`'s mtime, so if the markdown ever drifts ahead of the index the
tools refuse to run and tell you to rebuild.

On `session_start`, if the docs aren't built yet, the extension posts a
non-blocking notify: *"run /odin-fetch-overview to fetch & build it."*

## Load

```sh
pi -e .                                              # from this directory
# or symlink for auto-discovery:
ln -s /path/to/odin.lang.overview ~/.pi/agent/extensions/odin-lang-overview
```

## Dependencies
`typebox` and `@earendil-works/pi-coding-agent` are peer dependencies; pi
provides them at runtime via its module aliases, so no install is needed just
to load the extension. `devDependencies` are only for type-checking:

```sh
npm install && npm run typecheck
```
