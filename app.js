import { StitchEngine } from './stitcher.js';
import { Exporter } from './exporter.js';

const state = {
  items: [], // { id, name, url, img, width, height }
  direction: 'vertical', // 'vertical' | 'horizontal'
  mode: 'auto', // 'auto' | 'direct'
  cropTop: 0,
  cropBottom: 0,
  sensitivity: 18,
  featherPx: 4,
  gap: 0,
  align: 'center',
  bgColor: '#ffffff',
  manualOverlaps: {}, // { pairKey: overlapPx }
  format: 'png',
  quality: 0.92,
  zoom: 'fit', // 'fit' | number (0.2 .. 2.0)
  showSeams: true,
  lastPlan: null,
  lastResult: null, // { canvas, seamPositions }
};

let nextId = 1;
let renderTimer = null;
let sizeEstTimer = null;
let toastTimer = null;
let dragIndex = null;

// DOM elements
const $ = (id) => document.getElementById(id);
const els = {
  dropzone: $('dropzone'),
  fileInput: $('fileInput'),
  imageList: $('imageList'),
  countBadge: $('countBadge'),
  emptyState: $('emptyState'),
  canvasWrapper: $('canvasWrapper'),
  previewCanvas: $('previewCanvas'),
  previewContainer: $('previewContainer'),
  seamOverlay: $('seamOverlay'),
  dimBadge: $('dimBadge'),
  statusText: $('statusText'),
  zoomLabel: $('zoomLabel'),
  chkShowSeams: $('chkShowSeams'),
  btnCopy: $('btnCopy'),
  btnDownload: $('btnDownload'),
  btnDemo: $('btnDemo'),
  btnEmptyDemo: $('btnEmptyDemo'),
  btnEmptyPick: $('btnEmptyPick'),
  btnSortName: $('btnSortName'),
  btnReverse: $('btnReverse'),
  btnClearAll: $('btnClearAll'),
  btnZoomOut: $('btnZoomOut'),
  btnZoomIn: $('btnZoomIn'),
  btnZoomFit: $('btnZoomFit'),
  btnTheme: $('btnTheme'),
  iconSun: $('iconSun'),
  iconMoon: $('iconMoon'),
  btnAutoBars: $('btnAutoBars'),
  inputCropTop: $('inputCropTop'),
  inputCropBottom: $('inputCropBottom'),
  lblCropTop: $('lblCropTop'),
  lblCropBottom: $('lblCropBottom'),
  rangeSensitivity: $('rangeSensitivity'),
  valSensitivity: $('valSensitivity'),
  rangeFeather: $('rangeFeather'),
  valFeather: $('valFeather'),
  rangeGap: $('rangeGap'),
  valGap: $('valGap'),
  selectAlign: $('selectAlign'),
  inputBgColor: $('inputBgColor'),
  autoSettingsGroup: $('autoSettingsGroup'),
  directSettingsGroup: $('directSettingsGroup'),
  seamSection: $('seamSection'),
  seamControls: $('seamControls'),
  btnResetSeams: $('btnResetSeams'),
  formatGrid: $('formatGrid'),
  qualityField: $('qualityField'),
  rangeQuality: $('rangeQuality'),
  valQuality: $('valQuality'),
  inputFilename: $('inputFilename'),
  extPreview: $('extPreview'),
  estSize: $('estSize'),
  toast: $('toast'),
};

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2600);
}

// File Loading
function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({
        id: `img_${nextId++}`,
        name: file.name || `screenshot-${nextId}.png`,
        url,
        img,
        width: img.naturalWidth,
        height: img.naturalHeight,
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(`無法讀取圖片：${file.name}`));
    };
    img.src = url;
  });
}

async function addFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.type.startsWith('image/'));
  if (!files.length) {
    showToast('請選擇圖片檔案 (PNG, JPG, WebP 等)');
    return;
  }
  const loaded = [];
  for (const file of files) {
    try {
      loaded.push(await loadImageFile(file));
    } catch (e) {
      showToast(e.message);
    }
  }
  if (!loaded.length) return;
  state.items.push(...loaded);
  renderImageList();
  scheduleStitch();
  showToast(`已新增 ${loaded.length} 張截圖`);
}

// Render Sidebar Image List
function renderImageList() {
  els.countBadge.textContent = String(state.items.length);
  els.imageList.innerHTML = '';

  state.items.forEach((item, idx) => {
    const li = document.createElement('li');
    li.className = 'image-item';
    li.draggable = true;
    li.dataset.index = String(idx);

    li.innerHTML = `
      <span class="item-index">${idx + 1}</span>
      <img class="item-thumb" src="${item.url}" alt="" />
      <div class="item-info">
        <div class="item-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</div>
        <div class="item-dim">${item.width} × ${item.height}</div>
      </div>
      <div class="item-actions">
        <div class="item-btn-row">
          <button class="mini-icon-btn" data-act="up" title="上移" ${idx === 0 ? 'disabled' : ''}>↑</button>
          <button class="mini-icon-btn" data-act="down" title="下移" ${idx === state.items.length - 1 ? 'disabled' : ''}>↓</button>
          <button class="mini-icon-btn danger" data-act="remove" title="移除">✕</button>
        </div>
      </div>
    `;

    li.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === 'up' && idx > 0) {
        [state.items[idx - 1], state.items[idx]] = [state.items[idx], state.items[idx - 1]];
      } else if (act === 'down' && idx < state.items.length - 1) {
        [state.items[idx + 1], state.items[idx]] = [state.items[idx], state.items[idx + 1]];
      } else if (act === 'remove') {
        URL.revokeObjectURL(item.url);
        state.items.splice(idx, 1);
      }
      renderImageList();
      scheduleStitch();
    });

    // Drag to reorder
    li.addEventListener('dragstart', () => {
      dragIndex = idx;
      li.classList.add('dragging');
    });
    li.addEventListener('dragend', () => {
      li.classList.remove('dragging');
      dragIndex = null;
      document.querySelectorAll('.image-item.drag-target').forEach((n) => n.classList.remove('drag-target'));
    });
    li.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (dragIndex !== null && dragIndex !== idx) {
        li.classList.add('drag-target');
      }
    });
    li.addEventListener('dragleave', () => li.classList.remove('drag-target'));
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      li.classList.remove('drag-target');
      if (dragIndex === null || dragIndex === idx) return;
      const [moved] = state.items.splice(dragIndex, 1);
      state.items.splice(idx, 0, moved);
      renderImageList();
      scheduleStitch();
    });

    els.imageList.appendChild(li);
  });
}

function escapeHtml(str) {
  return str.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Stitch & Render Pipeline
function scheduleStitch(immediate = false) {
  clearTimeout(renderTimer);
  if (immediate) {
    runStitch();
  } else {
    renderTimer = setTimeout(runStitch, 60);
  }
}

function runStitch() {
  if (!state.items.length) {
    state.lastPlan = null;
    state.lastResult = null;
    els.emptyState.style.display = '';
    els.canvasWrapper.style.display = 'none';
    els.seamSection.style.display = 'none';
    els.dimBadge.textContent = '— × — px';
    els.estSize.textContent = '—';
    els.btnDownload.disabled = true;
    els.btnCopy.disabled = true;
    els.statusText.textContent = '就緒 — 請新增至少 2 張截圖開始拼接';
    return;
  }

  const t0 = performance.now();
  els.statusText.textContent = '正在分析重疊區域並拼接...';

  const plan = StitchEngine.computeStitchPlan(state.items, state);
  const result = StitchEngine.renderStitchedCanvas(plan, state);
  const elapsed = Math.round(performance.now() - t0);

  state.lastPlan = plan;
  state.lastResult = result;

  // Draw onto visible preview canvas
  const out = result.canvas;
  els.previewCanvas.width = out.width;
  els.previewCanvas.height = out.height;
  const ctx = els.previewCanvas.getContext('2d');
  ctx.clearRect(0, 0, out.width, out.height);
  ctx.drawImage(out, 0, 0);

  els.emptyState.style.display = 'none';
  els.canvasWrapper.style.display = 'inline-block';
  els.dimBadge.textContent = `${out.width} × ${out.height} px`;
  els.btnDownload.disabled = false;
  els.btnCopy.disabled = false;

  applyZoom();
  renderSeamOverlay();
  renderSeamControls();
  scheduleSizeEstimate();

  const totalOverlap = plan.seams.reduce((acc, s) => acc + s.overlap, 0);
  if (state.items.length === 1) {
    els.statusText.textContent = `已載入 1 張截圖（再新增更多截圖即可自動拼接）`;
  } else if (state.mode === 'auto') {
    els.statusText.textContent = `完成！已拼接 ${state.items.length} 張截圖，共自動去除 ${totalOverlap}px 重疊區域（耗時 ${elapsed}ms）`;
  } else {
    els.statusText.textContent = `完成！已直接拼接 ${state.items.length} 張截圖（耗時 ${elapsed}ms）`;
  }
}

function applyZoom() {
  if (!state.lastResult) return;
  const out = state.lastResult.canvas;
  let scale = 1;

  if (state.zoom === 'fit') {
    const availW = Math.max(200, els.previewContainer.clientWidth - 64);
    const availH = Math.max(200, els.previewContainer.clientHeight - 64);
    if (state.direction === 'vertical') {
      scale = Math.min(1, availW / out.width);
    } else {
      scale = Math.min(1, availW / out.width, availH / out.height);
    }
    els.zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  } else {
    scale = state.zoom;
    els.zoomLabel.textContent = `${Math.round(scale * 100)}%`;
  }

  const dispW = Math.max(1, Math.round(out.width * scale));
  const dispH = Math.max(1, Math.round(out.height * scale));
  els.previewCanvas.style.width = `${dispW}px`;
  els.previewCanvas.style.height = `${dispH}px`;
  els.canvasWrapper.style.width = `${dispW}px`;
  els.canvasWrapper.style.height = `${dispH}px`;
}

function renderSeamOverlay() {
  els.seamOverlay.innerHTML = '';
  if (!state.showSeams || !state.lastResult) return;
  const { canvas, seamPositions } = state.lastResult;

  seamPositions.forEach((seam) => {
    const line = document.createElement('div');
    if (state.direction === 'vertical') {
      line.className = 'seam-line-h';
      line.style.top = `${(seam.pos / canvas.height) * 100}%`;
    } else {
      line.className = 'seam-line-v';
      line.style.left = `${(seam.pos / canvas.width) * 100}%`;
    }
    const confPct = Math.round(seam.confidence * 100);
    const tag = document.createElement('span');
    tag.className = 'seam-tag';
    tag.textContent =
      state.mode === 'auto'
        ? `接縫 #${seam.index + 1} · 重疊 ${seam.overlap}px${seam.overlap > 0 ? ` (${confPct}%)` : ''}`
        : `接縫 #${seam.index + 1}`;
    line.appendChild(tag);
    els.seamOverlay.appendChild(line);
  });
}

function renderSeamControls() {
  if (!state.lastPlan || !state.lastPlan.seams.length || state.mode !== 'auto') {
    els.seamSection.style.display = 'none';
    return;
  }

  els.seamSection.style.display = '';
  els.seamControls.innerHTML = '';

  state.lastPlan.seams.forEach((seam, i) => {
    const fA = state.lastPlan.frames[i];
    const fB = state.lastPlan.frames[i + 1];
    const maxOv =
      state.direction === 'vertical'
        ? Math.min(fA.height, fB.height) - 2
        : Math.min(fA.width, fB.width) - 2;

    const confPct = Math.round(seam.confidence * 100);
    const confClass = seam.isManual ? 'med' : confPct >= 80 ? 'high' : confPct >= 50 ? 'med' : 'low';
    const confLabel = seam.isManual ? '手動' : seam.overlap > 0 ? `匹配 ${confPct}%` : '無重疊';

    const div = document.createElement('div');
    div.className = 'seam-item';
    div.innerHTML = `
      <div class="seam-item-head">
        <span>圖 ${i + 1} ↔ 圖 ${i + 2}</span>
        <span class="seam-conf ${confClass}">${confLabel} · ${seam.overlap}px</span>
      </div>
      <input type="range" min="0" max="${Math.max(0, maxOv)}" value="${seam.overlap}" data-pair="${seam.pairKey}" />
    `;

    const range = div.querySelector('input[type="range"]');
    range.addEventListener('input', () => {
      state.manualOverlaps[seam.pairKey] = Number(range.value);
      scheduleStitch(true);
    });

    els.seamControls.appendChild(div);
  });
}

function scheduleSizeEstimate() {
  clearTimeout(sizeEstTimer);
  els.estSize.textContent = '計算中...';
  sizeEstTimer = setTimeout(async () => {
    if (!state.lastResult) return;
    try {
      const { blob } = await Exporter.exportCanvas(
        state.lastResult.canvas,
        state.format,
        state.quality
      );
      els.estSize.textContent = Exporter.formatBytes(blob.size);
    } catch {
      els.estSize.textContent = '—';
    }
  }, 180);
}

// Built-in Demo Generator: creates 3 realistic overlapping screenshots with a fixed header & footer!
async function loadDemoScreenshots() {
  const W = 540;
  const fullH = 1480;
  const headerH = 56;
  const footerH = 48;

  // Draw one rich continuous scrollable page
  const full = document.createElement('canvas');
  full.width = W;
  full.height = fullH;
  const ctx = full.getContext('2d');

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, W, fullH);

  // Content cards
  const cards = [
    { title: '01 · 專案進度總覽', color: '#6366f1', lines: ['自動無縫拼接引擎已上線', '支援垂直長圖與水平寬圖模式', '完全在瀏覽器本機端運算，保護隱私'] },
    { title: '02 · 智慧重疊區域偵測', color: '#0ea5e9', lines: ['透過像素特徵比對與邊緣加權演算法', '自動精準對齊每一張截圖的重複內容', '內建接縫羽化融合，消除色差斷層'] },
    { title: '03 · 固定標題列與導航列裁切', color: '#10b981', lines: ['手機狀態列或網頁固定頂欄不會重複出現', '點擊「自動偵測」即可自動辨識固定列高度', '首圖保留頁首，尾圖保留頁尾，中間乾淨無縫'] },
    { title: '04 · 支援多種匯出格式', color: '#f59e0b', lines: ['PNG（無損高畫質）、JPG（小檔案）', 'WebP（現代高壓縮）、BMP（原始點陣）', 'PDF 單頁連續長圖 / PDF A4 自動分頁列印'] },
    { title: '05 · 逐一接縫微調與剪貼簿貼上', color: '#ec4899', lines: ['支援直接 Ctrl+V 貼上剛截好的畫面', '每個接縫都可手動滑桿微調至 1px 精準度', '完成後可一鍵下載或直接複製圖片分享'] },
    { title: '06 · 實測結尾卡片', color: '#8b5cf6', lines: ['這是模擬長網頁的最底部內容區塊', '你可以切換「顯示接縫線」觀察自動偵測結果！'] },
  ];

  let y = 24;
  cards.forEach((card, idx) => {
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, 22, y, W - 44, 210, 14);
    ctx.fill();
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Accent pill
    ctx.fillStyle = card.color;
    roundRect(ctx, 38, y + 20, 8, 32, 4);
    ctx.fill();

    ctx.fillStyle = '#0f172a';
    ctx.font = 'bold 19px sans-serif';
    ctx.fillText(card.title, 58, y + 43);

    ctx.fillStyle = '#475569';
    ctx.font = '15px sans-serif';
    card.lines.forEach((line, li) => {
      ctx.fillText(`•  ${line}`, 42, y + 86 + li * 30);
    });

    // Mini chart / decorative tag
    ctx.fillStyle = card.color + '20';
    roundRect(ctx, 42, y + 168, 120, 24, 6);
    ctx.fill();
    ctx.fillStyle = card.color;
    ctx.font = 'bold 12px sans-serif';
    ctx.fillText(`SECTION #${idx + 1}`, 56, y + 184);

    y += 234;
  });

  // Slice into 3 overlapping viewport screenshots (with simulated fixed header & footer)
  const viewH = 680;
  const contentViewH = viewH - headerH - footerH;
  const scrollOffsets = [0, 420, 840]; // ~156px overlap between consecutive screenshots!

  // Clear existing items
  state.items.forEach((it) => URL.revokeObjectURL(it.url));
  state.items = [];
  state.manualOverlaps = {};
  state.direction = 'vertical';
  state.mode = 'auto';

  const newItems = [];
  for (let i = 0; i < scrollOffsets.length; i++) {
    const sy = scrollOffsets[i];
    const shot = document.createElement('canvas');
    shot.width = W;
    shot.height = viewH;
    const sctx = shot.getContext('2d');

    // Scrollable body
    sctx.drawImage(full, 0, sy, W, contentViewH, 0, headerH, W, contentViewH);

    // Fixed Top Header Bar
    sctx.fillStyle = '#1e293b';
    sctx.fillRect(0, 0, W, headerH);
    sctx.fillStyle = '#f8fafc';
    sctx.font = 'bold 16px sans-serif';
    sctx.fillText('←  範例長頁面截圖（固定頂欄）', 20, 34);
    sctx.fillStyle = '#94a3b8';
    sctx.font = '13px sans-serif';
    sctx.fillText('17:55', W - 56, 34);

    // Fixed Bottom Nav Bar
    sctx.fillStyle = '#ffffff';
    sctx.fillRect(0, viewH - footerH, W, footerH);
    sctx.strokeStyle = '#cbd5e1';
    sctx.beginPath();
    sctx.moveTo(0, viewH - footerH);
    sctx.lineTo(W, viewH - footerH);
    sctx.stroke();
    sctx.fillStyle = '#64748b';
    sctx.font = '13px sans-serif';
    sctx.fillText('首頁          探索          訊息          設定', 92, viewH - 19);

    const blob = await Exporter.canvasToBlob(shot, 'image/png');
    const file = new File([blob], `demo-capture-0${i + 1}.png`, { type: 'image/png' });
    newItems.push(await loadImageFile(file));
  }

  state.items = newItems;
  // Auto-detect fixed header & footer right away for demo!
  const bars = StitchEngine.detectFixedBars(state.items, 'vertical');
  state.cropTop = bars.header;
  state.cropBottom = bars.footer;
  els.inputCropTop.value = String(state.cropTop);
  els.inputCropBottom.value = String(state.cropBottom);

  syncSegmentedUI();
  renderImageList();
  scheduleStitch(true);
  showToast(`已載入 3 張範例截圖（自動偵測固定頂欄 ${bars.header}px / 底欄 ${bars.footer}px）`);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function syncSegmentedUI() {
  document.querySelectorAll('[data-direction]').forEach((b) => {
    b.classList.toggle('active', b.dataset.direction === state.direction);
  });
  document.querySelectorAll('[data-mode]').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === state.mode);
  });
  els.autoSettingsGroup.style.display = state.mode === 'auto' ? '' : 'none';
  els.directSettingsGroup.style.display = state.mode === 'direct' ? '' : 'none';
  els.lblCropTop.textContent = state.direction === 'vertical' ? '頂部 (px)' : '左側 (px)';
  els.lblCropBottom.textContent = state.direction === 'vertical' ? '底部 (px)' : '右側 (px)';
}

// Event Bindings
function bindEvents() {
  // File dropzone & picker
  els.dropzone.addEventListener('click', () => els.fileInput.click());
  els.btnEmptyPick.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (e) => {
    addFiles(e.target.files);
    els.fileInput.value = '';
  });

  els.dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.dropzone.classList.add('dragover');
  });
  els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('dragover'));
  els.dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropzone.classList.remove('dragover');
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
  });

  // Global paste (Ctrl+V screenshots!)
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    const files = [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  });

  // List actions
  els.btnSortName.addEventListener('click', () => {
    state.items.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    renderImageList();
    scheduleStitch(true);
  });
  els.btnReverse.addEventListener('click', () => {
    state.items.reverse();
    renderImageList();
    scheduleStitch(true);
  });
  els.btnClearAll.addEventListener('click', () => {
    state.items.forEach((it) => URL.revokeObjectURL(it.url));
    state.items = [];
    state.manualOverlaps = {};
    renderImageList();
    scheduleStitch(true);
  });

  // Demo buttons
  els.btnDemo.addEventListener('click', loadDemoScreenshots);
  els.btnEmptyDemo.addEventListener('click', loadDemoScreenshots);

  // Direction & Mode
  document.querySelectorAll('[data-direction]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.direction = btn.dataset.direction;
      state.manualOverlaps = {};
      syncSegmentedUI();
      scheduleStitch(true);
    });
  });

  document.querySelectorAll('[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      syncSegmentedUI();
      scheduleStitch(true);
    });
  });

  // Auto detect fixed bars
  els.btnAutoBars.addEventListener('click', () => {
    if (state.items.length < 2) {
      showToast('請先載入至少 2 張截圖');
      return;
    }
    const bars = StitchEngine.detectFixedBars(state.items, state.direction);
    state.cropTop = bars.header;
    state.cropBottom = bars.footer;
    els.inputCropTop.value = String(bars.header);
    els.inputCropBottom.value = String(bars.footer);
    state.manualOverlaps = {};
    scheduleStitch(true);
    showToast(`偵測結果：頂部 ${bars.header}px，底部 ${bars.footer}px`);
  });

  els.inputCropTop.addEventListener('input', () => {
    state.cropTop = Math.max(0, Number(els.inputCropTop.value) || 0);
    state.manualOverlaps = {};
    scheduleStitch();
  });
  els.inputCropBottom.addEventListener('input', () => {
    state.cropBottom = Math.max(0, Number(els.inputCropBottom.value) || 0);
    state.manualOverlaps = {};
    scheduleStitch();
  });

  els.rangeSensitivity.addEventListener('input', () => {
    state.sensitivity = Number(els.rangeSensitivity.value);
    els.valSensitivity.textContent = String(state.sensitivity);
    scheduleStitch();
  });

  els.rangeFeather.addEventListener('input', () => {
    state.featherPx = Number(els.rangeFeather.value);
    els.valFeather.textContent = `${state.featherPx} px`;
    scheduleStitch();
  });

  els.rangeGap.addEventListener('input', () => {
    state.gap = Number(els.rangeGap.value);
    els.valGap.textContent = `${state.gap} px`;
    scheduleStitch();
  });

  els.selectAlign.addEventListener('change', () => {
    state.align = els.selectAlign.value;
    scheduleStitch(true);
  });

  els.inputBgColor.addEventListener('input', () => {
    state.bgColor = els.inputBgColor.value;
    scheduleStitch();
  });

  els.btnResetSeams.addEventListener('click', () => {
    state.manualOverlaps = {};
    scheduleStitch(true);
    showToast('已重設為自動偵測重疊值');
  });

  // Preview toolbar
  els.chkShowSeams.addEventListener('change', () => {
    state.showSeams = els.chkShowSeams.checked;
    renderSeamOverlay();
  });

  els.btnZoomIn.addEventListener('click', () => {
    const cur = state.zoom === 'fit' ? 1 : state.zoom;
    state.zoom = Math.min(2.5, +(cur + 0.2).toFixed(2));
    applyZoom();
  });
  els.btnZoomOut.addEventListener('click', () => {
    const cur = state.zoom === 'fit' ? 1 : state.zoom;
    state.zoom = Math.max(0.2, +(cur - 0.2).toFixed(2));
    applyZoom();
  });
  els.btnZoomFit.addEventListener('click', () => {
    state.zoom = 'fit';
    applyZoom();
  });
  window.addEventListener('resize', () => {
    if (state.zoom === 'fit') applyZoom();
  });

  // Export Format Selection
  const extMap = { png: '.png', jpeg: '.jpg', webp: '.webp', bmp: '.bmp', pdf: '.pdf', 'pdf-a4': '.pdf' };
  const hasQuality = (fmt) => ['jpeg', 'webp', 'pdf', 'pdf-a4'].includes(fmt);

  els.formatGrid.querySelectorAll('.format-card').forEach((card) => {
    card.addEventListener('click', () => {
      els.formatGrid.querySelectorAll('.format-card').forEach((c) => c.classList.remove('active'));
      card.classList.add('active');
      state.format = card.dataset.format;
      els.extPreview.textContent = extMap[state.format] || '.png';
      els.qualityField.style.display = hasQuality(state.format) ? '' : 'none';
      scheduleSizeEstimate();
    });
  });

  els.rangeQuality.addEventListener('input', () => {
    const q = Number(els.rangeQuality.value);
    state.quality = q / 100;
    els.valQuality.textContent = `${q}%`;
    scheduleSizeEstimate();
  });

  // Download
  els.btnDownload.addEventListener('click', async () => {
    if (!state.lastResult) return;
    els.btnDownload.disabled = true;
    try {
      const { blob, ext } = await Exporter.exportCanvas(
        state.lastResult.canvas,
        state.format,
        state.quality
      );
      const baseName = (els.inputFilename.value || 'seamless-stitch').trim().replace(/[\\/:*?"<>|]/g, '_');
      const a = document.createElement('a');
      const url = URL.createObjectURL(blob);
      a.href = url;
      a.download = `${baseName}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast(`已匯出 ${baseName}.${ext} (${Exporter.formatBytes(blob.size)})`);
    } catch (err) {
      showToast(`匯出失敗：${err.message}`);
    } finally {
      els.btnDownload.disabled = false;
    }
  });

  // Copy PNG to clipboard
  els.btnCopy.addEventListener('click', async () => {
    if (!state.lastResult) return;
    try {
      const blob = await Exporter.canvasToBlob(state.lastResult.canvas, 'image/png');
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      showToast('已複製無縫大圖到剪貼簿！');
    } catch {
      showToast('瀏覽器不支援直接複製圖片，請改用下載按鈕');
    }
  });

  // Theme toggle
  els.btnTheme.addEventListener('click', () => {
    const html = document.documentElement;
    const isDark = html.dataset.theme === 'dark';
    html.dataset.theme = isDark ? 'light' : 'dark';
    els.iconSun.style.display = isDark ? 'none' : '';
    els.iconMoon.style.display = isDark ? '' : 'none';
  });
}

bindEvents();
syncSegmentedUI();
