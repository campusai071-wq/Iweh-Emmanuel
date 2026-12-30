import { describe, expect, it } from "vitest";
import zlib from "node:zlib";
import {
  chunkExtractedPages,
  detectDocumentFormat,
  extractDocumentContent,
  extractDocxText,
  extractPdfPages,
  extractPlainText,
} from "./documentTextExtractor.js";

/**
 * Generates a minimal valid multi-page PDF 1.4 buffer.
 * Pass `null` for a page to represent a blank/scanned image-only page.
 */
function buildTestPdf(pageTexts: Array<string | null>): Buffer {
  const objects: string[] = [];
  const addObj = (body: string) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = addObj(""); // placeholder 1
  const pagesId = addObj(""); // placeholder 2
  const fontId = addObj("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  const pageIds: number[] = [];
  for (const text of pageTexts) {
    const escaped = text
      ? text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)")
      : "";
    const streamContent = text
      ? `BT /F1 12 Tf 50 750 Td (${escaped}) Tj ET`
      : "";
    const contentId = addObj(
      `<< /Length ${Buffer.byteLength(streamContent, "utf8")} >>\nstream\n${streamContent}\nendstream`
    );
    const pageId = addObj(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    pageIds.push(pageId);
  }

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [0];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(Buffer.byteLength(pdf, "utf8"));
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = Buffer.byteLength(pdf, "utf8");
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, "utf8");
}

/**
 * Generates a minimal valid OOXML .docx ZIP buffer with a single deflated word/document.xml entry.
 */
function buildTestDocx(documentXml: string): Buffer {
  const filename = Buffer.from("word/document.xml", "utf8");
  const uncompressed = Buffer.from(documentXml, "utf8");
  const compressed = zlib.deflateRawSync(uncompressed);

  const localHeader = Buffer.alloc(30);
  localHeader.writeUInt32LE(0x04034b50, 0);
  localHeader.writeUInt16LE(20, 4);
  localHeader.writeUInt16LE(0, 6);
  localHeader.writeUInt16LE(8, 8); // deflate
  localHeader.writeUInt16LE(0, 10);
  localHeader.writeUInt16LE(0, 12);
  localHeader.writeUInt32LE(0, 14); // crc unused by reader
  localHeader.writeUInt32LE(compressed.length, 18);
  localHeader.writeUInt32LE(uncompressed.length, 22);
  localHeader.writeUInt16LE(filename.length, 26);
  localHeader.writeUInt16LE(0, 28);

  const cdHeader = Buffer.alloc(46);
  cdHeader.writeUInt32LE(0x02014b50, 0);
  cdHeader.writeUInt16LE(20, 4);
  cdHeader.writeUInt16LE(20, 6);
  cdHeader.writeUInt16LE(0, 8);
  cdHeader.writeUInt16LE(8, 10);
  cdHeader.writeUInt16LE(0, 12);
  cdHeader.writeUInt16LE(0, 14);
  cdHeader.writeUInt32LE(0, 16);
  cdHeader.writeUInt32LE(compressed.length, 20);
  cdHeader.writeUInt32LE(uncompressed.length, 24);
  cdHeader.writeUInt16LE(filename.length, 28);
  cdHeader.writeUInt16LE(0, 30);
  cdHeader.writeUInt16LE(0, 32);
  cdHeader.writeUInt16LE(0, 34);
  cdHeader.writeUInt16LE(0, 36);
  cdHeader.writeUInt32LE(0, 38);
  cdHeader.writeUInt32LE(0, 42);

  const cdOffset = localHeader.length + filename.length + compressed.length;
  const cdSize = cdHeader.length + filename.length;

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(cdSize, 12);
  eocd.writeUInt32LE(cdOffset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([localHeader, filename, compressed, cdHeader, filename, eocd]);
}

describe("api/documentTextExtractor.ts", () => {
  it("detects supported formats accurately", () => {
    expect(detectDocumentFormat("application/pdf", "cutoff.pdf")).toBe("pdf");
    expect(detectDocumentFormat(null, "memo.DOCX")).toBe("docx");
    expect(detectDocumentFormat("text/plain", "notes.txt")).toBe("txt");
    expect(detectDocumentFormat("image/png", "scan.png")).toBe("image");
    expect(detectDocumentFormat("application/octet-stream", "archive.bin")).toBe("unsupported");
  });

  it("extracts multi-page PDF preserving exact page numbers and flagging scanned pages for OCR", async () => {
    const pdf = buildTestPdf([
      "UNILAG 2024/2025 Merit Cutoff for Computer Science is 78.5 aggregate points.",
      null, // blank / scanned page
      "Medicine and Surgery merit admission cutoff for 2024/2025 is 82.0 aggregate points.",
    ]);

    const result = await extractPdfPages(pdf);
    expect(result.format).toBe("pdf");
    expect(result.status).toBe("partial");
    expect(result.ocrImplemented).toBe(false);
    expect(result.totalPages).toBe(3);
    expect(result.extractedPageCount).toBe(2);
    expect(result.pagesNeedingOcr).toEqual([2]);
    expect(result.pages[0].pageNumber).toBe(1);
    expect(result.pages[0].text).toContain("Computer Science");
    expect(result.pages[1].pageNumber).toBe(2);
    expect(result.pages[1].requiresOcr).toBe(true);
    expect(result.pages[2].pageNumber).toBe(3);
    expect(result.pages[2].text).toContain("82.0");

    const sections = chunkExtractedPages(result.pages);
    expect(sections).toHaveLength(1);
    expect(sections[0].pageRange).toEqual([1, 3]);
    expect(sections[0].text).toContain("[PAGE 1]");
    expect(sections[0].text).toContain("[PAGE 3]");
    expect(sections[0].text).not.toContain("[PAGE 2]");
  });

  it("reports needs_ocr honestly for all-scanned PDFs and image uploads", async () => {
    const scannedPdf = buildTestPdf([null, null]);
    const pdfRes = await extractPdfPages(scannedPdf);
    expect(pdfRes.status).toBe("needs_ocr");
    expect(pdfRes.ocrImplemented).toBe(false);
    expect(pdfRes.pagesNeedingOcr).toEqual([1, 2]);
    expect(pdfRes.extractedPageCount).toBe(0);

    const imgRes = await extractDocumentContent(Buffer.from([0x89, 0x50, 0x4e, 0x47]), "image/png", "scan.png");
    expect(imgRes.format).toBe("image");
    expect(imgRes.status).toBe("needs_ocr");
    expect(imgRes.ocrImplemented).toBe(false);
    expect(imgRes.pagesNeedingOcr).toEqual([1]);
  });

  it("extracts DOCX text across explicit page breaks and decodes XML entities", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
        <w:body>
          <w:p><w:r><w:t>JAMB &amp; NUC 2024/2025 National Quota Report: 750,000 candidates applied.</w:t></w:r></w:p>
          <w:p><w:r><w:br w:type="page"/></w:r></w:p>
          <w:p><w:r><w:t>FUTA Engineering merit cutoff mark was 68.4 for the 2024/2025 session.</w:t></w:r></w:p>
        </w:body>
      </w:document>`;
    const docx = buildTestDocx(xml);
    const res = extractDocxText(docx);
    expect(res.format).toBe("docx");
    expect(res.status).toBe("extracted");
    expect(res.pageBreakMode).toBe("markers");
    expect(res.totalPages).toBe(2);
    expect(res.pages[0].text).toContain("JAMB & NUC");
    expect(res.pages[1].pageNumber).toBe(2);
    expect(res.pages[1].text).toContain("68.4");
  });

  it("extracts plain text with form-feed page breaks and rejects empty/binary files", () => {
    const txt = Buffer.from("\uFEFFPage one cutoff is 70.0 for Law.\fPage two quota is 120 slots.", "utf8");
    const res = extractPlainText(txt);
    expect(res.status).toBe("extracted");
    expect(res.pageBreakMode).toBe("markers");
    expect(res.totalPages).toBe(2);
    expect(res.pages[0].text).toContain("70.0");
    expect(res.pages[1].text).toContain("120 slots");

    expect(extractPlainText(Buffer.from("   \n\t ")).status).toBe("failed");
    expect(extractPlainText(Buffer.from([0x41, 0x00, 0x42])).status).toBe("failed");
  });

  it("fails explicitly on empty, corrupted PDF, corrupted DOCX, and unsupported files", async () => {
    expect((await extractPdfPages(Buffer.alloc(0))).status).toBe("failed");
    expect((await extractPdfPages(Buffer.from("%PDF-broken-garbage"))).status).toBe("failed");
    expect(extractDocxText(Buffer.from("not-a-zip-file")).status).toBe("failed");
    expect(
      (await extractDocumentContent(Buffer.from("xyz"), "application/x-custom", "file.xyz")).status
    ).toBe("unsupported_format");
  });
});
