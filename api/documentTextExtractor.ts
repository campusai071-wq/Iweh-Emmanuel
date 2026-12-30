import zlib from "node:zlib";

export type SupportedDocumentFormat = "pdf" | "docx" | "txt" | "image" | "unsupported";

export type DocumentExtractionOutcomeStatus =
  | "extracted"
  | "partial"
  | "needs_ocr"
  | "unsupported_format"
  | "failed";

export interface ExtractedPage {
  pageNumber: number;
  text: string;
  charCount: number;
  requiresOcr: boolean;
  extractionError: string | null;
}

export interface PageExtractionFailure {
  pageNumber: number;
  error: string;
}

export interface DocumentExtractionResult {
  format: SupportedDocumentFormat;
  status: DocumentExtractionOutcomeStatus;
  totalPages: number;
  extractedPageCount: number;
  pagesNeedingOcr: number[];
  failedPages: PageExtractionFailure[];
  pageBreakMode: "native" | "markers" | "single_flow" | "none";
  ocrImplemented: false;
  pages: ExtractedPage[];
  error: string | null;
  warnings: string[];
}

export interface ExtractedSectionChunk {
  sectionIndex: number;
  pageNumber: number;
  pageRange: [number, number];
  text: string;
  charCount: number;
}

export const DOCUMENT_EXTRACTION_LIMITS = {
  SCANNED_PAGE_MIN_CHARS: 25,
  DEFAULT_MAX_FILE_BYTES: 25 * 1024 * 1024, // 25 MB
  MAX_DOCX_UNCOMPRESSED_BYTES: 15 * 1024 * 1024, // 15 MB zip-bomb guard
  MAX_DOCX_ENTRIES: 1000,
  MAX_SECTION_CHARS: 6000,
  SECTION_OVERLAP_CHARS: 250,
  MAX_SECTIONS: 24,
  MAX_PAGES: 300,
} as const;

export function detectDocumentFormat(
  contentType: string | null | undefined,
  filename: string | null | undefined
): SupportedDocumentFormat {
  const mime = (contentType || "").trim().toLowerCase();
  const name = (filename || "").trim().toLowerCase();

  if (mime === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    name.endsWith(".docx")
  ) {
    return "docx";
  }
  if (
    mime === "text/plain" ||
    mime === "text/markdown" ||
    mime === "text/csv" ||
    name.endsWith(".txt") ||
    name.endsWith(".md") ||
    name.endsWith(".csv")
  ) {
    return "txt";
  }
  if (
    mime === "image/png" ||
    mime === "image/jpeg" ||
    mime === "image/webp" ||
    mime === "image/tiff" ||
    name.endsWith(".png") ||
    name.endsWith(".jpg") ||
    name.endsWith(".jpeg") ||
    name.endsWith(".webp") ||
    name.endsWith(".tif") ||
    name.endsWith(".tiff")
  ) {
    return "image";
  }
  return "unsupported";
}

function normalizeWhitespace(input: string): string {
  return input
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&#([0-9]+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function extractZipEntryText(zipBuffer: Buffer, targetEntryPath: string): string {
  if (zipBuffer.length < 22) {
    throw new Error("DOCX file is truncated or not a valid ZIP archive.");
  }

  // Locate End of Central Directory (EOCD) record signature 0x06054b50 from the end.
  const minEocdOffset = Math.max(0, zipBuffer.length - 65557);
  let eocdOffset = -1;
  for (let i = zipBuffer.length - 22; i >= minEocdOffset; i--) {
    if (zipBuffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset === -1) {
    throw new Error("DOCX archive is invalid or corrupted (missing ZIP central directory).");
  }

  const entryCount = zipBuffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuffer.readUInt32LE(eocdOffset + 16);
  if (entryCount === 0 || entryCount > DOCUMENT_EXTRACTION_LIMITS.MAX_DOCX_ENTRIES) {
    throw new Error(`DOCX archive has an unsupported number of entries (${entryCount}).`);
  }
  if (cdOffset >= zipBuffer.length) {
    throw new Error("DOCX central directory offset is out of bounds.");
  }

  let cursor = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    if (cursor + 46 > zipBuffer.length) {
      throw new Error("DOCX central directory header is truncated.");
    }
    const sig = zipBuffer.readUInt32LE(cursor);
    if (sig !== 0x02014b50) {
      throw new Error("DOCX central directory contains an invalid entry signature.");
    }

    const generalPurposeFlag = zipBuffer.readUInt16LE(cursor + 8);
    const compressionMethod = zipBuffer.readUInt16LE(cursor + 10);
    const compressedSize = zipBuffer.readUInt32LE(cursor + 20);
    const uncompressedSize = zipBuffer.readUInt32LE(cursor + 24);
    const fileNameLen = zipBuffer.readUInt16LE(cursor + 28);
    const extraLen = zipBuffer.readUInt16LE(cursor + 30);
    const commentLen = zipBuffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuffer.readUInt32LE(cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + fileNameLen;
    if (nameEnd > zipBuffer.length) {
      throw new Error("DOCX entry filename extends beyond archive length.");
    }
    const entryName = zipBuffer.toString("utf8", nameStart, nameEnd);
    cursor = nameEnd + extraLen + commentLen;

    if (entryName !== targetEntryPath) continue;

    if ((generalPurposeFlag & 0x1) !== 0) {
      throw new Error("DOCX file is encrypted/password-protected and cannot be extracted.");
    }
    if (uncompressedSize > DOCUMENT_EXTRACTION_LIMITS.MAX_DOCX_UNCOMPRESSED_BYTES) {
      throw new Error("DOCX document XML exceeds the maximum safe uncompressed size limit.");
    }
    if (localHeaderOffset + 30 > zipBuffer.length) {
      throw new Error("DOCX local file header is truncated.");
    }
    if (zipBuffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      throw new Error("DOCX local file header signature is invalid.");
    }

    const localNameLen = zipBuffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > zipBuffer.length) {
      throw new Error("DOCX entry payload is truncated.");
    }

    const compressedData = zipBuffer.subarray(dataStart, dataEnd);
    let rawXml: Buffer;
    if (compressionMethod === 0) {
      rawXml = compressedData;
    } else if (compressionMethod === 8) {
      rawXml = zlib.inflateRawSync(compressedData, {
        maxOutputLength: DOCUMENT_EXTRACTION_LIMITS.MAX_DOCX_UNCOMPRESSED_BYTES,
      });
    } else {
      throw new Error(`Unsupported DOCX compression method (${compressionMethod}).`);
    }

    return rawXml.toString("utf8");
  }

  throw new Error(`DOCX archive is missing required "${targetEntryPath}" content.`);
}

export function extractDocxText(buffer: Buffer): DocumentExtractionResult {
  if (!buffer || buffer.length === 0) {
    return {
      format: "docx",
      status: "failed",
      totalPages: 0,
      extractedPageCount: 0,
      pagesNeedingOcr: [],
      failedPages: [{ pageNumber: 1, error: "DOCX file is empty (0 bytes)." }],
      pageBreakMode: "none",
      ocrImplemented: false,
      pages: [],
      error: "DOCX file is empty (0 bytes).",
      warnings: [],
    };
  }

  let documentXml: string;
  try {
    documentXml = extractZipEntryText(buffer, "word/document.xml");
  } catch (err: any) {
    const message = err?.message || "Failed to read DOCX archive.";
    return {
      format: "docx",
      status: "failed",
      totalPages: 0,
      extractedPageCount: 0,
      pagesNeedingOcr: [],
      failedPages: [{ pageNumber: 1, error: message }],
      pageBreakMode: "none",
      ocrImplemented: false,
      pages: [],
      error: message,
      warnings: [],
    };
  }

  const pageBreakSentinel = "\f";
  const hasExplicitBreaks =
    /<w:br[^>]*w:type=["']page["'][^>]*\/?>/i.test(documentXml) ||
    /<w:lastRenderedPageBreak\s*\/?>/i.test(documentXml);

  const normalizedXml = documentXml
    .replace(/<w:br[^>]*w:type=["']page["'][^>]*\/?>/gi, pageBreakSentinel)
    .replace(/<w:lastRenderedPageBreak\s*\/?>/gi, pageBreakSentinel)
    .replace(/<w:tab\s*\/?>/gi, "\t")
    .replace(/<w:br[^>]*\/?>/gi, "\n")
    .replace(/<\/w:tc>/gi, " | ")
    .replace(/<\/w:tr>/gi, "\n")
    .replace(/<\/w:p>/gi, "\n");

  const segments = hasExplicitBreaks ? normalizedXml.split(pageBreakSentinel) : [normalizedXml];
  const pages: ExtractedPage[] = [];
  const pagesNeedingOcr: number[] = [];
  const warnings: string[] = [];

  if (!hasExplicitBreaks) {
    warnings.push(
      "DOCX does not contain explicit page break markers; content extracted as single logical page (page 1)."
    );
  }

  for (let i = 0; i < Math.min(segments.length, DOCUMENT_EXTRACTION_LIMITS.MAX_PAGES); i++) {
    const stripped = normalizeWhitespace(decodeXmlEntities(segments[i].replace(/<[^>]+>/g, "")));
    const pageNumber = i + 1;
    const requiresOcr = stripped.length < DOCUMENT_EXTRACTION_LIMITS.SCANNED_PAGE_MIN_CHARS;
    if (requiresOcr) pagesNeedingOcr.push(pageNumber);
    pages.push({
      pageNumber,
      text: stripped,
      charCount: stripped.length,
      requiresOcr,
      extractionError: null,
    });
  }

  if (segments.length > DOCUMENT_EXTRACTION_LIMITS.MAX_PAGES) {
    warnings.push(
      `DOCX exceeded max page limit (${DOCUMENT_EXTRACTION_LIMITS.MAX_PAGES}); remaining segments truncated.`
    );
  }

  const extractedPageCount = pages.filter((p) => !p.requiresOcr && !p.extractionError).length;
  let status: DocumentExtractionOutcomeStatus;
  let error: string | null = null;
  if (extractedPageCount === 0) {
    status = "failed";
    error = "DOCX contained no readable text (possibly empty or image-only; OCR is not enabled).";
  } else if (pagesNeedingOcr.length > 0 && hasExplicitBreaks) {
    status = "partial";
  } else {
    status = "extracted";
  }

  return {
    format: "docx",
    status,
    totalPages: pages.length,
    extractedPageCount,
    pagesNeedingOcr,
    failedPages: [],
    pageBreakMode: hasExplicitBreaks ? "markers" : "single_flow",
    ocrImplemented: false,
    pages,
    error,
    warnings,
  };
}

export function extractPlainText(buffer: Buffer): DocumentExtractionResult {
  if (!buffer || buffer.length === 0) {
    return {
      format: "txt",
      status: "failed",
      totalPages: 0,
      extractedPageCount: 0,
      pagesNeedingOcr: [],
      failedPages: [{ pageNumber: 1, error: "Text file is empty (0 bytes)." }],
      pageBreakMode: "none",
      ocrImplemented: false,
      pages: [],
      error: "Text file is empty (0 bytes).",
      warnings: [],
    };
  }

  // Reject binary payloads containing NUL bytes masquerading as text.
  const sampleLen = Math.min(buffer.length, 4096);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) {
      const msg = "File appears to be binary data rather than readable plain text.";
      return {
        format: "txt",
        status: "failed",
        totalPages: 0,
        extractedPageCount: 0,
        pagesNeedingOcr: [],
        failedPages: [{ pageNumber: 1, error: msg }],
        pageBreakMode: "none",
        ocrImplemented: false,
        pages: [],
        error: msg,
        warnings: [],
      };
    }
  }

  const rawText = buffer.toString("utf8").replace(/^\uFEFF/, "");
  const hasFormFeeds = rawText.includes("\f");
  const segments = hasFormFeeds ? rawText.split("\f") : [rawText];
  const pages: ExtractedPage[] = [];
  const warnings: string[] = [];

  for (let i = 0; i < Math.min(segments.length, DOCUMENT_EXTRACTION_LIMITS.MAX_PAGES); i++) {
    const text = normalizeWhitespace(segments[i]);
    const pageNumber = i + 1;
    pages.push({
      pageNumber,
      text,
      charCount: text.length,
      requiresOcr: false,
      extractionError: null,
    });
  }

  if (segments.length > DOCUMENT_EXTRACTION_LIMITS.MAX_PAGES) {
    warnings.push(
      `Text document exceeded max page limit (${DOCUMENT_EXTRACTION_LIMITS.MAX_PAGES}); remaining pages truncated.`
    );
  }

  const extractedPageCount = pages.filter((p) => p.charCount > 0).length;
  if (extractedPageCount === 0) {
    return {
      format: "txt",
      status: "failed",
      totalPages: pages.length,
      extractedPageCount: 0,
      pagesNeedingOcr: [],
      failedPages: [{ pageNumber: 1, error: "Text file contains only whitespace." }],
      pageBreakMode: hasFormFeeds ? "markers" : "single_flow",
      ocrImplemented: false,
      pages,
      error: "Text file contains only whitespace.",
      warnings,
    };
  }

  return {
    format: "txt",
    status: "extracted",
    totalPages: pages.length,
    extractedPageCount,
    pagesNeedingOcr: [],
    failedPages: [],
    pageBreakMode: hasFormFeeds ? "markers" : "single_flow",
    ocrImplemented: false,
    pages,
    error: null,
    warnings,
  };
}

export async function extractPdfPages(buffer: Buffer): Promise<DocumentExtractionResult> {
  if (!buffer || buffer.length === 0) {
    return {
      format: "pdf",
      status: "failed",
      totalPages: 0,
      extractedPageCount: 0,
      pagesNeedingOcr: [],
      failedPages: [{ pageNumber: 1, error: "PDF file is empty (0 bytes)." }],
      pageBreakMode: "none",
      ocrImplemented: false,
      pages: [],
      error: "PDF file is empty (0 bytes).",
      warnings: [],
    };
  }

  let pdfjs: any;
  try {
    pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  } catch (err: any) {
    const msg = `PDF parser unavailable: ${err?.message || "failed to load pdfjs-dist"}`;
    return {
      format: "pdf",
      status: "failed",
      totalPages: 0,
      extractedPageCount: 0,
      pagesNeedingOcr: [],
      failedPages: [{ pageNumber: 1, error: msg }],
      pageBreakMode: "none",
      ocrImplemented: false,
      pages: [],
      error: msg,
      warnings: [],
    };
  }

  let loadingTask: any = null;
  let pdfDoc: any = null;

  try {
    loadingTask = pdfjs.getDocument({
      data: new Uint8Array(buffer),
      disableFontFace: true,
      useSystemFonts: true,
      isEvalSupported: false,
      verbosity: 0,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err: any) {
    const msg = err?.message || "Failed to parse PDF document.";
    try {
      await loadingTask?.destroy?.();
    } catch {
      // ignore cleanup error
    }
    return {
      format: "pdf",
      status: "failed",
      totalPages: 0,
      extractedPageCount: 0,
      pagesNeedingOcr: [],
      failedPages: [{ pageNumber: 1, error: msg }],
      pageBreakMode: "none",
      ocrImplemented: false,
      pages: [],
      error: msg,
      warnings: [],
    };
  }

  const pages: ExtractedPage[] = [];
  const pagesNeedingOcr: number[] = [];
  const failedPages: PageExtractionFailure[] = [];
  const warnings: string[] = [];

  try {
    const totalPdfPages = Number(pdfDoc.numPages) || 0;
    const pageCap = Math.min(totalPdfPages, DOCUMENT_EXTRACTION_LIMITS.MAX_PAGES);
    if (totalPdfPages > pageCap) {
      warnings.push(
        `PDF has ${totalPdfPages} pages; extraction capped at ${pageCap} pages.`
      );
    }

    for (let pageNumber = 1; pageNumber <= pageCap; pageNumber++) {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        const textContent = await page.getTextContent({ normalizeWhitespace: false });
        const parts: string[] = [];
        let lastY: number | null = null;
        for (const item of textContent.items || []) {
          if (typeof item?.str !== "string") continue;
          const y = Array.isArray(item.transform) ? item.transform[5] : null;
          if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
            parts.push("\n");
          } else if (parts.length > 0 && item.str && !parts[parts.length - 1].endsWith(" ") && !parts[parts.length - 1].endsWith("\n")) {
            parts.push(" ");
          }
          parts.push(item.str);
          if (item.hasEOL) parts.push("\n");
          lastY = y;
        }
        const cleanedText = normalizeWhitespace(parts.join(""));
        const requiresOcr = cleanedText.length < DOCUMENT_EXTRACTION_LIMITS.SCANNED_PAGE_MIN_CHARS;
        if (requiresOcr) {
          pagesNeedingOcr.push(pageNumber);
        }
        pages.push({
          pageNumber,
          text: cleanedText,
          charCount: cleanedText.length,
          requiresOcr,
          extractionError: null,
        });
        page.cleanup?.();
      } catch (pageErr: any) {
        const errorText = pageErr?.message || `Failed to read page ${pageNumber}.`;
        failedPages.push({ pageNumber, error: errorText });
        pages.push({
          pageNumber,
          text: "",
          charCount: 0,
          requiresOcr: false,
          extractionError: errorText,
        });
      }
    }
  } finally {
    try {
      await pdfDoc?.destroy?.();
    } catch {
      // ignore cleanup error
    }
    try {
      await loadingTask?.destroy?.();
    } catch {
      // ignore cleanup error
    }
  }

  const extractedPageCount = pages.filter((p) => !p.requiresOcr && !p.extractionError).length;
  let status: DocumentExtractionOutcomeStatus;
  let error: string | null = null;

  if (extractedPageCount === 0) {
    if (pagesNeedingOcr.length > 0 && failedPages.length === 0) {
      status = "needs_ocr";
      error = `All ${pagesNeedingOcr.length} PDF page(s) appear scanned or image-only. OCR is not implemented in Stage 2.`;
    } else {
      status = "failed";
      error =
        failedPages.length > 0
          ? `PDF extraction failed on ${failedPages.length} page(s); no readable text recovered.`
          : "PDF contained no readable text pages.";
    }
  } else if (pagesNeedingOcr.length > 0 || failedPages.length > 0) {
    status = "partial";
    if (pagesNeedingOcr.length > 0) {
      warnings.push(
        `Scanned/low-text pages requiring OCR (not performed): ${pagesNeedingOcr.join(", ")}.`
      );
    }
    if (failedPages.length > 0) {
      warnings.push(
        `Unreadable pages recorded with errors: ${failedPages.map((f) => f.pageNumber).join(", ")}.`
      );
    }
  } else {
    status = "extracted";
  }

  return {
    format: "pdf",
    status,
    totalPages: pages.length,
    extractedPageCount,
    pagesNeedingOcr,
    failedPages,
    pageBreakMode: "native",
    ocrImplemented: false,
    pages,
    error,
    warnings,
  };
}

export async function extractDocumentContent(
  buffer: Buffer,
  contentType: string | null | undefined,
  filename: string | null | undefined
): Promise<DocumentExtractionResult> {
  const format = detectDocumentFormat(contentType, filename);

  if (format === "pdf") {
    return extractPdfPages(buffer);
  }
  if (format === "docx") {
    return extractDocxText(buffer);
  }
  if (format === "txt") {
    return extractPlainText(buffer);
  }
  if (format === "image") {
    const msg =
      "Image document requires OCR, which is not implemented in Stage 2. Manual transcription or OCR pipeline required.";
    return {
      format: "image",
      status: "needs_ocr",
      totalPages: 1,
      extractedPageCount: 0,
      pagesNeedingOcr: [1],
      failedPages: [],
      pageBreakMode: "none",
      ocrImplemented: false,
      pages: [
        {
          pageNumber: 1,
          text: "",
          charCount: 0,
          requiresOcr: true,
          extractionError: null,
        },
      ],
      error: msg,
      warnings: [msg],
    };
  }

  const msg = `Unsupported document format (${contentType || filename || "unknown"}). Supported: PDF, DOCX, TXT.`;
  return {
    format: "unsupported",
    status: "unsupported_format",
    totalPages: 0,
    extractedPageCount: 0,
    pagesNeedingOcr: [],
    failedPages: [],
    pageBreakMode: "none",
    ocrImplemented: false,
    pages: [],
    error: msg,
    warnings: [],
  };
}

/**
 * Splits extracted pages into bounded sections while preserving page number provenance.
 * Skips unreadable/OCR-only pages from AI input (those remain reported in extraction diagnostics).
 */
export function chunkExtractedPages(
  pages: ExtractedPage[],
  options?: {
    maxSectionChars?: number;
    overlapChars?: number;
    maxSections?: number;
  }
): ExtractedSectionChunk[] {
  const maxSectionChars = Math.max(500, options?.maxSectionChars ?? DOCUMENT_EXTRACTION_LIMITS.MAX_SECTION_CHARS);
  const overlapChars = Math.max(0, Math.min(maxSectionChars / 4, options?.overlapChars ?? DOCUMENT_EXTRACTION_LIMITS.SECTION_OVERLAP_CHARS));
  const maxSections = Math.max(1, options?.maxSections ?? DOCUMENT_EXTRACTION_LIMITS.MAX_SECTIONS);

  const chunks: ExtractedSectionChunk[] = [];
  let bufferText = "";
  let startPage = 0;
  let endPage = 0;

  const flush = () => {
    const trimmed = bufferText.trim();
    if (!trimmed || chunks.length >= maxSections) return;
    chunks.push({
      sectionIndex: chunks.length,
      pageNumber: startPage,
      pageRange: [startPage, endPage],
      text: trimmed,
      charCount: trimmed.length,
    });
  };

  for (const page of pages) {
    if (chunks.length >= maxSections) break;
    if (page.extractionError || page.requiresOcr || !page.text.trim()) continue;

    const labeledPage = `[PAGE ${page.pageNumber}]\n${page.text.trim()}`;

    // Single page exceeds maxSectionChars: split cleanly on whitespace/boundaries preserving pageNumber.
    if (labeledPage.length > maxSectionChars) {
      if (bufferText.trim()) {
        flush();
        bufferText = "";
        startPage = 0;
        endPage = 0;
      }
      let offset = 0;
      while (offset < labeledPage.length && chunks.length < maxSections) {
        const sliceEnd = Math.min(offset + maxSectionChars, labeledPage.length);
        let actualEnd = sliceEnd;
        if (sliceEnd < labeledPage.length) {
          const breakIdx = labeledPage.lastIndexOf(" ", sliceEnd);
          if (breakIdx > offset + maxSectionChars * 0.5) {
            actualEnd = breakIdx;
          }
        }
        const sliceText = labeledPage.slice(offset, actualEnd).trim();
        if (sliceText) {
          chunks.push({
            sectionIndex: chunks.length,
            pageNumber: page.pageNumber,
            pageRange: [page.pageNumber, page.pageNumber],
            text: sliceText,
            charCount: sliceText.length,
          });
        }
        if (actualEnd >= labeledPage.length) break;
        offset = Math.max(actualEnd - overlapChars, offset + 1);
      }
      continue;
    }

    if (!bufferText) {
      bufferText = labeledPage;
      startPage = page.pageNumber;
      endPage = page.pageNumber;
      continue;
    }

    if (bufferText.length + 2 + labeledPage.length <= maxSectionChars) {
      bufferText += `\n\n${labeledPage}`;
      endPage = page.pageNumber;
    } else {
      flush();
      bufferText = labeledPage;
      startPage = page.pageNumber;
      endPage = page.pageNumber;
    }
  }

  if (bufferText.trim() && chunks.length < maxSections) {
    flush();
  }

  return chunks;
}
