// Type shim for convert.js (a CommonJS module) so index.ts can import it with
// full typing. The implementation lives in convert.js alongside this file.

export interface ConvertResult {
  /** Path of the written markdown file. */
  mdFile: string;
  /** Path of the written section-index file. */
  indexFile: string;
  /** Size of the markdown file in bytes. */
  bytes: number;
  /** Number of TOC entries discovered in the source page. */
  tocEntries: number;
  /** Number of sections recorded in the index. */
  sections: number;
}

/**
 * Fetch the Odin overview page, render it to Markdown, and write both the
 * markdown file and a sibling `*.index.json` section index.
 *
 * @param target URL or local HTML file path (default: the official overview page)
 * @param outFile output markdown path (default: overview.md)
 */
export function convert(target?: string, outFile?: string): Promise<ConvertResult>;

/** Build a section index object from markdown text. */
export function buildIndex(mdText: string, sourceFile: string): object;