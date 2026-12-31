/**
 * Multi-format Exporter (PNG, JPEG, WebP, BMP, PDF Single-Page & Multi-Page A4)
 * Pure client-side, zero external dependencies.
 */

export const Exporter = {
  /**
   * Convert canvas to Blob in the requested format.
   * @param {HTMLCanvasElement} canvas
   * @param {string} format - 'png' | 'jpeg' | 'webp' | 'bmp' | 'pdf' | 'pdf-a4'
   * @param {number} quality - 0.1 .. 1.0 (for jpeg, webp, pdf)
   * @returns {Promise<{ blob: Blob, ext: string, mime: string }>}
   */
  async exportCanvas(canvas, format = 'png', quality = 0.92) {
    switch (format) {
      case 'png':
        return {
          blob: await this.canvasToBlob(canvas, 'image/png'),
          ext: 'png',
          mime: 'image/png',
        };
      case 'jpeg':
        return {
          blob: await this.canvasToBlob(this.flattenCanvas(canvas, '#ffffff'), 'image/jpeg', quality),
          ext: 'jpg',
          mime: 'image/jpeg',
        };
      case 'webp':
        return {
          blob: await this.canvasToBlob(canvas, 'image/webp', quality),
          ext: 'webp',
          mime: 'image/webp',
        };
      case 'bmp':
        return {
          blob: this.canvasToBMPBlob(this.flattenCanvas(canvas, '#ffffff')),
          ext: 'bmp',
          mime: 'image/bmp',
        };
      case 'pdf':
        return {
          blob: await this.canvasToPDFBlob(canvas, { mode: 'single', quality }),
          ext: 'pdf',
          mime: 'application/pdf',
        };
      case 'pdf-a4':
        return {
          blob: await this.canvasToPDFBlob(canvas, { mode: 'a4-pages', quality }),
          ext: 'pdf',
          mime: 'application/pdf',
        };
      default:
        throw new Error(`Unsupported format: ${format}`);
    }
  },

  canvasToBlob(canvas, mime, quality) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to encode image'));
        },
        mime,
        quality
      );
    });
  },

  flattenCanvas(srcCanvas, bgColor = '#ffffff') {
    const c = document.createElement('canvas');
    c.width = srcCanvas.width;
    c.height = srcCanvas.height;
    const ctx = c.getContext('2d');
    ctx.fillStyle = bgColor;
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(srcCanvas, 0, 0);
    return c;
  },

  /**
   * Encode canvas as uncompressed 24-bit Windows BMP.
   */
  canvasToBMPBlob(canvas) {
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const imgData = ctx.getImageData(0, 0, w, h).data;

    const rowStride = Math.ceil((w * 3) / 4) * 4;
    const pixelDataSize = rowStride * h;
    const fileSize = 54 + pixelDataSize;
    const buffer = new ArrayBuffer(fileSize);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);

    // BITMAPFILEHEADER (14 bytes)
    view.setUint16(0, 0x4d42, true); // 'BM'
    view.setUint32(2, fileSize, true);
    view.setUint32(6, 0, true);
    view.setUint32(10, 54, true);

    // BITMAPINFOHEADER (40 bytes)
    view.setUint32(14, 40, true);
    view.setInt32(18, w, true);
    view.setInt32(22, h, true); // bottom-up
    view.setUint16(26, 1, true);
    view.setUint16(28, 24, true);
    view.setUint32(30, 0, true);
    view.setUint32(34, pixelDataSize, true);
    view.setInt32(38, 2835, true); // 72 DPI
    view.setInt32(42, 2835, true);
    view.setUint32(46, 0, true);
    view.setUint32(50, 0, true);

    let dstOffset = 54;
    for (let y = h - 1; y >= 0; y--) {
      const srcRow = y * w * 4;
      let p = dstOffset;
      for (let x = 0; x < w; x++) {
        const si = srcRow + x * 4;
        bytes[p++] = imgData[si + 2]; // B
        bytes[p++] = imgData[si + 1]; // G
        bytes[p++] = imgData[si];     // R
      }
      dstOffset += rowStride;
    }

    return new Blob([buffer], { type: 'image/bmp' });
  },

  /**
   * Minimal pure-JS PDF 1.4 generator that embeds JPEG slices natively (/DCTDecode).
   * Supports:
   *  - 'single': one continuous custom-sized page matching the stitched image
   *  - 'a4-pages': auto-splits tall images cleanly across multiple A4 pages
   */
  async canvasToPDFBlob(canvas, { mode = 'single', quality = 0.92 } = {}) {
    const flat = this.flattenCanvas(canvas, '#ffffff');
    const pages = [];

    if (mode === 'a4-pages') {
      // A4 in PDF points (72 pt = 1 inch): 595.28 x 841.89
      const pageW = 595.28;
      const pageH = 841.89;
      const margin = 24;
      const contentW = pageW - margin * 2;
      const contentH = pageH - margin * 2;

      const scale = contentW / flat.width;
      const slicePxH = Math.max(1, Math.floor(contentH / scale));

      for (let y = 0; y < flat.height; y += slicePxH) {
        const h = Math.min(slicePxH, flat.height - y);
        const sliceCanvas = document.createElement('canvas');
        sliceCanvas.width = flat.width;
        sliceCanvas.height = h;
        const sctx = sliceCanvas.getContext('2d');
        sctx.fillStyle = '#ffffff';
        sctx.fillRect(0, 0, sliceCanvas.width, sliceCanvas.height);
        sctx.drawImage(flat, 0, y, flat.width, h, 0, 0, flat.width, h);

        const jpgBlob = await this.canvasToBlob(sliceCanvas, 'image/jpeg', quality);
        const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
        const drawH = h * scale;
        pages.push({
          pageW,
          pageH,
          drawX: margin,
          drawY: pageH - margin - drawH,
          drawW: contentW,
          drawH,
          imgW: sliceCanvas.width,
          imgH: sliceCanvas.height,
          jpgBytes,
        });
      }
    } else {
      // Single continuous page (72pt / 96px = 0.75 pt per px, capped to PDF spec max 14400pt)
      const ptPerPx = 0.75;
      let pageW = flat.width * ptPerPx;
      let pageH = flat.height * ptPerPx;
      const maxPt = 14400;
      if (pageW > maxPt || pageH > maxPt) {
        const ratio = Math.min(maxPt / pageW, maxPt / pageH);
        pageW *= ratio;
        pageH *= ratio;
      }
      const jpgBlob = await this.canvasToBlob(flat, 'image/jpeg', quality);
      const jpgBytes = new Uint8Array(await jpgBlob.arrayBuffer());
      pages.push({
        pageW,
        pageH,
        drawX: 0,
        drawY: 0,
        drawW: pageW,
        drawH: pageH,
        imgW: flat.width,
        imgH: flat.height,
        jpgBytes,
      });
    }

    return this.buildPDFDocument(pages);
  },

  buildPDFDocument(pages) {
    const enc = new TextEncoder();
    const chunks = [];
    const offsets = [];
    let byteLen = 0;

    const pushStr = (str) => {
      const b = enc.encode(str);
      chunks.push(b);
      byteLen += b.length;
    };
    const pushBytes = (bytes) => {
      chunks.push(bytes);
      byteLen += bytes.length;
    };

    // Header
    pushStr('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

    // Object numbering:
    // 1: Catalog
    // 2: Pages
    // For each page i (0..n-1):
    //   3 + i*3     : Page object
    //   3 + i*3 + 1 : Image XObject
    //   3 + i*3 + 2 : Content stream
    const startObj = (id) => {
      offsets[id] = byteLen;
      pushStr(`${id} 0 obj\n`);
    };

    // 1: Catalog
    startObj(1);
    pushStr('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    // 2: Pages
    const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
    startObj(2);
    pushStr(`<< /Type /Pages /Kids [ ${kids} ] /Count ${pages.length} >>\nendobj\n`);

    pages.forEach((p, i) => {
      const pageObjId = 3 + i * 3;
      const imgObjId = pageObjId + 1;
      const contentObjId = pageObjId + 2;

      // Page object
      startObj(pageObjId);
      pushStr(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.pageW.toFixed(2)} ${p.pageH.toFixed(2)}] ` +
          `/Resources << /XObject << /Im0 ${imgObjId} 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`
      );

      // Image XObject
      startObj(imgObjId);
      pushStr(
        `<< /Type /XObject /Subtype /Image /Width ${p.imgW} /Height ${p.imgH} ` +
          `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpgBytes.length} >>\nstream\n`
      );
      pushBytes(p.jpgBytes);
      pushStr('\nendstream\nendobj\n');

      // Content stream
      const streamStr = `q\n${p.drawW.toFixed(2)} 0 0 ${p.drawH.toFixed(2)} ${p.drawX.toFixed(2)} ${p.drawY.toFixed(2)} cm\n/Im0 Do\nQ\n`;
      const streamBytes = enc.encode(streamStr);
      startObj(contentObjId);
      pushStr(`<< /Length ${streamBytes.length} >>\nstream\n`);
      pushBytes(streamBytes);
      pushStr('endstream\nendobj\n');
    });

    // Cross-reference table
    const xrefOffset = byteLen;
    const totalObjs = 2 + pages.length * 3;
    pushStr(`xref\n0 ${totalObjs + 1}\n`);
    pushStr('0000000000 65535 f \n');
    for (let id = 1; id <= totalObjs; id++) {
      const off = String(offsets[id]).padStart(10, '0');
      pushStr(`${off} 00000 n \n`);
    }

    pushStr(
      `trailer\n<< /Size ${totalObjs + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`
    );

    return new Blob(chunks, { type: 'application/pdf' });
  },

  formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  },
};
