import * as pdfjsLib from "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs";
import { MagazineFlipEngine } from "./flip-engine.js";

pdfjsLib.GlobalWorkerOptions.workerSrc =
  "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";

const THEMES = [
  { id: "blush", label: "Rosado Claro", short: "Rosado" },
  { id: "walnut", label: "Nogal Cálido", short: "Nogal" },
  { id: "linen", label: "Arena Clara", short: "Arena" },
  { id: "sage", label: "Salvia Suave", short: "Salvia" },
  { id: "lavender", label: "Lavanda Bruma", short: "Lavanda" },
  { id: "slate", label: "Azul Noche", short: "Noche" },
];

const SHELF_NAMES = {
  1: "Estante 01",
  2: "Estante 02",
  3: "Estante 03",
};

const TOKEN_KEY = "folio_admin_token";
const THEME_KEY = "folio_theme_v2";
const SOUND_KEY = "folio_sound_enabled";

const state = {
  library: { title: "Biblioteca Folio", books: [] },
  searchQuery: "",
  isAdmin: false,
  token: localStorage.getItem(TOKEN_KEY) || "",
  theme: localStorage.getItem(THEME_KEY) || "blush",
  soundEnabled: localStorage.getItem(SOUND_KEY) !== "false",
  audioCtx: null,
  realFlipBuffer: null,
  realFlipOnset: 0,
  realFlipDuration: 0.9,
  loadingAudio: false,
  activeBook: null,
  coverCache: new Map(), // bookUrl -> { dataUrl, numPages }
  coverQueue: [],
  coverWorkerBusy: false,
  immersive: false,
  draggingBookId: null,
};

const el = {
  html: document.documentElement,
  body: document.body,
  bookcaseView: document.getElementById("bookcaseView"),
  bookcaseTitle: document.getElementById("bookcaseTitle"),
  btnRenameShelf: document.getElementById("btnRenameShelf"),
  searchInput: document.getElementById("searchInput"),
  btnShelfTheme: document.getElementById("btnShelfTheme"),
  shelfThemeDot: document.getElementById("shelfThemeDot"),
  shelfThemeName: document.getElementById("shelfThemeName"),
  shelfThemeMenu: document.getElementById("shelfThemeMenu"),
  btnOpenLogin: document.getElementById("btnOpenLogin"),
  btnOpenUpload: document.getElementById("btnOpenUpload"),
  btnLogout: document.getElementById("btnLogout"),
  cabinet: document.getElementById("cabinet"),

  readerView: document.getElementById("readerView"),
  btnBackToShelf: document.getElementById("btnBackToShelf"),
  readerDocTitle: document.getElementById("readerDocTitle"),
  btnSound: document.getElementById("btnSound"),
  iconSoundOn: document.getElementById("iconSoundOn"),
  iconSoundOff: document.getElementById("iconSoundOff"),
  btnReaderTheme: document.getElementById("btnReaderTheme"),
  readerThemeDot: document.getElementById("readerThemeDot"),
  readerThemeName: document.getElementById("readerThemeName"),
  readerThemeMenu: document.getElementById("readerThemeMenu"),
  btnFullscreen: document.getElementById("btnFullscreen"),
  btnExitImmersive: document.getElementById("btnExitImmersive"),
  flipCanvas: document.getElementById("flipCanvas"),
  loadingOverlay: document.getElementById("loadingOverlay"),
  errorState: document.getElementById("errorState"),
  errorMessage: document.getElementById("errorMessage"),
  btnErrorBack: document.getElementById("btnErrorBack"),
  btnPrev: document.getElementById("btnPrev"),
  btnNext: document.getElementById("btnNext"),
  btnMobilePrev: document.getElementById("btnMobilePrev"),
  btnMobileNext: document.getElementById("btnMobileNext"),
  pageLabel: document.getElementById("pageLabel"),
  pageSlider: document.getElementById("pageSlider"),

  loginModal: document.getElementById("loginModal"),
  loginForm: document.getElementById("loginForm"),
  loginUser: document.getElementById("loginUser"),
  loginPass: document.getElementById("loginPass"),
  loginError: document.getElementById("loginError"),
  btnCloseLogin: document.getElementById("btnCloseLogin"),
  btnCancelLogin: document.getElementById("btnCancelLogin"),

  uploadModal: document.getElementById("uploadModal"),
  uploadForm: document.getElementById("uploadForm"),
  uploadFile: document.getElementById("uploadFile"),
  uploadBookTitle: document.getElementById("uploadBookTitle"),
  uploadShelf: document.getElementById("uploadShelf"),
  uploadError: document.getElementById("uploadError"),
  btnCloseUpload: document.getElementById("btnCloseUpload"),
  btnCancelUpload: document.getElementById("btnCancelUpload"),
  btnSubmitUpload: document.getElementById("btnSubmitUpload"),

  dropOverlay: document.getElementById("dropOverlay"),
};

/* ── Theme System (6 Curated Palettes including Rosado Claro) ─────── */
function applyTheme(themeId) {
  const found = THEMES.find((t) => t.id === themeId) || THEMES[0];
  state.theme = found.id;
  el.html.dataset.theme = found.id;
  localStorage.setItem(THEME_KEY, found.id);

  el.shelfThemeDot.className = `theme-dot theme-dot--${found.id}`;
  el.readerThemeDot.className = `theme-dot theme-dot--${found.id}`;
  el.shelfThemeName.textContent = found.short;
  el.readerThemeName.textContent = found.short;

  for (const menu of [el.shelfThemeMenu, el.readerThemeMenu]) {
    menu.querySelectorAll(".theme-option").forEach((opt) => {
      opt.setAttribute("aria-checked", String(opt.dataset.themeId === found.id));
    });
  }

  if (typeof engine !== "undefined" && engine && !el.readerView.hidden) {
    requestAnimationFrame(() => engine.refreshTheme());
  }
}

/* ── Real Recorded Physical Page-Turn Audio (with Web Audio Onset Trim) ── */
function updateSoundUI() {
  el.btnSound.setAttribute("aria-pressed", String(state.soundEnabled));
  el.iconSoundOn.hidden = !state.soundEnabled;
  el.iconSoundOff.hidden = state.soundEnabled;
}

function ensureAudioContext() {
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  if (!AudioContextClass) return null;
  if (!state.audioCtx) {
    state.audioCtx = new AudioContextClass();
  }
  if (state.audioCtx.state === "suspended") {
    state.audioCtx.resume().catch(() => {});
  }
  return state.audioCtx;
}

async function preloadRealPageSound() {
  if (state.realFlipBuffer || state.loadingAudio) return;
  const ctx = ensureAudioContext();
  if (!ctx) return;

  state.loadingAudio = true;
  try {
    for (const url of ["./sounds/page-flip.mp3", "./sounds/page-flip.ogg"]) {
      const res = await fetch(url);
      if (!res.ok) continue;
      const arr = await res.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arr);

      // Auto-detect exact onset of the real paper rustle (skips leading 1.0s room silence!)
      const ch = decoded.getChannelData(0);
      const sr = decoded.sampleRate;
      let firstSample = 0;
      let lastSample = ch.length - 1;
      const threshold = 0.016;

      for (let i = 0; i < ch.length; i++) {
        if (Math.abs(ch[i]) > threshold) {
          firstSample = Math.max(0, i - Math.floor(sr * 0.02));
          break;
        }
      }
      for (let i = ch.length - 1; i > firstSample; i--) {
        if (Math.abs(ch[i]) > threshold * 0.7) {
          lastSample = Math.min(ch.length - 1, i + Math.floor(sr * 0.06));
          break;
        }
      }

      state.realFlipBuffer = decoded;
      state.realFlipOnset = firstSample / sr;
      state.realFlipDuration = Math.max(0.35, Math.min(1.25, (lastSample - firstSample) / sr));
      break;
    }
  } catch {
    // Keep synthesized fallback if decode fails
  } finally {
    state.loadingAudio = false;
  }
}

function playMagazineTurnSound() {
  if (!state.soundEnabled) return;
  try {
    const ctx = ensureAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    // Play real recorded foley page-turn audio when loaded!
    if (state.realFlipBuffer) {
      const src = ctx.createBufferSource();
      src.buffer = state.realFlipBuffer;
      // Slight natural pitch variation (1.22..1.34) matches 680ms flip speed organically
      const rate = 1.24 + (Math.random() * 0.1 - 0.05);
      src.playbackRate.setValueAtTime(rate, now);

      const playDur = state.realFlipDuration / rate;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.01, now);
      gain.gain.linearRampToValueAtTime(0.75, now + 0.02);
      gain.gain.setValueAtTime(0.75, now + Math.max(0.05, playDur - 0.08));
      gain.gain.exponentialRampToValueAtTime(0.008, now + playDur);

      src.connect(gain);
      gain.connect(ctx.destination);
      src.start(now, state.realFlipOnset, state.realFlipDuration);
      return;
    }

    // Trigger async load of the real MP3/OGG recording for subsequent flips while playing clean fallback once
    preloadRealPageSound();

    const duration = 0.24;
    const sampleRate = ctx.sampleRate;
    const len = Math.floor(sampleRate * duration);
    const buf = ctx.createBuffer(1, len, sampleRate);
    const data = buf.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    for (let i = 0; i < len; i++) {
      const t = i / len;
      const white = Math.random() * 2 - 1;
      b0 = 0.995 * b0 + white * 0.035;
      b1 = 0.96 * b1 + white * 0.05;
      const attack = Math.min(1, t / 0.12);
      const decay = Math.pow(1 - t, 1.85);
      data[i] = (b0 + b1 + white * 0.15) * attack * decay * 0.36;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bandpass = ctx.createBiquadFilter();
    bandpass.type = "bandpass";
    bandpass.frequency.setValueAtTime(950, now);
    bandpass.frequency.exponentialRampToValueAtTime(1950, now + 0.09);
    bandpass.frequency.exponentialRampToValueAtTime(760, now + duration);
    src.connect(bandpass);
    bandpass.connect(ctx.destination);
    src.start(now);
  } catch {
    // Ignore autoplay restriction
  }
}

function buildThemeMenus() {
  for (const [btn, menu] of [
    [el.btnShelfTheme, el.shelfThemeMenu],
    [el.btnReaderTheme, el.readerThemeMenu],
  ]) {
    menu.innerHTML = "";
    for (const t of THEMES) {
      const opt = document.createElement("button");
      opt.type = "button";
      opt.className = "theme-option";
      opt.setAttribute("role", "menuitemradio");
      opt.dataset.themeId = t.id;
      opt.setAttribute("aria-checked", String(t.id === state.theme));
      opt.innerHTML = `<span class="theme-dot theme-dot--${t.id}" aria-hidden="true"></span><span>${t.label}</span>`;
      opt.addEventListener("click", () => {
        applyTheme(t.id);
        closeAllThemeMenus();
      });
      menu.append(opt);
    }

    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = menu.hidden;
      closeAllThemeMenus();
      menu.hidden = !willOpen;
      btn.setAttribute("aria-expanded", String(willOpen));
    });
  }

  document.addEventListener("click", () => closeAllThemeMenus());
}

function closeAllThemeMenus() {
  el.shelfThemeMenu.hidden = true;
  el.readerThemeMenu.hidden = true;
  el.btnShelfTheme.setAttribute("aria-expanded", "false");
  el.btnReaderTheme.setAttribute("aria-expanded", "false");
}

/* ── Magazine Reader Cache & Zero-Stall 60/120fps Pipeline ────────── */
const cache = {
  pdf: null,
  docId: 0,
  bitmaps: new Map(),
  rendering: new Set(),
  pendingQueue: [],
  workerRunning: false,
  idleTimer: null,
};

function clearBitmaps() {
  for (const bmp of cache.bitmaps.values()) {
    if (bmp && typeof bmp.close === "function") bmp.close();
  }
  cache.bitmaps.clear();
  cache.rendering.clear();
  cache.pendingQueue = [];
}

async function destroyActiveReaderPdf() {
  const oldPdf = cache.pdf;
  cache.pdf = null;
  clearBitmaps();
  if (oldPdf && typeof oldPdf.destroy === "function") {
    try {
      await oldPdf.destroy();
    } catch {
      // Ignore
    }
  }
}

const engine = new MagazineFlipEngine(el.flipCanvas, {
  getPageBitmap: (pageNum) => {
    const bmp = cache.bitmaps.get(pageNum);
    if (!bmp) enqueuePagesNear(pageNum);
    return bmp || null;
  },
  onTurnSound: () => {
    playMagazineTurnSound();
  },
  onSpreadChange: ({ leftPage, rightPage, numPages }) => {
    const first = leftPage ?? rightPage ?? 1;
    el.pageLabel.textContent =
      leftPage && rightPage ? `${leftPage}–${rightPage} / ${numPages}` : `${first} / ${numPages}`;

    el.pageSlider.max = String(Math.max(1, numPages));
    el.pageSlider.value = String(first);

    const noBack = !engine.canFlipBackward();
    const noFwd = !engine.canFlipForward();
    el.btnPrev.disabled = noBack;
    el.btnMobilePrev.disabled = noBack;
    el.btnNext.disabled = noFwd;
    el.btnMobileNext.disabled = noFwd;

    enqueuePagesNear(first);
  },
  onIdle: () => {
    // Only pre-render background pages once the page-curl animation has completely settled!
    clearTimeout(cache.idleTimer);
    cache.idleTimer = setTimeout(() => drainQueueWhenIdle(), 100);
  },
  onResizeTarget: () => {
    if (!cache.pdf || el.readerView.hidden) return;
    clearBitmaps();
    const cur = engine.getActiveFirstPage();
    enqueuePagesNear(cur);
  },
});

function enqueuePagesNear(centerPage) {
  if (!cache.pdf) return;
  const n = cache.pdf.numPages;
  // Wide +-10 lookahead window prioritized from closest to farthest, followed by remaining book pages
  const priorityOffsets = [0, 1, 2, 3, -1, 4, 5, -2, 6, 7, -3, 8, 9, -4, 10];
  for (const off of priorityOffsets) {
    const p = centerPage + off;
    if (p >= 1 && p <= n && !cache.bitmaps.has(p) && !cache.rendering.has(p)) {
      if (!cache.pendingQueue.includes(p)) cache.pendingQueue.push(p);
    }
  }
  for (let p = 1; p <= n; p++) {
    if (!cache.bitmaps.has(p) && !cache.rendering.has(p) && !cache.pendingQueue.includes(p)) {
      cache.pendingQueue.push(p);
    }
  }

  if (!engine.isBusy()) {
    clearTimeout(cache.idleTimer);
    cache.idleTimer = setTimeout(() => drainQueueWhenIdle(), 35);
  }
}

async function renderSinglePage(pageNum, activeDocId) {
  if (!cache.pdf || cache.docId !== activeDocId) return;
  if (pageNum < 1 || pageNum > cache.pdf.numPages) return;
  if (cache.bitmaps.has(pageNum) || cache.rendering.has(pageNum)) return;

  cache.rendering.add(pageNum);
  try {
    const page = await cache.pdf.getPage(pageNum);
    if (cache.docId !== activeDocId) return;

    const target = engine.getPageDimensionTarget();
    const baseVp = page.getViewport({ scale: 1 });
    const exactScale = (target.height * target.dpr) / baseVp.height;
    const viewport = page.getViewport({ scale: exactScale });

    const offscreen = document.createElement("canvas");
    offscreen.width = Math.max(1, Math.round(viewport.width));
    offscreen.height = Math.max(1, Math.round(viewport.height));

    const ctx = offscreen.getContext("2d", { alpha: false });
    ctx.fillStyle = "#fcfbf8";
    ctx.fillRect(0, 0, offscreen.width, offscreen.height);

    await page.render({ canvasContext: ctx, viewport }).promise;
    page.cleanup?.();
    if (cache.docId !== activeDocId) return;

    const bitmap =
      typeof createImageBitmap === "function"
        ? await createImageBitmap(offscreen)
        : offscreen;

    if (cache.docId !== activeDocId) {
      if (bitmap && typeof bitmap.close === "function") bitmap.close();
      return;
    }

    cache.bitmaps.set(pageNum, bitmap);
    if (!el.readerView.hidden && !engine.isBusy()) {
      engine.requestRender();
    }
  } catch {
    // Ignore cancelled render
  } finally {
    cache.rendering.delete(pageNum);
  }
}

async function drainQueueWhenIdle() {
  if (cache.workerRunning || !cache.pdf || el.readerView.hidden) return;
  cache.workerRunning = true;
  const activeDocId = cache.docId;

  try {
    while (cache.pendingQueue.length > 0 && cache.docId === activeDocId && !el.readerView.hidden) {
      // Strictly yield 100% of CPU & GPU whenever any hover, drag, or page-turn animation is active!
      if (engine.isBusy()) break;
      const nextPage = cache.pendingQueue.shift();
      if (!cache.bitmaps.has(nextPage)) {
        await renderSinglePage(nextPage, activeDocId);
        await new Promise((r) => setTimeout(r, 60));
      }
    }
  } finally {
    cache.workerRunning = false;
  }
}

/* ── Floating Bookcase & Drag-and-Drop Between Shelves ────────────── */
function updateAdminUI() {
  el.btnOpenLogin.hidden = state.isAdmin;
  el.btnOpenUpload.hidden = !state.isAdmin;
  el.btnLogout.hidden = !state.isAdmin;
  el.btnRenameShelf.hidden = !state.isAdmin;
}

function renderBookcase() {
  el.bookcaseTitle.textContent = state.library.title || "Biblioteca Folio";
  el.cabinet.innerHTML = "";

  const q = state.searchQuery.trim().toLowerCase();
  const filtered = q
    ? state.library.books.filter((b) => b.title.toLowerCase().includes(q))
    : state.library.books;

  for (let shelfNum = 1; shelfNum <= 3; shelfNum++) {
    const shelfBooks = q
      ? shelfNum === 1
        ? filtered
        : []
      : filtered.filter((b) => (Number(b.shelf) || 1) === shelfNum);

    if (q && shelfNum > 1) continue;

    const bay = document.createElement("section");
    bay.className = "shelf-bay";
    bay.dataset.shelf = String(shelfNum);
    bay.setAttribute("aria-label", SHELF_NAMES[shelfNum]);

    const head = document.createElement("div");
    head.className = "shelf-header";
    const lbl = document.createElement("span");
    lbl.className = "shelf-label";
    lbl.textContent = q ? `Resultados (${shelfBooks.length})` : SHELF_NAMES[shelfNum];
    head.append(lbl);

    const stage = document.createElement("div");
    stage.className = "shelf-stage";

    const booksRow = document.createElement("div");
    booksRow.className = "shelf-books";

    if (shelfBooks.length === 0) {
      const hint = document.createElement("p");
      hint.className = "shelf-empty-hint";
      hint.textContent = q
        ? "No se encontraron publicaciones."
        : "Arrastra un libro aquí para colocarlo en este estante";
      booksRow.append(hint);
    }

    for (const book of shelfBooks) {
      const slot = document.createElement("div");
      slot.className = "book-slot";
      slot.dataset.bookId = book.id;
      slot.draggable = !q;

      const coverWrap = document.createElement("div");
      coverWrap.className = "book-cover-wrap";

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "book-cover-btn";
      btn.setAttribute("aria-label", `Abrir ${book.title}`);
      btn.addEventListener("click", () => {
        if (state.draggingBookId) return;
        openBookInReader(book);
      });

      const cached = state.coverCache.get(book.url);
      if (cached) {
        const img = document.createElement("img");
        img.className = "book-cover-img";
        img.src = cached.dataUrl;
        img.alt = `Portada de ${book.title}`;
        btn.append(img);
      } else {
        const ph = document.createElement("div");
        ph.className = "book-cover-placeholder";
        const phTitle = document.createElement("span");
        phTitle.className = "book-cover-placeholder__title";
        phTitle.textContent = book.title;
        ph.append(phTitle);
        btn.append(ph);
        enqueueBookCover(book);
      }

      coverWrap.append(btn);

      if (state.isAdmin) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "book-delete-btn";
        delBtn.setAttribute("aria-label", `Quitar ${book.title} del estante`);
        delBtn.title = "Quitar del estante";
        delBtn.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>`;
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          deleteBook(book);
        });
        coverWrap.append(delBtn);
      }

      const meta = document.createElement("div");
      meta.className = "book-meta";
      const metaTitle = document.createElement("span");
      metaTitle.className = "book-meta__title";
      metaTitle.title = book.title;
      metaTitle.textContent = book.title;
      const metaPages = document.createElement("span");
      metaPages.className = "book-meta__pages";
      metaPages.textContent = cached ? `${cached.numPages} págs.` : "";
      meta.append(metaTitle, metaPages);

      slot.append(coverWrap, meta);

      // Drag & Drop Events on Book Slot
      if (!q) {
        slot.addEventListener("dragstart", (e) => {
          state.draggingBookId = book.id;
          slot.classList.add("is-dragging");
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", book.id);
        });

        slot.addEventListener("dragend", () => {
          state.draggingBookId = null;
          slot.classList.remove("is-dragging");
          clearShelfDropHighlights();
        });

        slot.addEventListener("dragover", (e) => {
          if (!state.draggingBookId || state.draggingBookId === book.id) return;
          e.preventDefault();
          clearSlotDropIndicators();
          slot.classList.add("is-drag-over-before");
        });

        slot.addEventListener("dragleave", () => {
          slot.classList.remove("is-drag-over-before");
        });

        slot.addEventListener("drop", (e) => {
          if (!state.draggingBookId) return;
          e.preventDefault();
          e.stopPropagation();
          const draggedId = state.draggingBookId;
          clearShelfDropHighlights();
          moveBookToShelf(draggedId, shelfNum, book.id);
        });
      }

      booksRow.append(slot);
    }

    // Shelf-level Drop Target (dropping onto empty shelf space appends to that shelf!)
    if (!q) {
      bay.addEventListener("dragover", (e) => {
        if (!state.draggingBookId) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        bay.classList.add("is-drop-target");
      });

      bay.addEventListener("dragleave", (e) => {
        if (!bay.contains(e.relatedTarget)) {
          bay.classList.remove("is-drop-target");
        }
      });

      bay.addEventListener("drop", (e) => {
        if (!state.draggingBookId) return;
        e.preventDefault();
        e.stopPropagation();
        const draggedId = state.draggingBookId;
        clearShelfDropHighlights();
        moveBookToShelf(draggedId, shelfNum, null);
      });
    }

    const plank = document.createElement("div");
    plank.className = "shelf-plank";
    plank.setAttribute("aria-hidden", "true");
    plank.innerHTML = `<div class="shelf-plank__top"></div><div class="shelf-plank__front"></div>`;

    stage.append(booksRow, plank);
    bay.append(head, stage);
    el.cabinet.append(bay);
  }
}

function clearSlotDropIndicators() {
  el.cabinet.querySelectorAll(".is-drag-over-before").forEach((n) => {
    n.classList.remove("is-drag-over-before");
  });
}

function clearShelfDropHighlights() {
  clearSlotDropIndicators();
  el.cabinet.querySelectorAll(".is-drop-target").forEach((n) => {
    n.classList.remove("is-drop-target");
  });
}

async function moveBookToShelf(draggedId, targetShelf, beforeBookId = null) {
  const books = state.library.books;
  const fromIdx = books.findIndex((b) => b.id === draggedId);
  if (fromIdx === -1) return;

  const [moved] = books.splice(fromIdx, 1);
  moved.shelf = targetShelf;

  if (beforeBookId && beforeBookId !== draggedId) {
    const targetIdx = books.findIndex((b) => b.id === beforeBookId);
    if (targetIdx !== -1) books.splice(targetIdx, 0, moved);
    else books.push(moved);
  } else {
    books.push(moved);
  }

  state.draggingBookId = null;
  renderBookcase();

  // Persist new shelf order to library.json
  try {
    await fetch("./api/books/layout", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        items: state.library.books.map((b) => ({ id: b.id, shelf: b.shelf })),
      }),
    });
  } catch {
    // Keep in-memory order if running static
  }
}

/* ── Sequential Cover Worker (destroys PDF worker after each thumbnail!) ── */
function enqueueBookCover(book) {
  if (state.coverCache.has(book.url)) return;
  if (!state.coverQueue.some((b) => b.url === book.url)) {
    state.coverQueue.push(book);
  }
  processCoverQueue();
}

async function processCoverQueue() {
  if (state.coverWorkerBusy) return;
  state.coverWorkerBusy = true;

  try {
    while (state.coverQueue.length > 0) {
      // Pause cover generation while user is inside the flipbook reader so 100% CPU goes to animations!
      if (!el.readerView.hidden) break;

      const book = state.coverQueue.shift();
      if (state.coverCache.has(book.url)) continue;

      let pdf = null;
      try {
        pdf = await pdfjsLib.getDocument(book.url).promise;
        const page = await pdf.getPage(1);
        const baseVp = page.getViewport({ scale: 1 });
        const targetHeight = 340;
        const scale = targetHeight / baseVp.height;
        const vp = page.getViewport({ scale });

        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(vp.width));
        canvas.height = Math.max(1, Math.round(vp.height));
        const ctx = canvas.getContext("2d", { alpha: false });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport: vp }).promise;
        page.cleanup?.();

        const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
        const info = { dataUrl, numPages: pdf.numPages };
        state.coverCache.set(book.url, info);

        const slot = el.cabinet.querySelector(`.book-slot[data-book-id="${CSS.escape(book.id)}"]`);
        if (slot) {
          const oldPh = slot.querySelector(".book-cover-placeholder");
          if (oldPh) {
            const img = document.createElement("img");
            img.className = "book-cover-img";
            img.src = dataUrl;
            img.alt = `Portada de ${book.title}`;
            oldPh.replaceWith(img);
          }
          const pagesEl = slot.querySelector(".book-meta__pages");
          if (pagesEl) pagesEl.textContent = `${info.numPages} págs.`;
        }
      } catch {
        // Keep clean typographic cover
      } finally {
        if (pdf && typeof pdf.destroy === "function") {
          await pdf.destroy().catch(() => {});
        }
      }
    }
  } finally {
    state.coverWorkerBusy = false;
  }
}

/* ── View Switching: Estantería <-> Fullscreen Magazine Reader ────── */
async function openBookInReader(book, updateHash = true) {
  preloadRealPageSound();
  state.activeBook = book;
  el.readerDocTitle.textContent = book.title;
  el.bookcaseView.hidden = true;
  el.readerView.hidden = false;
  el.body.classList.add("is-reading");
  closeAllThemeMenus();

  if (updateHash && book.id && !book.id.startsWith("__local__")) {
    history.pushState({ bookId: book.id }, "", `#libro=${encodeURIComponent(book.id)}`);
  }

  await loadPdfIntoReader(book.url);
}

async function closeReaderToShelf(updateHash = true) {
  exitImmersiveFullscreen();
  ++cache.docId;
  clearTimeout(cache.idleTimer);
  await destroyActiveReaderPdf();

  el.readerView.hidden = true;
  el.bookcaseView.hidden = false;
  el.body.classList.remove("is-reading");
  state.activeBook = null;

  if (updateHash && location.hash) {
    history.pushState(null, "", location.pathname + location.search);
  }
  processCoverQueue();
}

async function loadPdfIntoReader(source) {
  const myDocId = ++cache.docId;
  clearTimeout(cache.idleTimer);
  await destroyActiveReaderPdf();

  el.loadingOverlay.hidden = false;
  el.errorState.hidden = true;

  try {
    const pdf = await pdfjsLib.getDocument(source).promise;
    if (myDocId !== cache.docId) {
      await pdf.destroy().catch(() => {});
      return;
    }

    cache.pdf = pdf;

    const firstPage = await pdf.getPage(1);
    const vp = firstPage.getViewport({ scale: 1 });
    const aspect = vp.width / vp.height;

    engine.setDocument(pdf.numPages, aspect);

    // Pre-render initial 6 pages up front so early turns are 100% instant & lag-free!
    const initialCount = Math.min(pdf.numPages, 6);
    for (let p = 1; p <= initialCount; p++) {
      if (myDocId !== cache.docId) return;
      await renderSinglePage(p, myDocId);
    }
    if (myDocId !== cache.docId) return;

    el.loadingOverlay.hidden = true;
    engine.requestRender();
    enqueuePagesNear(1);
  } catch (err) {
    if (myDocId !== cache.docId) return;
    el.loadingOverlay.hidden = true;
    el.errorState.hidden = false;
    el.errorMessage.textContent =
      err && err.message ? err.message : "El archivo no pudo abrirse.";
  }
}

/* ── Enlarged Fullscreen Mode (PC + Celular) ──────────────────────── */
function enterImmersiveFullscreen() {
  state.immersive = true;
  el.body.classList.add("is-immersive");
  el.btnExitImmersive.hidden = false;
  closeAllThemeMenus();
  engine.setImmersive(true);

  if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
    document.documentElement.requestFullscreen().catch(() => {});
  }
  setTimeout(() => engine.resize(), 60);
}

function exitImmersiveFullscreen() {
  state.immersive = false;
  el.body.classList.remove("is-immersive");
  el.btnExitImmersive.hidden = true;
  engine.setImmersive(false);

  if (document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }
  if (!el.readerView.hidden) {
    setTimeout(() => engine.resize(), 60);
  }
}

function toggleImmersiveFullscreen() {
  if (state.immersive || document.fullscreenElement) {
    exitImmersiveFullscreen();
  } else {
    enterImmersiveFullscreen();
  }
}

document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement && state.immersive) {
    state.immersive = false;
    el.body.classList.remove("is-immersive");
    el.btnExitImmersive.hidden = true;
    engine.setImmersive(false);
  }
  if (!el.readerView.hidden) {
    setTimeout(() => engine.resize(), 60);
  }
});

/* ── Auth & Persistent Library Management ─────────────────────────── */
async function fetchLibraryAndSession() {
  try {
    const [libRes, sesRes] = await Promise.all([
      fetch("./api/library"),
      state.token
        ? fetch("./api/session", { headers: { Authorization: `Bearer ${state.token}` } })
        : Promise.resolve(null),
    ]);

    if (libRes.ok) {
      state.library = await libRes.json();
    } else {
      const fallback = await fetch("./library.json");
      if (fallback.ok) state.library = await fallback.json();
    }

    if (sesRes && sesRes.ok) {
      const ses = await sesRes.json();
      state.isAdmin = Boolean(ses.authenticated);
      if (!state.isAdmin) {
        state.token = "";
        localStorage.removeItem(TOKEN_KEY);
      }
    }
  } catch {
    try {
      const fallback = await fetch("./library.json");
      if (fallback.ok) state.library = await fallback.json();
    } catch {
      // Empty library
    }
  }

  updateAdminUI();
  renderBookcase();

  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  const bookId = params.get("libro");
  if (bookId) {
    const found = state.library.books.find((b) => b.id === bookId);
    if (found) openBookInReader(found, false);
  }
}

async function deleteBook(book) {
  if (!confirm(`¿Quitar "${book.title}" de la estantería?`)) return;
  try {
    const res = await fetch(`./api/books/${encodeURIComponent(book.id)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${state.token}` },
    });
    if (res.ok) {
      state.library.books = state.library.books.filter((b) => b.id !== book.id);
      renderBookcase();
    }
  } catch {
    // Ignore
  }
}

/* ── Event Wiring ─────────────────────────────────────────────────── */
el.searchInput.addEventListener("input", () => {
  state.searchQuery = el.searchInput.value;
  renderBookcase();
});

el.btnRenameShelf.addEventListener("click", async () => {
  const nextTitle = prompt("Título de la estantería:", state.library.title);
  if (!nextTitle || !nextTitle.trim()) return;
  try {
    const res = await fetch("./api/library", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${state.token}`,
      },
      body: JSON.stringify({ title: nextTitle.trim() }),
    });
    if (res.ok) {
      const data = await res.json();
      state.library = data.library;
      renderBookcase();
    }
  } catch {
    // Ignore
  }
});

function closeLoginModal() {
  el.loginModal.hidden = true;
  el.loginError.hidden = true;
  el.loginPass.value = "";
}

el.btnOpenLogin.addEventListener("click", () => {
  el.loginError.hidden = true;
  el.loginModal.hidden = false;
  setTimeout(() => el.loginPass.focus(), 30);
});
el.btnCloseLogin.addEventListener("click", closeLoginModal);
el.btnCancelLogin.addEventListener("click", closeLoginModal);
el.loginModal.addEventListener("click", (e) => {
  if (e.target === el.loginModal) closeLoginModal();
});

el.loginForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  el.loginError.hidden = true;
  try {
    const res = await fetch("./api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: el.loginUser.value.trim(),
        password: el.loginPass.value,
      }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      el.loginError.textContent = data.error || "Credenciales inválidas.";
      el.loginError.hidden = false;
      return;
    }
    state.token = data.token;
    state.isAdmin = true;
    localStorage.setItem(TOKEN_KEY, data.token);
    closeLoginModal();
    updateAdminUI();
    renderBookcase();
  } catch {
    el.loginError.textContent = "No se pudo conectar con el servidor local.";
    el.loginError.hidden = false;
  }
});

el.btnLogout.addEventListener("click", async () => {
  try {
    await fetch("./api/logout", {
      method: "POST",
      headers: { Authorization: `Bearer ${state.token}` },
    });
  } catch {
    // Ignore
  }
  state.token = "";
  state.isAdmin = false;
  localStorage.removeItem(TOKEN_KEY);
  updateAdminUI();
  renderBookcase();
});

function closeUploadModal() {
  el.uploadModal.hidden = true;
  el.uploadError.hidden = true;
  el.uploadForm.reset();
}

el.btnOpenUpload.addEventListener("click", () => {
  el.uploadError.hidden = true;
  el.uploadModal.hidden = false;
});
el.btnCloseUpload.addEventListener("click", closeUploadModal);
el.btnCancelUpload.addEventListener("click", closeUploadModal);
el.uploadModal.addEventListener("click", (e) => {
  if (e.target === el.uploadModal) closeUploadModal();
});

el.uploadFile.addEventListener("change", () => {
  const file = el.uploadFile.files?.[0];
  if (file && !el.uploadBookTitle.value.trim()) {
    el.uploadBookTitle.value = file.name.replace(/\.pdf$/i, "").replace(/[_-]+/g, " ");
  }
});

el.uploadForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const file = el.uploadFile.files?.[0];
  if (!file) return;

  el.uploadError.hidden = true;
  el.btnSubmitUpload.disabled = true;
  el.btnSubmitUpload.textContent = "Subiendo…";

  try {
    const res = await fetch("./api/books", {
      method: "POST",
      headers: {
        "Content-Type": "application/pdf",
        Authorization: `Bearer ${state.token}`,
        "X-Book-Title": encodeURIComponent(el.uploadBookTitle.value.trim() || file.name),
        "X-Book-Filename": encodeURIComponent(file.name),
        "X-Book-Shelf": el.uploadShelf.value,
      },
      body: file,
    });
    const data = await res.json();
    if (!res.ok || !data.ok) {
      el.uploadError.textContent = data.error || "No se pudo subir el PDF.";
      el.uploadError.hidden = false;
      return;
    }
    state.library.books.push(data.book);
    closeUploadModal();
    renderBookcase();
  } catch {
    el.uploadError.textContent = "Error de conexión al guardar el archivo.";
    el.uploadError.hidden = false;
  } finally {
    el.btnSubmitUpload.disabled = false;
    el.btnSubmitUpload.textContent = "Guardar en estante";
  }
});

el.btnBackToShelf.addEventListener("click", () => closeReaderToShelf(true));
el.btnErrorBack.addEventListener("click", () => closeReaderToShelf(true));
el.btnFullscreen.addEventListener("click", toggleImmersiveFullscreen);
el.btnExitImmersive.addEventListener("click", exitImmersiveFullscreen);

el.btnSound.addEventListener("click", () => {
  state.soundEnabled = !state.soundEnabled;
  localStorage.setItem(SOUND_KEY, String(state.soundEnabled));
  updateSoundUI();
  if (state.soundEnabled) playMagazineTurnSound();
});

el.btnPrev.addEventListener("click", () => engine.flipPrev(false));
el.btnNext.addEventListener("click", () => engine.flipNext(false));
el.btnMobilePrev.addEventListener("click", () => engine.flipPrev(false));
el.btnMobileNext.addEventListener("click", () => engine.flipNext(false));

el.pageSlider.addEventListener("change", () => {
  const target = parseInt(el.pageSlider.value, 10);
  if (!Number.isNaN(target)) engine.goToPage(target);
});

window.addEventListener("popstate", () => {
  const params = new URLSearchParams(location.hash.replace(/^#/, ""));
  const bookId = params.get("libro");
  if (bookId) {
    const found = state.library.books.find((b) => b.id === bookId);
    if (found) openBookInReader(found, false);
  } else if (!el.readerView.hidden) {
    closeReaderToShelf(false);
  }
});

window.addEventListener("keydown", (e) => {
  if (!el.loginModal.hidden || !el.uploadModal.hidden) {
    if (e.key === "Escape") {
      closeLoginModal();
      closeUploadModal();
    }
    return;
  }
  if (el.readerView.hidden || e.target.matches("input, select, textarea")) return;

  if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
    e.preventDefault();
    engine.flipNext(false);
  } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
    e.preventDefault();
    engine.flipPrev(false);
  } else if (e.key === "Home") {
    e.preventDefault();
    engine.goToPage(1);
  } else if (e.key === "End") {
    e.preventDefault();
    engine.goToPage(engine.numPages);
  } else if (e.key.toLowerCase() === "f") {
    e.preventDefault();
    toggleImmersiveFullscreen();
  } else if (e.key === "Escape") {
    if (state.immersive) exitImmersiveFullscreen();
    else closeReaderToShelf(true);
  }
});

// External file drag-and-drop onto window (ignored when dragging an internal shelf book!)
let dragDepth = 0;
window.addEventListener("dragenter", (e) => {
  if (state.draggingBookId || !el.uploadModal.hidden) return;
  if (!e.dataTransfer?.types?.includes("Files")) return;
  e.preventDefault();
  dragDepth++;
  el.dropOverlay.hidden = false;
});
window.addEventListener("dragover", (e) => {
  if (state.draggingBookId) return;
  if (e.dataTransfer?.types?.includes("Files")) e.preventDefault();
});
window.addEventListener("dragleave", () => {
  if (state.draggingBookId) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) el.dropOverlay.hidden = true;
});
window.addEventListener("drop", (e) => {
  if (state.draggingBookId || !el.uploadModal.hidden) return;
  if (!e.dataTransfer?.files?.length) return;
  e.preventDefault();
  dragDepth = 0;
  el.dropOverlay.hidden = true;
  const file = e.dataTransfer.files[0];
  if (!file || (!file.type.includes("pdf") && !file.name.toLowerCase().endsWith(".pdf"))) return;

  const url = URL.createObjectURL(file);
  openBookInReader({
    id: "__local__",
    title: file.name.replace(/\.pdf$/i, ""),
    url,
  });
});

let resizeTimer;
window.addEventListener("resize", () => {
  if (el.readerView.hidden) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => engine.resize(), 90);
});

buildThemeMenus();
applyTheme(state.theme);
updateSoundUI();
fetchLibraryAndSession();
