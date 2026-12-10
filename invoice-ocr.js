/*
  invoice-ocr.js — OCR fallback for invoices whose PDF text isn't extractable
  (embedded subset fonts with no ToUnicode map — e.g. the NeoTokyo invoice
  generator).

  Split across the two Electron processes, because neither can do it alone:
    • RENDERER (this file): pdf.js rasterises each page to a Chromium canvas.
      (Rendering needs a real canvas, which the main process doesn't have.)
    • MAIN process ('invoice:ocr-images' IPC): tesseract.js reads the page
      images. (OCR needs Node worker_threads, which the renderer's V8 forbids —
      "The V8 platform ... does not support creating Workers".)

  Everything is bundled offline (assets/ocr/ + vendor/pdfjs + node_modules), so
  a shop PC just runs the installed app — no Python, no downloads, no install.

  Security #3 (Dec 2026): the window has no Node. This file works on the PDF's
  BYTES (the main process reads a picked file; a dropped file is read in the
  page), uses the browser build of pdf.js (vendor/pdfjs/pdf.min.js, loaded by
  index.html as window.pdfjsLib) with its own worker, and sends PNG bytes.
*/
(function () {
  function ipc() { try { return require('electron').ipcRenderer; } catch (e) { return null; } }

  function lib() {
    var L = typeof window !== 'undefined' ? window.pdfjsLib : null;
    if (!L) throw new Error('The PDF reader is missing from this build.');
    // Relative to index.html: vendor/pdfjs ships next to it (and in app.asar).
    try { L.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js'; } catch (e) { /* older build */ }
    return L;
  }

  // Render every page of the PDF to a canvas element (renderer / Chromium).
  async function renderPdfToCanvases(fileData, scale) {
    var pdfjsLib = lib();
    var doc = await pdfjsLib.getDocument({ data: fileData, isEvalSupported: false }).promise;
    var canvases = [];
    for (var p = 1; p <= doc.numPages; p++) {
      var page = await doc.getPage(p);
      var viewport = page.getViewport({ scale: scale || 2.5 });
      var canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: viewport }).promise;
      canvases.push(canvas);
    }
    return canvases;
  }

  function canvasToPngBytes(canvas) {
    return new Promise(function (resolve, reject) {
      canvas.toBlob(function (blob) {
        if (!blob) { reject(new Error('A page could not be turned into an image.')); return; }
        blob.arrayBuffer().then(function (ab) { resolve(new Uint8Array(ab)); }, reject);
      }, 'image/png');
    });
  }

  // Public: OCR a PDF's bytes (Uint8Array) -> text. onProgress(statusStr, progress0to1|null).
  async function extractTextByOcr(pdfBytes, onProgress) {
    var ipcRenderer = ipc();
    if (!ipcRenderer) throw new Error('Reading scanned invoices works in the installed app only.');
    // pdf.js may take over (detach) the buffer it is given: hand it a copy.
    var data = new Uint8Array(pdfBytes);
    if (onProgress) onProgress('rendering pages', null);
    var canvases = await renderPdfToCanvases(data, 2.5);
    var images = [];
    for (var i = 0; i < canvases.length; i++) images.push(await canvasToPngBytes(canvases[i]));

    if (onProgress) onProgress('starting OCR engine', null);
    // Stream per-page/engine progress from the main process while it OCRs.
    var progHandler = function (_e, m) { if (onProgress && m) onProgress(m.status, m.progress); };
    ipcRenderer.on('invoice:ocr-progress', progHandler);
    try {
      var res = await ipcRenderer.invoke('invoice:ocr-images', images);
      if (!res || !res.ok) throw new Error(res && res.error ? res.error : 'OCR failed in main process');
      return res.text;
    } finally {
      ipcRenderer.removeListener('invoice:ocr-progress', progHandler);
    }
  }

  // Heuristic: does extracted text carry enough real characters to trust it,
  // or is it empty / glyph garbage (control chars) → OCR needed.
  function textIsUsable(text) {
    if (!text) return false;
    var alnum = (text.match(/[A-Za-z0-9]/g) || []).length;
    return alnum >= 40;
  }

  var api = {
    extractTextByOcr: extractTextByOcr,
    renderPdfToCanvases: renderPdfToCanvases,
    textIsUsable: textIsUsable
  };
  if (typeof window !== 'undefined') window.NeoQcInvoiceOcr = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
