/**
 * Seamless Screenshot Stitching Engine
 * Pure client-side HTML5 Canvas image overlap detection & seamless compositing.
 */

export const StitchEngine = {
  /**
   * Extract downscaled grayscale + edge-weighted strip data for fast overlap detection.
   * @param {HTMLImageElement|HTMLCanvasElement} img
   * @param {object} opts
   */
  getImageData(img, cropTop = 0, cropBottom = 0, cropLeft = 0, cropRight = 0) {
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const sx = Math.min(Math.max(0, cropLeft), w - 1);
    const sy = Math.min(Math.max(0, cropTop), h - 1);
    const sw = Math.max(1, w - sx - Math.max(0, cropRight));
    const sh = Math.max(1, h - sy - Math.max(0, cropBottom));

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    return { canvas, ctx, width: sw, height: sh };
  },

  /**
   * Detect vertical overlap between bottom of imgA and top of imgB.
   * Returns { overlap: number, confidence: number (0..1) }
   */
  detectVerticalOverlap(canvasA, canvasB, options = {}) {
    const {
      minOverlap = 16,
      maxOverlapRatio = 0.85,
      ignoreSideMarginRatio = 0.08, // ignore scrollbars on the right & thin borders on the left
      sensitivity = 18, // max average pixel diff (0..255) to be considered a match
    } = options;

    // Normalize width for comparison (downsample to max 320px wide for speed)
    const targetW = Math.min(320, Math.min(canvasA.width, canvasB.width));
    const scaleA = targetW / canvasA.width;
    const scaleB = targetW / canvasB.width;

    const hA = Math.max(1, Math.round(canvasA.height * scaleA));
    const hB = Math.max(1, Math.round(canvasB.height * scaleB));

    const tmpA = document.createElement('canvas');
    tmpA.width = targetW;
    tmpA.height = hA;
    const ctxA = tmpA.getContext('2d', { willReadFrequently: true });
    ctxA.drawImage(canvasA, 0, 0, targetW, hA);
    const dataA = ctxA.getImageData(0, 0, targetW, hA).data;

    const tmpB = document.createElement('canvas');
    tmpB.width = targetW;
    tmpB.height = hB;
    const ctxB = tmpB.getContext('2d', { willReadFrequently: true });
    ctxB.drawImage(canvasB, 0, 0, targetW, hB);
    const dataB = ctxB.getImageData(0, 0, targetW, hB).data;

    const xStart = Math.floor(targetW * ignoreSideMarginRatio);
    const xEnd = Math.ceil(targetW * (1 - ignoreSideMarginRatio));
    const sampleStepX = Math.max(1, Math.floor((xEnd - xStart) / 96));

    // Precompute row variance so we avoid matching pure flat solid-color regions
    const rowStdB = new Float32Array(hB);
    for (let y = 0; y < hB; y++) {
      let sum = 0;
      let sumSq = 0;
      let cnt = 0;
      const rowOffset = y * targetW * 4;
      for (let x = xStart; x < xEnd; x += sampleStepX) {
        const idx = rowOffset + x * 4;
        const lum = 0.299 * dataB[idx] + 0.587 * dataB[idx + 1] + 0.114 * dataB[idx + 2];
        sum += lum;
        sumSq += lum * lum;
        cnt++;
      }
      const mean = sum / Math.max(1, cnt);
      rowStdB[y] = Math.sqrt(Math.max(0, sumSq / Math.max(1, cnt) - mean * mean));
    }

    const scaledMin = Math.max(6, Math.round(minOverlap * scaleB));
    const scaledMax = Math.min(
      hA - 2,
      hB - 2,
      Math.round(Math.min(hA, hB) * maxOverlapRatio)
    );

    if (scaledMax <= scaledMin) {
      return { overlap: 0, confidence: 0 };
    }

    // Coarse search (step 2) then fine search around best candidates
    const evalOverlap = (ov) => {
      const startRowA = hA - ov;
      const rowStep = ov > 80 ? 2 : 1;
      let totalDiff = 0;
      let weightedDiff = 0;
      let totalWeight = 0;
      let sampleRows = 0;
      let texturedRows = 0;

      for (let r = 0; r < ov; r += rowStep) {
        const yA = startRowA + r;
        const yB = r;
        const offA = yA * targetW * 4;
        const offB = yB * targetW * 4;

        let rowDiff = 0;
        let cols = 0;
        for (let x = xStart; x < xEnd; x += sampleStepX) {
          const iA = offA + x * 4;
          const iB = offB + x * 4;
          const dr = Math.abs(dataA[iA] - dataB[iB]);
          const dg = Math.abs(dataA[iA + 1] - dataB[iB + 1]);
          const db = Math.abs(dataA[iA + 2] - dataB[iB + 2]);
          rowDiff += (dr + dg + db) / 3;
          cols++;
        }
        const avgRowDiff = rowDiff / Math.max(1, cols);
        const std = rowStdB[yB];
        // Give textured rows (text, icons, UI elements) higher weight than blank whitespace
        const w = std > 6 ? 1.5 : 0.35;
        if (std > 6) texturedRows++;
        totalDiff += avgRowDiff;
        weightedDiff += avgRowDiff * w;
        totalWeight += w;
        sampleRows++;
      }

      const mae = totalWeight > 0 ? weightedDiff / totalWeight : 255;
      const rawMae = sampleRows > 0 ? totalDiff / sampleRows : 255;
      // Penalize matches that contain almost no texture (solid color bands)
      const textureRatio = texturedRows / Math.max(1, sampleRows);
      const flatPenalty = textureRatio < 0.08 ? 14 : 0;
      // Slight preference for larger valid overlaps to avoid accidental repeating thin lines
      const sizeBonus = Math.min(2.5, (ov / Math.max(1, hB)) * 3.0);
      return {
        score: mae + flatPenalty - sizeBonus,
        mae: Math.min(mae, rawMae),
        textureRatio,
      };
    };

    let bestOv = 0;
    let bestScore = Infinity;
    let bestMae = 255;

    for (let ov = scaledMin; ov <= scaledMax; ov += 2) {
      const res = evalOverlap(ov);
      if (res.score < bestScore) {
        bestScore = res.score;
        bestOv = ov;
        bestMae = res.mae;
      }
    }

    // Refine +/- 3 pixels in scaled space
    const fineStart = Math.max(scaledMin, bestOv - 3);
    const fineEnd = Math.min(scaledMax, bestOv + 3);
    for (let ov = fineStart; ov <= fineEnd; ov++) {
      const res = evalOverlap(ov);
      if (res.score < bestScore) {
        bestScore = res.score;
        bestOv = ov;
        bestMae = res.mae;
      }
    }

    if (bestMae > sensitivity) {
      return { overlap: 0, confidence: 0 };
    }

    // Refine at full resolution around mapped overlap
    const approxFullOv = Math.round(bestOv / scaleB);
    const refined = this.refineVerticalFullRes(canvasA, canvasB, approxFullOv, ignoreSideMarginRatio);
    const finalMae = Math.min(bestMae, refined.mae);

    if (finalMae > sensitivity) {
      return { overlap: 0, confidence: 0 };
    }

    const confidence = Math.max(0, Math.min(1, 1 - finalMae / (sensitivity * 1.4)));
    return { overlap: refined.overlap, confidence };
  },

  refineVerticalFullRes(canvasA, canvasB, approxOv, ignoreSideMarginRatio) {
    const w = Math.min(canvasA.width, canvasB.width);
    const hA = canvasA.height;
    const hB = canvasB.height;
    const searchRadius = Math.max(4, Math.ceil(canvasB.width / 320) * 2);

    const minOv = Math.max(1, approxOv - searchRadius);
    const maxOv = Math.min(hA - 1, hB - 1, approxOv + searchRadius);

    // Grab strips from bottom of A and top of B
    const stripH = Math.min(maxOv + 2, hA, hB);
    const ctxA = canvasA.getContext('2d', { willReadFrequently: true });
    const ctxB = canvasB.getContext('2d', { willReadFrequently: true });

    const dataA = ctxA.getImageData(0, hA - stripH, w, stripH).data;
    const dataB = ctxB.getImageData(0, 0, w, stripH).data;

    const xStart = Math.floor(w * ignoreSideMarginRatio);
    const xEnd = Math.ceil(w * (1 - ignoreSideMarginRatio));
    const stepX = Math.max(1, Math.floor((xEnd - xStart) / 140));

    let bestOv = approxOv;
    let bestMae = Infinity;

    for (let ov = minOv; ov <= maxOv; ov++) {
      const rowStep = Math.max(1, Math.floor(ov / 48));
      let diffSum = 0;
      let count = 0;
      const offsetRowA = stripH - ov;

      for (let r = 0; r < ov; r += rowStep) {
        const yA = offsetRowA + r;
        const yB = r;
        const offA = yA * w * 4;
        const offB = yB * w * 4;
        for (let x = xStart; x < xEnd; x += stepX) {
          const iA = offA + x * 4;
          const iB = offB + x * 4;
          diffSum +=
            (Math.abs(dataA[iA] - dataB[iB]) +
              Math.abs(dataA[iA + 1] - dataB[iB + 1]) +
              Math.abs(dataA[iA + 2] - dataB[iB + 2])) /
            3;
          count++;
        }
      }
      const mae = count > 0 ? diffSum / count : 255;
      if (mae < bestMae) {
        bestMae = mae;
        bestOv = ov;
      }
    }

    return { overlap: bestOv, mae: bestMae };
  },

  /**
   * Detect horizontal overlap between right of canvasA and left of canvasB.
   * Reuses vertical detection by transposing both canvases.
   */
  detectHorizontalOverlap(canvasA, canvasB, options = {}) {
    const tA = this.transposeCanvas(canvasA);
    const tB = this.transposeCanvas(canvasB);
    return this.detectVerticalOverlap(tA, tB, options);
  },

  transposeCanvas(src) {
    const c = document.createElement('canvas');
    c.width = src.height;
    c.height = src.width;
    const ctx = c.getContext('2d');
    ctx.translate(0, 0);
    ctx.transform(0, 1, 1, 0, 0, 0);
    ctx.drawImage(src, 0, 0);
    return c;
  },

  /**
   * Auto-detect fixed header & footer heights shared across consecutive screenshots.
   * Useful for mobile status bars, browser address bars, and bottom navigation bars.
   */
  detectFixedBars(images, direction = 'vertical') {
    if (images.length < 2 || direction !== 'vertical') {
      return { header: 0, footer: 0 };
    }
    const img0 = images[0].img;
    const img1 = images[1].img;
    const w = Math.min(img0.naturalWidth, img1.naturalWidth);
    const h = Math.min(img0.naturalHeight, img1.naturalHeight);
    const maxBar = Math.floor(h * 0.22);

    const c0 = document.createElement('canvas');
    c0.width = w;
    c0.height = h;
    const ctx0 = c0.getContext('2d', { willReadFrequently: true });
    ctx0.drawImage(img0, 0, 0, w, h);
    const d0 = ctx0.getImageData(0, 0, w, h).data;

    const c1 = document.createElement('canvas');
    c1.width = w;
    c1.height = h;
    const ctx1 = c1.getContext('2d', { willReadFrequently: true });
    ctx1.drawImage(img1, 0, 0, w, h);
    const d1 = ctx1.getImageData(0, 0, w, h).data;

    const stepX = Math.max(1, Math.floor(w / 100));
    const isRowSame = (y) => {
      let diff = 0;
      let cnt = 0;
      const off = y * w * 4;
      for (let x = 0; x < w; x += stepX) {
        const i = off + x * 4;
        diff +=
          (Math.abs(d0[i] - d1[i]) +
            Math.abs(d0[i + 1] - d1[i + 1]) +
            Math.abs(d0[i + 2] - d1[i + 2])) /
          3;
        cnt++;
      }
      return diff / Math.max(1, cnt) < 4.5;
    };

    let header = 0;
    for (let y = 0; y < maxBar; y++) {
      if (isRowSame(y)) header = y + 1;
      else break;
    }

    let footer = 0;
    for (let y = 0; y < maxBar; y++) {
      if (isRowSame(h - 1 - y)) footer = y + 1;
      else break;
    }

    // Ignore tiny 1-3px coincidental border matches
    if (header < 8) header = 0;
    if (footer < 8) footer = 0;

    return { header, footer };
  },

  /**
   * Compute overlaps for a list of screenshot items.
   * Each item: { id, img, name, width, height }
   */
  computeStitchPlan(items, settings) {
    const {
      direction = 'vertical',
      mode = 'auto', // 'auto' | 'direct'
      cropTop = 0,
      cropBottom = 0,
      sensitivity = 18,
      maxOverlapRatio = 0.85,
      gap = 0,
      manualOverlaps = {}, // { [pairKey]: number }
    } = settings;

    if (!items.length) {
      return { seams: [], totalWidth: 0, totalHeight: 0, frames: [] };
    }

    // Prepare cropped canvases:
    // Keep top header on first image, keep bottom footer on last image;
    // crop repeated fixed header/footer on inner seams!
    const frames = items.map((item, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === items.length - 1;
      const cTop = direction === 'vertical' && !isFirst ? cropTop : 0;
      const cBot = direction === 'vertical' && !isLast ? cropBottom : 0;
      const cLeft = direction === 'horizontal' && !isFirst ? cropTop : 0;
      const cRight = direction === 'horizontal' && !isLast ? cropBottom : 0;

      const cropped = this.getImageData(item.img, cTop, cBot, cLeft, cRight);
      return {
        id: item.id,
        name: item.name,
        canvas: cropped.canvas,
        width: cropped.width,
        height: cropped.height,
        cropTop: cTop,
        cropBottom: cBot,
      };
    });

    const seams = [];
    for (let i = 0; i < frames.length - 1; i++) {
      const pairKey = `${frames[i].id}_${frames[i + 1].id}`;
      if (mode === 'direct') {
        seams.push({
          index: i,
          pairKey,
          overlap: 0,
          autoOverlap: 0,
          confidence: 1,
          isManual: false,
        });
        continue;
      }

      const detected =
        direction === 'vertical'
          ? this.detectVerticalOverlap(frames[i].canvas, frames[i + 1].canvas, {
              sensitivity,
              maxOverlapRatio,
            })
          : this.detectHorizontalOverlap(frames[i].canvas, frames[i + 1].canvas, {
              sensitivity,
              maxOverlapRatio,
            });

      const hasManual = typeof manualOverlaps[pairKey] === 'number';
      seams.push({
        index: i,
        pairKey,
        overlap: hasManual ? manualOverlaps[pairKey] : detected.overlap,
        autoOverlap: detected.overlap,
        confidence: detected.confidence,
        isManual: hasManual,
      });
    }

    return { frames, seams };
  },

  /**
   * Render final stitched canvas from plan & settings.
   */
  renderStitchedCanvas(plan, settings) {
    const {
      direction = 'vertical',
      align = 'center', // 'start' | 'center' | 'end' | 'stretch'
      bgColor = '#ffffff',
      gap = 0,
      mode = 'auto',
      featherPx = 4, // subtle alpha blend on seam for ultra-seamless join
    } = settings;

    const { frames, seams } = plan;
    if (!frames.length) return null;

    const effectiveGap = mode === 'direct' ? Math.max(0, gap) : 0;

    if (direction === 'vertical') {
      const maxW = Math.max(...frames.map((f) => f.width));
      const targetW = maxW;

      // Compute scaled heights if stretch is selected
      const drawDims = frames.map((f) => {
        if (align === 'stretch' && f.width !== targetW) {
          const scale = targetW / f.width;
          return { w: targetW, h: Math.round(f.height * scale), scale };
        }
        return { w: f.width, h: f.height, scale: 1 };
      });

      let totalH = drawDims[0].h;
      const yPositions = [0];
      for (let i = 1; i < frames.length; i++) {
        const ov = Math.round((seams[i - 1]?.overlap || 0) * drawDims[i].scale);
        const nextY = totalH - ov + effectiveGap;
        yPositions.push(nextY);
        totalH = Math.max(totalH, nextY + drawDims[i].h);
      }

      const out = document.createElement('canvas');
      out.width = targetW;
      out.height = Math.max(1, totalH);
      const ctx = out.getContext('2d');

      // Fill background
      if (bgColor && bgColor !== 'transparent') {
        ctx.fillStyle = bgColor;
        ctx.fillRect(0, 0, out.width, out.height);
      }

      const seamPositions = [];
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const dim = drawDims[i];
        let x = 0;
        if (align === 'center') x = Math.round((targetW - dim.w) / 2);
        else if (align === 'end') x = targetW - dim.w;

        const y = yPositions[i];
        const ov = i > 0 ? Math.round((seams[i - 1]?.overlap || 0) * dim.scale) : 0;

        if (i > 0) {
          seamPositions.push({
            pos: y + Math.round(ov / 2),
            seamStart: y,
            seamEnd: y + ov,
            overlap: seams[i - 1].overlap,
            confidence: seams[i - 1].confidence,
            pairKey: seams[i - 1].pairKey,
            index: i - 1,
          });
        }

        if (i > 0 && ov > 0 && featherPx > 0 && ov > featherPx * 2) {
          // Draw the non-overlapping / second half of overlap with a tiny feathered transition
          const cutOffset = Math.floor(ov / 2);
          const feather = Math.min(featherPx, cutOffset);

          // Draw feathered band via temp canvas
          const bandH = dim.h - (cutOffset - feather);
          if (bandH > 0) {
            const tmp = document.createElement('canvas');
            tmp.width = dim.w;
            tmp.height = bandH;
            const tctx = tmp.getContext('2d');
            tctx.drawImage(
              f.canvas,
              0,
              Math.round((cutOffset - feather) / dim.scale),
              f.width,
              Math.round(bandH / dim.scale),
              0,
              0,
              dim.w,
              bandH
            );
            // Apply linear vertical fade-in on top `feather` pixels in a single destination-in pass
            tctx.globalCompositeOperation = 'destination-in';
            const grad = tctx.createLinearGradient(0, 0, 0, bandH);
            const stop = Math.min(1, feather / Math.max(1, bandH));
            grad.addColorStop(0, 'rgba(0,0,0,0)');
            grad.addColorStop(stop, 'rgba(0,0,0,1)');
            grad.addColorStop(1, 'rgba(0,0,0,1)');
            tctx.fillStyle = grad;
            tctx.fillRect(0, 0, dim.w, bandH);

            ctx.drawImage(tmp, x, y + cutOffset - feather);
          }
        } else {
          ctx.drawImage(f.canvas, x, y, dim.w, dim.h);
        }
      }

      return { canvas: out, seamPositions };
    } else {
      // Horizontal stitching
      const maxH = Math.max(...frames.map((f) => f.height));
      const targetH = maxH;

      const drawDims = frames.map((f) => {
        if (align === 'stretch' && f.height !== targetH) {
          const scale = targetH / f.height;
          return { w: Math.round(f.width * scale), h: targetH, scale };
        }
        return { w: f.width, h: f.height, scale: 1 };
      });

      let totalW = drawDims[0].w;
      const xPositions = [0];
      for (let i = 1; i < frames.length; i++) {
        const ov = Math.round((seams[i - 1]?.overlap || 0) * drawDims[i].scale);
        const nextX = totalW - ov + effectiveGap;
        xPositions.push(nextX);
        totalW = Math.max(totalW, nextX + drawDims[i].w);
      }

      const out = document.createElement('canvas');
      out.width = Math.max(1, totalW);
      out.height = targetH;
      const ctx = out.getContext('2d');

      if (bgColor && bgColor !== 'transparent') {
        ctx.fillStyle = bgColor;
        ctx.fillRect(0, 0, out.width, out.height);
      }

      const seamPositions = [];
      for (let i = 0; i < frames.length; i++) {
        const f = frames[i];
        const dim = drawDims[i];
        let y = 0;
        if (align === 'center') y = Math.round((targetH - dim.h) / 2);
        else if (align === 'end') y = targetH - dim.h;

        const x = xPositions[i];
        const ov = i > 0 ? Math.round((seams[i - 1]?.overlap || 0) * dim.scale) : 0;

        if (i > 0) {
          seamPositions.push({
            pos: x + Math.round(ov / 2),
            seamStart: x,
            seamEnd: x + ov,
            overlap: seams[i - 1].overlap,
            confidence: seams[i - 1].confidence,
            pairKey: seams[i - 1].pairKey,
            index: i - 1,
          });
        }

        if (i > 0 && ov > 0 && featherPx > 0 && ov > featherPx * 2) {
          const cutOffset = Math.floor(ov / 2);
          const feather = Math.min(featherPx, cutOffset);
          const bandW = dim.w - (cutOffset - feather);
          if (bandW > 0) {
            const tmp = document.createElement('canvas');
            tmp.width = bandW;
            tmp.height = dim.h;
            const tctx = tmp.getContext('2d');
            tctx.drawImage(
              f.canvas,
              Math.round((cutOffset - feather) / dim.scale),
              0,
              Math.round(bandW / dim.scale),
              f.height,
              0,
              0,
              bandW,
              dim.h
            );
            tctx.globalCompositeOperation = 'destination-in';
            const grad = tctx.createLinearGradient(0, 0, bandW, 0);
            const stop = Math.min(1, feather / Math.max(1, bandW));
            grad.addColorStop(0, 'rgba(0,0,0,0)');
            grad.addColorStop(stop, 'rgba(0,0,0,1)');
            grad.addColorStop(1, 'rgba(0,0,0,1)');
            tctx.fillStyle = grad;
            tctx.fillRect(0, 0, bandW, dim.h);
            ctx.drawImage(tmp, x + cutOffset - feather, y);
          }
        } else {
          ctx.drawImage(f.canvas, x, y, dim.w, dim.h);
        }
      }

      return { canvas: out, seamPositions };
    }
  },
};
