/* ============================================================================
 *  pdfExtract.ts  —  the "Textract" step, done for real in the browser.
 *  Loads pdf.js on demand and pulls plain text out of an uploaded PDF.
 *  Exposes extractPdfText(file) -> Promise<string>.
 *  Non-PDF files are read as plain text; failures resolve to '' so the flow
 *  never hard-crashes (the analyzer falls back to a heuristic).
 * ========================================================================== */

const PDFJS_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
const PDFJS_WORK = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

interface PdfTextItem {
  str: string;
}
interface PdfPage {
  getTextContent: () => Promise<{ items: PdfTextItem[] }>;
}
interface PdfDocument {
  numPages: number;
  getPage: (n: number) => Promise<PdfPage>;
}
interface PdfJsLib {
  GlobalWorkerOptions: { workerSrc: string };
  getDocument: (opts: { data: ArrayBuffer }) => { promise: Promise<PdfDocument> };
}

function getPdfJs(): PdfJsLib | undefined {
  return (window as unknown as { pdfjsLib?: PdfJsLib }).pdfjsLib;
}

let loader: Promise<PdfJsLib> | null = null;
function loadPdfJs(): Promise<PdfJsLib> {
  const existing = getPdfJs();
  if (existing) return Promise.resolve(existing);
  if (loader) return loader;
  loader = new Promise<PdfJsLib>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = PDFJS_SRC;
    s.onload = () => {
      const lib = getPdfJs();
      if (!lib) return reject(new Error('pdf.js failed to load'));
      try {
        lib.GlobalWorkerOptions.workerSrc = PDFJS_WORK;
      } catch {
        /* ignore */
      }
      resolve(lib);
    };
    s.onerror = () => reject(new Error('pdf.js failed to load'));
    document.head.appendChild(s);
  });
  return loader;
}

export async function extractPdfText(file: File | null): Promise<string> {
  if (!file) return '';
  const isPdf = /pdf$/i.test(file.type) || /\.pdf$/i.test(file.name || '');
  if (!isPdf) {
    try {
      return await file.text();
    } catch {
      return '';
    }
  }
  try {
    const pdfjsLib = await loadPdfJs();
    const buf = await file.arrayBuffer();
    const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    let out = '';
    const max = Math.min(pdf.numPages, 6);
    for (let i = 1; i <= max; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      out += content.items.map((it) => it.str).join(' ') + '\n';
    }
    return out.trim();
  } catch {
    try {
      return await file.text();
    } catch {
      return '';
    }
  }
}
