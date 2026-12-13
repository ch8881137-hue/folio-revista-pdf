/**
 * High-Performance 60/120fps 2D Magazine Page-Curl Engine (Cushioned Landing Edition)
 * - Tangential 4*e*(1-e)^2 arc trajectory so the corner glides horizontally into rest with 0 vertical slam
 * - Smooth curvature lighting taper (curlFade) over the final 22% so specular highlight & crease dissolve naturally as paper flattens
 * - Zero mid-animation main-thread stalls & zero per-frame ctx.shadowBlur
 * - Immersive Fullscreen enlarged sizing + Mobile Single-Page Portrait Mode
 */

function clampToCircle(pt, cx, cy, radius) {
  const dx = pt.x - cx;
  const dy = pt.y - cy;
  const dist = Math.hypot(dx, dy);
  if (dist <= radius || dist === 0) return pt;
  const s = radius / dist;
  return { x: cx + dx * s, y: cy + dy * s };
}

function constrainCorner(p, w, h, isBottom, isForward) {
  const maxX = isForward ? w - 0.5 : w;
  const minX = isForward ? -w : -w + 0.5;
  let res = {
    x: Math.max(minX, Math.min(maxX, p.x)),
    y: p.y,
  };

  const primaryY = isBottom ? h : 0;
  const oppositeY = isBottom ? 0 : h;
  const diag = Math.hypot(w, h);

  for (let i = 0; i < 3; i++) {
    res = clampToCircle(res, 0, primaryY, w);
    res = clampToCircle(res, 0, oppositeY, diag);
  }
  return res;
}

function clipPolygonHalfPlane(poly, mx, my, nx, ny) {
  const out = [];
  const len = poly.length;
  if (len === 0) return out;

  for (let i = 0; i < len; i++) {
    const cur = poly[i];
    const prev = poly[(i + len - 1) % len];
    const curDist = (cur.x - mx) * nx + (cur.y - my) * ny;
    const prevDist = (prev.x - mx) * nx + (prev.y - my) * ny;

    if (curDist >= 0) {
      if (prevDist < 0) {
        const t = prevDist / (prevDist - curDist);
        out.push({
          x: prev.x + (cur.x - prev.x) * t,
          y: prev.y + (cur.y - prev.y) * t,
        });
      }
      out.push(cur);
    } else if (prevDist >= 0) {
      const t = prevDist / (prevDist - curDist);
      out.push({
        x: prev.x + (cur.x - prev.x) * t,
        y: prev.y + (cur.y - prev.y) * t,
      });
    }
  }
  return out;
}

function reflectPoint(pt, mx, my, nx, ny) {
  const d = (pt.x - mx) * nx + (pt.y - my) * ny;
  return {
    x: pt.x - 2 * d * nx,
    y: pt.y - 2 * d * ny,
  };
}

function tracePoly(ctx, poly, ox = 0, oy = 0) {
  if (poly.length < 3) return false;
  ctx.beginPath();
  ctx.moveTo(poly[0].x + ox, poly[0].y + oy);
  for (let i = 1; i < poly.length; i++) {
    ctx.lineTo(poly[i].x + ox, poly[i].y + oy);
  }
  ctx.closePath();
  return true;
}

/**
 * Immediate lift at t=0 + ultra-soft asymptotic cushion as t->1 (zero velocity & zero acceleration at landing)
 */
function easeCushionedTurn(t) {
  return 0.5 - 0.5 * Math.cos(Math.PI * Math.pow(t, 0.84));
}

function easeOutQuart(t) {
  return 1 - Math.pow(1 - t, 3.4);
}

export class MagazineFlipEngine {
  constructor(canvas, callbacks = {}) {
    this.canvas = canvas;
    // Opaque alpha:false swap-chain completely eliminates compositor alpha-buffer flashes!
    this.ctx = canvas.getContext("2d", { alpha: false });
    this.onSpreadChange = callbacks.onSpreadChange || (() => {});
    this.onTurnSound = callbacks.onTurnSound || (() => {});
    this.onIdle = callbacks.onIdle || (() => {});
    this.onResizeTarget = callbacks.onResizeTarget || (() => {});
    this.getPageBitmap = callbacks.getPageBitmap || (() => null);

    this.numPages = 0;
    this.pageAspect = 1 / 1.414;
    this.singlePage = false;
    this.immersive = false;
    this.spreads = [];
    this.spreadIndex = 0;

    this.dpr = 1;
    this.cssW = 800;
    this.cssH = 600;
    this.pageW = 360;
    this.pageH = 510;

    this.shadowPad = 44;
    this.singleShadowSprite = null;
    this.spreadShadowSprite = null;
    this.backdropSprite = null;

    // mode: "idle" | "hover" | "pending_press" | "drag" | "anim"
    this.mode = "idle";
    this.flipDir = "forward";
    this.isBottomCorner = true;
    this.cornerPos = null;
    this.hoverTarget = null;
    this.pressZone = null;
    this.wasHoveringOnPress = false;

    this.animStart = 0;
    this.animDuration = 680;
    this.animFrom = null;
    this.animTo = null;
    this.animArc = 0;
    this.animCompletesTurn = false;
    this.animUseEaseOut = false;

    this.pointerId = null;
    this.downTime = 0;
    this.downClient = { x: 0, y: 0 };
    this.lastDragX = 0;
    this.dragVelX = 0;
    this.lastTickTime = 0;

    this.rafId = null;
    this._bindEvents();
  }

  isBusy() {
    return this.mode !== "idle";
  }

  setImmersive(flag) {
    const next = Boolean(flag);
    if (this.immersive !== next) {
      this.immersive = next;
      this.resize(false);
    }
  }

  setDocument(numPages, pageAspect) {
    this.numPages = numPages;
    this.pageAspect = pageAspect || 1 / 1.414;
    this.mode = "idle";
    this.cornerPos = null;
    this.hoverTarget = null;
    this.pressZone = null;
    this.spreadIndex = 0;
    this.resize(true);
    this._notifyChange();
  }

  _buildSpreads(n, single) {
    if (n <= 0) return [];
    if (single) {
      const list = [];
      for (let p = 1; p <= n; p++) list.push({ left: null, right: p });
      return list;
    }
    const list = [{ left: null, right: 1 }];
    for (let p = 2; p <= n; p += 2) {
      list.push({
        left: p,
        right: p + 1 <= n ? p + 1 : null,
      });
    }
    return list;
  }

  getPageDimensionTarget() {
    return {
      width: Math.max(240, Math.round(this.pageW)),
      height: Math.max(320, Math.round(this.pageH)),
      dpr: this.dpr,
    };
  }

  canFlipForward() {
    return this.spreadIndex < this.spreads.length - 1;
  }

  canFlipBackward() {
    return this.spreadIndex > 0;
  }

  getCurrentPages() {
    if (!this.spreads.length) return { left: null, right: null };
    return this.spreads[this.spreadIndex] || { left: null, right: null };
  }

  getActiveFirstPage() {
    const sp = this.getCurrentPages();
    return sp.left ?? sp.right ?? 1;
  }

  resize(forceRebuild = false) {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();

    this.cssW = Math.max(260, Math.floor(rect.width));
    this.cssH = Math.max(260, Math.floor(rect.height));

    // Adaptive DPR keeps pixel fill-rate effortless at 60/120fps even on large fullscreen monitors
    const area = this.cssW * this.cssH;
    const maxDpr = area > 1250000 ? 1.6 : 1.9;
    this.dpr = Math.min(window.devicePixelRatio || 1, maxDpr);

    this.canvas.width = Math.floor(this.cssW * this.dpr);
    this.canvas.height = Math.floor(this.cssH * this.dpr);
    this.canvas.style.width = `${this.cssW}px`;
    this.canvas.style.height = `${this.cssH}px`;

    const wantSingle = this.cssW < 760 || this.cssW / this.cssH < 0.95;
    const activePage = this.numPages > 0 ? this.getActiveFirstPage() : 1;

    if (forceRebuild || wantSingle !== this.singlePage || !this.spreads.length) {
      this.singlePage = wantSingle;
      this.spreads = this._buildSpreads(this.numPages, this.singlePage);
      let idx = 0;
      for (let i = 0; i < this.spreads.length; i++) {
        if (this.spreads[i].left === activePage || this.spreads[i].right === activePage) {
          idx = i;
          break;
        }
      }
      this.spreadIndex = idx;
      this.mode = "idle";
      this.cornerPos = null;
    }

    // Dedicated top & bottom HUD rows guarantee buttons never overlap; keep >=66px side lanes for < and > arrows
    let padX;
    let padY;
    if (this.immersive) {
      padX = this.singlePage ? 8 : Math.max(66, this.cssW * 0.045);
      padY = this.singlePage ? 10 : Math.max(18, this.cssH * 0.024);
    } else {
      padX = this.singlePage
        ? Math.max(14, this.cssW * 0.04)
        : Math.max(68, this.cssW * 0.06);
      padY = this.singlePage
        ? Math.max(14, this.cssH * 0.028)
        : Math.max(22, this.cssH * 0.042);
    }

    const availW = Math.max(200, this.cssW - padX * 2);
    const availH = Math.max(200, this.cssH - padY * 2);

    const prevPageH = this.pageH;
    if (this.singlePage) {
      let h = availH;
      let w = h * this.pageAspect;
      if (w > availW) {
        w = availW;
        h = w / this.pageAspect;
      }
      this.pageW = Math.floor(w);
      this.pageH = Math.floor(h);
    } else {
      let h = availH;
      let w = h * this.pageAspect;
      if (w * 2 > availW) {
        w = availW / 2;
        h = w / this.pageAspect;
      }
      this.pageW = Math.floor(w);
      this.pageH = Math.floor(h);
    }

    this._bakeBackdropSprite();
    this._bakeShadowSprites();
    if (!forceRebuild && Math.abs(this.pageH - prevPageH) > 45) {
      this.onResizeTarget(this.getPageDimensionTarget());
    }
    this._notifyChange();
    this.requestRender();
  }

  refreshTheme() {
    this._bakeBackdropSprite();
    this.requestRender();
  }

  _bakeBackdropSprite() {
    const bw = Math.max(16, this.cssW);
    const bh = Math.max(16, this.cssH);
    const c = document.createElement("canvas");
    c.width = bw;
    c.height = bh;
    const bctx = c.getContext("2d", { alpha: false });

    // Resolve OKLCH CSS custom properties into exact 8-bit sRGB strings so GPU gradients never flicker color space
    const probe = document.createElement("canvas");
    probe.width = 1;
    probe.height = 1;
    const pctx = probe.getContext("2d", { willReadFrequently: true });
    const toRgb = (cssColor, fallback) => {
      try {
        pctx.clearRect(0, 0, 1, 1);
        pctx.fillStyle = fallback;
        pctx.fillStyle = cssColor;
        pctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = pctx.getImageData(0, 0, 1, 1).data;
        return `rgb(${r}, ${g}, ${b})`;
      } catch {
        return fallback;
      }
    };

    const styles = getComputedStyle(document.documentElement);
    const glow = toRgb(styles.getPropertyValue("--color-desk-glow").trim(), "rgb(248, 234, 236)");
    const mid = toRgb(styles.getPropertyValue("--color-desk-mid").trim(), "rgb(239, 218, 221)");
    const edge = toRgb(styles.getPropertyValue("--color-desk-edge").trim(), "rgb(226, 200, 204)");

    bctx.fillStyle = edge;
    bctx.fillRect(0, 0, bw, bh);

    const rect = this.canvas.getBoundingClientRect();
    const winW = Math.max(bw, window.innerWidth || bw);
    const winH = Math.max(bh, window.innerHeight || bh);
    const cx = winW * 0.5 - rect.left;
    const cy = winH * 0.47 - rect.top;
    const radius = Math.max(winW, winH) * 0.68;
    const g = bctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    g.addColorStop(0, glow);
    g.addColorStop(0.54, mid);
    g.addColorStop(1, edge);
    bctx.fillStyle = g;
    bctx.fillRect(0, 0, bw, bh);

    this.backdropSprite = c;
  }

  _bakeShadowSprites() {
    const pad = this.shadowPad;
    const scale = 0.5;

    const makeSprite = (boxW, boxH) => {
      const cw = Math.max(16, Math.round((boxW + pad * 2) * scale));
      const ch = Math.max(16, Math.round((boxH + pad * 2) * scale));
      const c = document.createElement("canvas");
      c.width = cw;
      c.height = ch;
      const sctx = c.getContext("2d");
      sctx.scale(scale, scale);

      // Warm natural umber studio shadow (never looks bluish against warm pink or linen backdrops!)
      sctx.save();
      sctx.shadowColor = "rgba(44, 24, 28, 0.34)";
      sctx.shadowBlur = 30;
      sctx.shadowOffsetX = 0;
      sctx.shadowOffsetY = 13;
      sctx.fillStyle = "rgba(44, 24, 28, 0.24)";
      sctx.fillRect(pad + 2, pad + 2, boxW - 4, boxH - 4);
      sctx.restore();

      sctx.save();
      sctx.shadowColor = "rgba(44, 24, 28, 0.22)";
      sctx.shadowBlur = 8;
      sctx.shadowOffsetX = 0;
      sctx.shadowOffsetY = 3;
      sctx.fillStyle = "rgba(44, 24, 28, 0.15)";
      sctx.fillRect(pad + 1, pad + 1, boxW - 2, boxH - 2);
      sctx.restore();

      return c;
    };

    this.singleShadowSprite = makeSprite(this.pageW, this.pageH);
    this.spreadShadowSprite = makeSprite(this.pageW * 2, this.pageH);
  }

  _getRestSpineOffset(index) {
    if (this.singlePage) return -this.pageW * 0.5;
    const sp = this.spreads[index];
    if (!sp) return 0;
    if (sp.left === null && sp.right !== null) return -this.pageW * 0.5;
    if (sp.left !== null && sp.right === null) return this.pageW * 0.5;
    return 0;
  }

  _getCurrentSpineCenter() {
    const baseOffset = this._getRestSpineOffset(this.spreadIndex);
    let offset = baseOffset;

    if (!this.singlePage && (this.mode === "drag" || this.mode === "anim") && this.cornerPos) {
      const targetIndex =
        this.flipDir === "forward" ? this.spreadIndex + 1 : this.spreadIndex - 1;
      if (targetIndex >= 0 && targetIndex < this.spreads.length) {
        const nextOffset = this._getRestSpineOffset(targetIndex);
        const progress = this._getFlipProgress();
        offset = baseOffset + (nextOffset - baseOffset) * progress;
      }
    }

    return {
      x: this.cssW * 0.5 + offset,
      y: (this.cssH - this.pageH) * 0.5,
    };
  }

  _getFlipProgress() {
    if (!this.cornerPos) return 0;
    const w = this.pageW;
    if (this.singlePage && this.flipDir === "backward") {
      return Math.max(0, Math.min(1, (this.cornerPos.x + w) / (2 * w)));
    }
    if (this.flipDir === "forward") {
      return Math.max(0, Math.min(1, (w - this.cornerPos.x) / (2 * w)));
    }
    return Math.max(0, Math.min(1, (this.cornerPos.x + w) / (2 * w)));
  }

  _clientToSpine(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const cx = clientX - rect.left;
    const cy = clientY - rect.top;
    const spine = this._getCurrentSpineCenter();
    return {
      x: cx - spine.x,
      y: cy - spine.y,
    };
  }

  flipNext(preferTop = false, fromExistingCorner = null) {
    if (this.mode === "anim") this._finishAnimationImmediate();
    if (!this.canFlipForward()) return;

    const w = this.pageW;
    const h = this.pageH;
    const useBottom = !preferTop;

    let startPt = fromExistingCorner;
    if (
      !startPt &&
      this.cornerPos &&
      this.flipDir === "forward" &&
      this.isBottomCorner === useBottom &&
      (this.mode === "hover" || this.mode === "pending_press")
    ) {
      startPt = { ...this.cornerPos };
    }
    if (!startPt) {
      startPt = {
        x: w - 16,
        y: useBottom ? h - 12 : 12,
      };
    }

    this.flipDir = "forward";
    this.isBottomCorner = useBottom;

    const endY = useBottom ? h : 0;
    const dur = this.singlePage ? 580 : 680;

    this._startAnimation(
      startPt,
      { x: -w, y: endY },
      useBottom ? -h * 0.25 : h * 0.25,
      dur,
      true,
      false
    );
  }

  flipPrev(preferTop = false, fromExistingCorner = null) {
    if (this.mode === "anim") this._finishAnimationImmediate();
    if (!this.canFlipBackward()) return;

    const w = this.pageW;
    const h = this.pageH;
    const useBottom = !preferTop;

    let startPt = fromExistingCorner;
    if (
      !startPt &&
      !this.singlePage &&
      this.cornerPos &&
      this.flipDir === "backward" &&
      this.isBottomCorner === useBottom &&
      (this.mode === "hover" || this.mode === "pending_press")
    ) {
      startPt = { ...this.cornerPos };
    }
    if (!startPt) {
      startPt = this.singlePage
        ? { x: -w + 20, y: useBottom ? h - 12 : 12 }
        : { x: -w + 16, y: useBottom ? h - 12 : 12 };
    }

    this.flipDir = "backward";
    this.isBottomCorner = useBottom;

    const endY = useBottom ? h : 0;
    const dur = this.singlePage ? 580 : 680;

    this._startAnimation(
      startPt,
      { x: this.singlePage ? w - 0.5 : w, y: endY },
      useBottom ? -h * 0.23 : h * 0.23,
      dur,
      true,
      false
    );
  }

  goToPage(pageNum) {
    if (!this.spreads.length) return;
    const clamped = Math.max(1, Math.min(this.numPages, pageNum));
    let targetIdx = 0;
    for (let i = 0; i < this.spreads.length; i++) {
      if (this.spreads[i].left === clamped || this.spreads[i].right === clamped) {
        targetIdx = i;
        break;
      }
    }
    if (targetIdx === this.spreadIndex) return;
    if (targetIdx === this.spreadIndex + 1) {
      this.flipNext(false);
    } else if (targetIdx === this.spreadIndex - 1) {
      this.flipPrev(false);
    } else {
      this.mode = "idle";
      this.cornerPos = null;
      if (targetIdx > this.spreadIndex) {
        this.spreadIndex = targetIdx - 1;
        this.flipNext(false);
      } else {
        this.spreadIndex = targetIdx + 1;
        this.flipPrev(false);
      }
    }
  }

  _startAnimation(fromPt, toPt, arcHeight, durationMs, completesTurn, useEaseOut = false) {
    this.mode = "anim";
    this.animFrom = { ...fromPt };
    this.animTo = { ...toPt };
    this.animArc = arcHeight;
    this.animDuration = durationMs;
    this.animCompletesTurn = completesTurn;
    this.animUseEaseOut = useEaseOut;
    this.animStart = performance.now();
    this.cornerPos = constrainCorner(
      fromPt,
      this.pageW,
      this.pageH,
      this.isBottomCorner,
      this.singlePage ? true : this.flipDir === "forward"
    );
    if (completesTurn) {
      this.onTurnSound();
    }
    // Always render strictly inside VSync requestAnimationFrame (never mid-event!)
    this._scheduleLoop();
  }

  _finishAnimationImmediate() {
    if (this.mode !== "anim") return;
    if (this.animCompletesTurn) {
      this.spreadIndex += this.flipDir === "forward" ? 1 : -1;
      this._notifyChange();
    }
    this.mode = "idle";
    this.cornerPos = null;
    this.hoverTarget = null;
    this.onIdle();
  }

  _notifyChange() {
    const sp = this.getCurrentPages();
    this.onSpreadChange({
      spreadIndex: this.spreadIndex,
      totalSpreads: this.spreads.length,
      leftPage: sp.left,
      rightPage: sp.right,
      numPages: this.numPages,
      singlePage: this.singlePage,
    });
  }

  _detectHitZone(spPt) {
    const w = this.pageW;
    const h = this.pageH;
    const sp = this.getCurrentPages();
    if (!sp || spPt.y < -24 || spPt.y > h + 24) return null;

    if (this.singlePage) {
      if (spPt.x < -20 || spPt.x > w + 20) return null;
      const isBottom = spPt.y >= h * 0.5;
      if (spPt.x >= w * 0.66 && this.canFlipForward()) {
        const cornerDist = Math.hypot(w - spPt.x, (isBottom ? h : 0) - spPt.y);
        return { dir: "forward", isBottom, isCorner: cornerDist < Math.min(96, w * 0.32) };
      }
      if (spPt.x <= w * 0.34 && this.canFlipBackward()) {
        return { dir: "backward", isBottom, isCorner: false };
      }
      if (this.canFlipForward() || this.canFlipBackward()) {
        return { dir: "swipe_either", isBottom, isCorner: false };
      }
      return null;
    }

    if (sp.right !== null && this.canFlipForward() && spPt.x >= w * 0.55 && spPt.x <= w + 24) {
      const isBottom = spPt.y >= h * 0.5;
      const cornerDist = Math.hypot(w - spPt.x, (isBottom ? h : 0) - spPt.y);
      return {
        dir: "forward",
        isBottom,
        isCorner: cornerDist < Math.min(115, w * 0.34),
      };
    }

    if (sp.left !== null && this.canFlipBackward() && spPt.x <= -w * 0.55 && spPt.x >= -w - 24) {
      const isBottom = spPt.y >= h * 0.5;
      const cornerDist = Math.hypot(-w - spPt.x, (isBottom ? h : 0) - spPt.y);
      return {
        dir: "backward",
        isBottom,
        isCorner: cornerDist < Math.min(115, w * 0.34),
      };
    }

    return null;
  }

  _bindEvents() {
    this.canvas.addEventListener("pointermove", (e) => {
      const pt = this._clientToSpine(e.clientX, e.clientY);

      if (this.mode === "pending_press" && e.pointerId === this.pointerId) {
        const dx = e.clientX - this.downClient.x;
        const dy = e.clientY - this.downClient.y;
        if (Math.hypot(dx, dy) > 7) {
          let dir = this.pressZone.dir;
          if (dir === "swipe_either") {
            if (dx < 0 && this.canFlipForward()) dir = "forward";
            else if (dx > 0 && this.canFlipBackward()) dir = "backward";
            else return;
          }
          this.mode = "drag";
          this.flipDir = dir;
          this.canvas.style.cursor = "grabbing";

          if (!this.cornerPos) {
            const w = this.pageW;
            const h = this.pageH;
            this.cornerPos =
              this.singlePage && dir === "backward"
                ? { x: -w + 18, y: this.isBottomCorner ? h - 12 : 12 }
                : {
                    x: dir === "forward" ? w - 18 : -w + 18,
                    y: this.isBottomCorner ? h - 14 : 14,
                  };
          }
        } else {
          return;
        }
      }

      if (this.mode === "drag" && e.pointerId === this.pointerId) {
        this.dragVelX = e.clientX - this.lastDragX;
        this.lastDragX = e.clientX;

        let targetPt = pt;
        if (this.singlePage && this.flipDir === "backward") {
          const deltaX = Math.max(0, e.clientX - this.downClient.x);
          const mappedX = -this.pageW + 18 + deltaX * 1.65;
          targetPt = {
            x: Math.max(-this.pageW + 8, Math.min(this.pageW - 0.5, mappedX)),
            y: this.isBottomCorner ? Math.min(this.pageH, pt.y) : Math.max(0, pt.y),
          };
        } else {
          const prev = this.cornerPos || pt;
          targetPt = {
            x: prev.x + (pt.x - prev.x) * 0.58,
            y: prev.y + (pt.y - prev.y) * 0.58,
          };
        }

        this.cornerPos = constrainCorner(
          targetPt,
          this.pageW,
          this.pageH,
          this.isBottomCorner,
          this.singlePage ? true : this.flipDir === "forward"
        );
        this.requestRender();
        return;
      }

      if (this.mode === "anim" || this.mode === "pending_press" || e.pointerType === "touch") {
        return;
      }

      const zone = this._detectHitZone(pt);
      this.canvas.style.cursor =
        zone && zone.dir !== "swipe_either" ? "grab" : "default";

      if (zone && zone.isCorner) {
        const w = this.pageW;
        const h = this.pageH;
        const peelX = zone.dir === "forward" ? w - 38 : -w + 38;
        const peelY = zone.isBottom ? h - 30 : 30;

        if (
          this.mode !== "hover" ||
          this.flipDir !== zone.dir ||
          this.isBottomCorner !== zone.isBottom
        ) {
          this.mode = "hover";
          this.flipDir = zone.dir;
          this.isBottomCorner = zone.isBottom;
          if (!this.cornerPos) {
            this.cornerPos = {
              x: zone.dir === "forward" ? w - 2 : -w + 2,
              y: zone.isBottom ? h - 2 : 2,
            };
          }
        }
        this.hoverTarget = { x: peelX, y: peelY };
        this._scheduleLoop();
      } else if (this.mode === "hover") {
        const w = this.pageW;
        const h = this.pageH;
        this.hoverTarget = {
          x: this.flipDir === "forward" ? w - 0.5 : -w + 0.5,
          y: this.isBottomCorner ? h : 0,
        };
        this._scheduleLoop();
      }
    });

    this.canvas.addEventListener("pointerleave", () => {
      if (this.mode === "hover") {
        const w = this.pageW;
        const h = this.pageH;
        this.hoverTarget = {
          x: this.flipDir === "forward" ? w - 0.5 : -w + 0.5,
          y: this.isBottomCorner ? h : 0,
        };
        this._scheduleLoop();
      }
    });

    this.canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      if (this.mode === "anim") this._finishAnimationImmediate();

      const pt = this._clientToSpine(e.clientX, e.clientY);
      const zone = this._detectHitZone(pt);
      if (!zone) return;

      this.pointerId = e.pointerId;
      this.canvas.setPointerCapture(e.pointerId);
      this.downTime = performance.now();
      this.downClient = { x: e.clientX, y: e.clientY };
      this.lastDragX = e.clientX;
      this.dragVelX = 0;

      this.wasHoveringOnPress = this.mode === "hover" && this.cornerPos !== null;
      this.pressZone = zone;
      if (!this.wasHoveringOnPress) {
        this.isBottomCorner = zone.isBottom;
        if (zone.dir !== "swipe_either") this.flipDir = zone.dir;
      }
      this.mode = "pending_press";
    });

    const endDrag = (e) => {
      if (e.pointerId !== this.pointerId) return;
      this.canvas.releasePointerCapture?.(e.pointerId);
      this.pointerId = null;
      this.canvas.style.cursor = "default";

      if (this.mode === "pending_press") {
        const zone = this.pressZone;
        const savedCorner =
          this.wasHoveringOnPress && this.cornerPos ? { ...this.cornerPos } : null;
        this.pressZone = null;

        if (zone && zone.dir === "forward") {
          this.flipNext(!this.isBottomCorner, savedCorner);
        } else if (zone && zone.dir === "backward") {
          this.flipPrev(!this.isBottomCorner, savedCorner);
        } else {
          this.mode = "idle";
          this.cornerPos = null;
          this.requestRender();
        }
        return;
      }

      if (this.mode !== "drag") return;

      const w = this.pageW;
      const h = this.pageH;
      const endY = this.isBottomCorner ? h : 0;

      if (this.singlePage && this.flipDir === "backward") {
        const shouldComplete = this.cornerPos.x > -w * 0.35 || this.dragVelX > 5;
        const destX = shouldComplete ? w - 0.5 : -w;
        const distRatio = Math.abs(destX - this.cornerPos.x) / (2 * w);
        const dur = Math.max(220, Math.min(520, distRatio * 560));
        this._startAnimation(this.cornerPos, { x: destX, y: endY }, 0, dur, shouldComplete, true);
        return;
      }

      const shouldComplete =
        this.flipDir === "forward"
          ? this.cornerPos.x < w * 0.22 || this.dragVelX < -5
          : this.cornerPos.x > -w * 0.22 || this.dragVelX > 5;

      const destX = shouldComplete
        ? this.flipDir === "forward"
          ? -w
          : w
        : this.flipDir === "forward"
          ? w - 0.5
          : -w + 0.5;

      const distRatio = Math.abs(destX - this.cornerPos.x) / (2 * w);
      const dur = Math.max(240, Math.min(560, distRatio * 600));
      this._startAnimation(this.cornerPos, { x: destX, y: endY }, 0, dur, shouldComplete, true);
    };

    this.canvas.addEventListener("pointerup", endDrag);
    this.canvas.addEventListener("pointercancel", endDrag);
  }

  requestRender() {
    this._scheduleLoop();
  }

  _scheduleLoop() {
    if (this.rafId !== null) return;
    this.rafId = requestAnimationFrame((now) => this._tick(now));
  }

  _tick(now) {
    this.rafId = null;
    const dt = Math.min(0.05, Math.max(0.004, (now - (this.lastTickTime || now - 16)) / 1000));
    this.lastTickTime = now;
    let keepRunning = false;

    if (this.mode === "anim") {
      const rawT = Math.min(1, (now - this.animStart) / this.animDuration);
      if (rawT >= 1) {
        this._finishAnimationImmediate();
      } else {
        const e = this.animUseEaseOut ? easeOutQuart(rawT) : easeCushionedTurn(rawT);
        // Tangential 4 * e * (1 - e)^2 arc: peaks smoothly early and approaches y=endY tangentially with 0 vertical slam!
        const arcFactor = 4 * e * (1 - e) * (1 - e);
        const arcOffset = arcFactor * this.animArc;
        const pt = {
          x: this.animFrom.x + (this.animTo.x - this.animFrom.x) * e,
          y: this.animFrom.y + (this.animTo.y - this.animFrom.y) * e + arcOffset,
        };
        this.cornerPos = constrainCorner(
          pt,
          this.pageW,
          this.pageH,
          this.isBottomCorner,
          this.singlePage ? true : this.flipDir === "forward"
        );
        keepRunning = true;
      }
    } else if (this.mode === "hover" && this.hoverTarget && this.cornerPos) {
      const dx = this.hoverTarget.x - this.cornerPos.x;
      const dy = this.hoverTarget.y - this.cornerPos.y;
      if (Math.hypot(dx, dy) < 0.6) {
        this.cornerPos = { ...this.hoverTarget };
        const restX = this.flipDir === "forward" ? this.pageW - 0.5 : -this.pageW + 0.5;
        if (Math.abs(this.cornerPos.x - restX) < 1) {
          this.mode = "idle";
          this.cornerPos = null;
          this.hoverTarget = null;
          this.onIdle();
        }
      } else {
        const alpha = 1 - Math.exp(-dt * 18);
        this.cornerPos = constrainCorner(
          {
            x: this.cornerPos.x + dx * alpha,
            y: this.cornerPos.y + dy * alpha,
          },
          this.pageW,
          this.pageH,
          this.isBottomCorner,
          this.singlePage ? true : this.flipDir === "forward"
        );
        keepRunning = true;
      }
    }

    this._draw();
    if (keepRunning) this._scheduleLoop();
  }

  _drawPageContent(pageNum, x, y, w, h, side) {
    const ctx = this.ctx;
    ctx.fillStyle = "#fcfbf8";
    ctx.fillRect(x, y, w, h);

    const bmp = this.getPageBitmap(pageNum);
    if (bmp) {
      ctx.drawImage(bmp, x, y, w, h);
    } else {
      ctx.fillStyle = "rgba(0, 0, 0, 0.045)";
      ctx.fillRect(x + w * 0.12, y + h * 0.12, w * 0.5, 11);
      ctx.fillRect(x + w * 0.12, y + h * 0.18, w * 0.76, 7);
      ctx.fillRect(x + w * 0.12, y + h * 0.22, w * 0.68, 7);
    }

    const spineW = Math.min(38, w * 0.1);
    if (side === "left") {
      const g = ctx.createLinearGradient(x + w - spineW, 0, x + w, 0);
      g.addColorStop(0, "rgba(0, 0, 0, 0)");
      g.addColorStop(0.55, "rgba(255, 255, 255, 0.16)");
      g.addColorStop(0.86, "rgba(0, 0, 0, 0.05)");
      g.addColorStop(1, "rgba(0, 0, 0, 0.2)");
      ctx.fillStyle = g;
      ctx.fillRect(x + w - spineW, y, spineW, h);
    } else if (side === "right") {
      const g = ctx.createLinearGradient(x, 0, x + spineW, 0);
      g.addColorStop(0, this.singlePage ? "rgba(0, 0, 0, 0.1)" : "rgba(0, 0, 0, 0.2)");
      g.addColorStop(0.16, "rgba(0, 0, 0, 0.04)");
      g.addColorStop(0.45, "rgba(255, 255, 255, 0.14)");
      g.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(x, y, spineW, h);
    }
  }

  _drawPaperThickness(hasLeft, hasRight) {
    if (this.singlePage) {
      const remaining = this.spreads.length - 1 - this.spreadIndex;
      const layers = Math.min(3, remaining);
      for (let i = layers; i >= 1; i--) {
        this.ctx.fillStyle = i % 2 === 0 ? "#dfdad0" : "#f4f1ea";
        this.ctx.fillRect(this.pageW + (i - 1) * 1.2, i * 0.7, 1.3, this.pageH - i * 1.4);
      }
      return;
    }

    const ctx = this.ctx;
    const w = this.pageW;
    const h = this.pageH;

    if (hasLeft && this.spreadIndex > 1) {
      const layers = Math.min(4, this.spreadIndex - 1);
      for (let i = layers; i >= 1; i--) {
        ctx.fillStyle = i % 2 === 0 ? "#dfdad0" : "#f4f1ea";
        ctx.fillRect(-w - i * 1.4, i * 0.6, 1.5, h - i * 1.2);
      }
    }

    const remaining = this.spreads.length - 1 - this.spreadIndex;
    if (hasRight && remaining > 1) {
      const layers = Math.min(4, remaining - 1);
      for (let i = layers; i >= 1; i--) {
        ctx.fillStyle = i % 2 === 0 ? "#dfdad0" : "#f4f1ea";
        ctx.fillRect(w + (i - 1) * 1.4, i * 0.6, 1.5, h - i * 1.2);
      }
    }
  }

  _drawCachedDropShadow(leftAlpha, rightAlpha) {
    const pad = this.shadowPad;
    const w = this.pageW;
    const h = this.pageH;
    const la = Number(leftAlpha);
    const ra = Number(rightAlpha);

    if (la >= 0.99 && ra >= 0.99 && this.spreadShadowSprite) {
      this.ctx.drawImage(this.spreadShadowSprite, -w - pad, -pad, w * 2 + pad * 2, h + pad * 2);
      return;
    }
    if (la > 0.01 && this.singleShadowSprite) {
      this.ctx.save();
      this.ctx.globalAlpha = Math.min(1, la);
      this.ctx.drawImage(this.singleShadowSprite, -w - pad, -pad, w + pad * 2, h + pad * 2);
      this.ctx.restore();
    }
    if (ra > 0.01 && this.singleShadowSprite) {
      this.ctx.save();
      this.ctx.globalAlpha = Math.min(1, ra);
      this.ctx.drawImage(this.singleShadowSprite, -pad, -pad, w + pad * 2, h + pad * 2);
      this.ctx.restore();
    }
  }

  _draw() {
    const ctx = this.ctx;
    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.backdropSprite) {
      ctx.drawImage(this.backdropSprite, 0, 0, this.cssW, this.cssH);
    } else {
      ctx.fillStyle = "#eed9dc";
      ctx.fillRect(0, 0, this.cssW, this.cssH);
    }

    const isCurling = this.mode !== "idle" && this.cornerPos !== null;
    const progress = isCurling ? this._getFlipProgress() : 0;

    // Switch back to high-order smoothing in the final 8% of landing so resting transition has 0 texture shift!
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = isCurling && progress < 0.92 ? "medium" : "high";

    if (!this.spreads.length) {
      ctx.restore();
      return;
    }

    const spine = this._getCurrentSpineCenter();
    ctx.translate(spine.x, spine.y);

    const w = this.pageW;
    const h = this.pageH;
    const cur = this.getCurrentPages();

    if (!isCurling) {
      this._drawCachedDropShadow(cur.left !== null, cur.right !== null);
      this._drawPaperThickness(cur.left !== null, cur.right !== null);
      if (cur.left !== null) this._drawPageContent(cur.left, -w, 0, w, h, "left");
      if (cur.right !== null) this._drawPageContent(cur.right, 0, 0, w, h, "right");
      if (cur.left !== null && cur.right !== null) {
        ctx.fillStyle = "rgba(0, 0, 0, 0.22)";
        ctx.fillRect(-0.5, 0, 1, h);
      }
      ctx.restore();
      return;
    }

    if (this.singlePage) {
      this._drawSinglePageCurl(cur, w, h, progress);
      ctx.restore();
      return;
    }

    const isFwd = this.flipDir === "forward";
    const targetSpread = isFwd
      ? this.spreads[this.spreadIndex + 1]
      : this.spreads[this.spreadIndex - 1];

    // Smooth continuous cross-fade of left/right desk drop shadows (0 abrupt 1-frame shadow pops!)
    const curL = cur.left !== null ? 1 : 0;
    const curR = cur.right !== null ? 1 : 0;
    const nextL = targetSpread && targetSpread.left !== null ? 1 : 0;
    const nextR = targetSpread && targetSpread.right !== null ? 1 : 0;
    const shadowLeftAlpha = curL + (nextL - curL) * Math.pow(progress, 1.4);
    const shadowRightAlpha = curR + (nextR - curR) * (1 - Math.pow(1 - progress, 1.4));

    this._drawCachedDropShadow(shadowLeftAlpha, shadowRightAlpha);
    this._drawPaperThickness(shadowLeftAlpha > 0.5, shadowRightAlpha > 0.5);

    const c0 = { x: isFwd ? w : -w, y: this.isBottomCorner ? h : 0 };
    const p = this.cornerPos;
    const dx = c0.x - p.x;
    const dy = c0.y - p.y;
    const dist = Math.hypot(dx, dy);

    if (dist < 0.8) {
      if (cur.left !== null) this._drawPageContent(cur.left, -w, 0, w, h, "left");
      if (cur.right !== null) this._drawPageContent(cur.right, 0, 0, w, h, "right");
      ctx.restore();
      return;
    }

    // Smooth paper-flattening fade: cylindrical curl light dissolves naturally as paper settles flat (progress -> 1)
    const endTaper = progress > 0.76 ? Math.max(0, (1 - progress) / 0.24) : 1;
    const startTaper = progress < 0.025 ? Math.max(0.2, progress / 0.025) : 1;
    const curlFade = endTaper * startTaper;

    const nx = dx / dist;
    const ny = dy / dist;
    const mx = (c0.x + p.x) * 0.5;
    const my = (c0.y + p.y) * 0.5;

    const activeRect = isFwd
      ? [
          { x: 0, y: 0 },
          { x: w, y: 0 },
          { x: w, y: h },
          { x: 0, y: h },
        ]
      : [
          { x: -w, y: 0 },
          { x: 0, y: 0 },
          { x: 0, y: h },
          { x: -w, y: h },
        ];

    const peeledPoly = clipPolygonHalfPlane(activeRect, mx, my, nx, ny);
    const unpeeledPoly = clipPolygonHalfPlane(activeRect, mx, my, -nx, -ny);
    const flapPoly = peeledPoly.map((pt) => reflectPoint(pt, mx, my, nx, ny));

    if (isFwd) {
      if (cur.left !== null) this._drawPageContent(cur.left, -w, 0, w, h, "left");

      if (targetSpread && targetSpread.right !== null && peeledPoly.length >= 3) {
        ctx.save();
        tracePoly(ctx, peeledPoly);
        ctx.clip();
        this._drawPageContent(targetSpread.right, 0, 0, w, h, "right");

        if (curlFade > 0.01) {
          const tuckW = Math.min(68, dist * 0.34);
          const tg = ctx.createLinearGradient(mx, my, mx + nx * tuckW, my + ny * tuckW);
          tg.addColorStop(0, `rgba(0, 0, 0, ${(0.32 * curlFade).toFixed(3)})`);
          tg.addColorStop(0.38, `rgba(0, 0, 0, ${(0.1 * curlFade).toFixed(3)})`);
          tg.addColorStop(1, "rgba(0, 0, 0, 0)");
          ctx.fillStyle = tg;
          ctx.fillRect(0, 0, w, h);
        }
        ctx.restore();
      }

      if (cur.right !== null && unpeeledPoly.length >= 3) {
        if (!targetSpread || targetSpread.right === null) {
          this._drawFeatheredPolyShadow(unpeeledPoly, 1, 0.22 * curlFade);
        }
        ctx.save();
        tracePoly(ctx, unpeeledPoly);
        ctx.clip();
        this._drawPageContent(cur.right, 0, 0, w, h, "right");
        ctx.restore();
      }
    } else {
      if (cur.right !== null) this._drawPageContent(cur.right, 0, 0, w, h, "right");

      if (targetSpread && targetSpread.left !== null && peeledPoly.length >= 3) {
        ctx.save();
        tracePoly(ctx, peeledPoly);
        ctx.clip();
        this._drawPageContent(targetSpread.left, -w, 0, w, h, "left");

        if (curlFade > 0.01) {
          const tuckW = Math.min(68, dist * 0.34);
          const tg = ctx.createLinearGradient(mx, my, mx + nx * tuckW, my + ny * tuckW);
          tg.addColorStop(0, `rgba(0, 0, 0, ${(0.32 * curlFade).toFixed(3)})`);
          tg.addColorStop(0.38, `rgba(0, 0, 0, ${(0.1 * curlFade).toFixed(3)})`);
          tg.addColorStop(1, "rgba(0, 0, 0, 0)");
          ctx.fillStyle = tg;
          ctx.fillRect(-w, 0, w, h);
        }
        ctx.restore();
      }

      if (cur.left !== null && unpeeledPoly.length >= 3) {
        if (!targetSpread || targetSpread.left === null) {
          this._drawFeatheredPolyShadow(unpeeledPoly, -1, 0.22 * curlFade);
        }
        ctx.save();
        tracePoly(ctx, unpeeledPoly);
        ctx.clip();
        this._drawPageContent(cur.left, -w, 0, w, h, "left");
        ctx.restore();
      }
    }

    if ((cur.left !== null || !isFwd) && (cur.right !== null || isFwd)) {
      ctx.fillStyle = "rgba(0, 0, 0, 0.2)";
      ctx.fillRect(-0.5, 0, 1, h);
    }

    if (flapPoly.length >= 3) {
      const shadowAlpha = Math.sin(Math.PI * Math.min(0.98, Math.max(0.05, progress))) * 0.38 * curlFade;

      const castSpan = Math.min(125, dist * 0.46);
      if (castSpan > 2 && shadowAlpha > 0.005) {
        ctx.save();
        ctx.beginPath();
        if (isFwd) {
          if (cur.left !== null) ctx.rect(-w, 0, w, h);
          if (unpeeledPoly.length >= 3) {
            ctx.moveTo(unpeeledPoly[0].x, unpeeledPoly[0].y);
            for (let i = 1; i < unpeeledPoly.length; i++) ctx.lineTo(unpeeledPoly[i].x, unpeeledPoly[i].y);
            ctx.closePath();
          }
        } else {
          if (cur.right !== null) ctx.rect(0, 0, w, h);
          if (unpeeledPoly.length >= 3) {
            ctx.moveTo(unpeeledPoly[0].x, unpeeledPoly[0].y);
            for (let i = 1; i < unpeeledPoly.length; i++) ctx.lineTo(unpeeledPoly[i].x, unpeeledPoly[i].y);
            ctx.closePath();
          }
        }
        ctx.clip();

        const cg = ctx.createLinearGradient(mx, my, mx - nx * castSpan, my - ny * castSpan);
        cg.addColorStop(0, `rgba(0, 0, 0, ${(shadowAlpha * 0.85).toFixed(3)})`);
        cg.addColorStop(0.45, `rgba(0, 0, 0, ${(shadowAlpha * 0.3).toFixed(3)})`);
        cg.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = cg;
        ctx.fillRect(-w * 1.2, -h * 0.5, w * 2.4, h * 2);
        ctx.restore();
      }

      this._drawFeatheredPolyShadow(flapPoly, isFwd ? -1 : 1, (0.15 + shadowAlpha * 0.35) * curlFade);

      const backPageNum = isFwd
        ? targetSpread?.left ?? null
        : targetSpread?.right ?? null;

      this._drawReflectedFlap(
        flapPoly,
        mx,
        my,
        nx,
        ny,
        dist,
        w,
        h,
        isFwd,
        backPageNum,
        false,
        1,
        curlFade
      );
    }
  }

  _drawSinglePageCurl(cur, w, h) {
    const ctx = this.ctx;
    const isFwd = this.flipDir === "forward";
    const targetSpread = isFwd
      ? this.spreads[this.spreadIndex + 1]
      : this.spreads[this.spreadIndex - 1];

    const topPageNum = isFwd ? cur.right : targetSpread?.right ?? cur.right;
    const underPageNum = isFwd ? targetSpread?.right ?? null : cur.right;

    this._drawCachedDropShadow(false, true);
    this._drawPaperThickness(false, true);

    const c0 = { x: w, y: this.isBottomCorner ? h : 0 };
    const p = this.cornerPos;
    const dx = c0.x - p.x;
    const dy = c0.y - p.y;
    const dist = Math.hypot(dx, dy);

    if (dist < 0.8) {
      this._drawPageContent(topPageNum, 0, 0, w, h, "right");
      return;
    }

    const turnFrac = Math.max(0, Math.min(1, (w - p.x) / (2 * w)));
    const curlFade = turnFrac < 0.18 ? turnFrac / 0.18 : 1;

    const nx = dx / dist;
    const ny = dy / dist;
    const mx = (c0.x + p.x) * 0.5;
    const my = (c0.y + p.y) * 0.5;

    const activeRect = [
      { x: 0, y: 0 },
      { x: w, y: 0 },
      { x: w, y: h },
      { x: 0, y: h },
    ];

    const peeledPoly = clipPolygonHalfPlane(activeRect, mx, my, nx, ny);
    const unpeeledPoly = clipPolygonHalfPlane(activeRect, mx, my, -nx, -ny);
    const flapPoly = peeledPoly.map((pt) => reflectPoint(pt, mx, my, nx, ny));

    if (underPageNum !== null && peeledPoly.length >= 3) {
      ctx.save();
      tracePoly(ctx, peeledPoly);
      ctx.clip();
      this._drawPageContent(underPageNum, 0, 0, w, h, "right");

      const tuckFade = turnFrac > 0.8 ? Math.max(0, (1 - turnFrac) / 0.2) : curlFade;
      if (tuckFade > 0.01) {
        const tuckW = Math.min(58, dist * 0.32);
        const tg = ctx.createLinearGradient(mx, my, mx + nx * tuckW, my + ny * tuckW);
        tg.addColorStop(0, `rgba(0, 0, 0, ${(0.28 * tuckFade).toFixed(3)})`);
        tg.addColorStop(0.4, `rgba(0, 0, 0, ${(0.09 * tuckFade).toFixed(3)})`);
        tg.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = tg;
        ctx.fillRect(0, 0, w, h);
      }
      ctx.restore();
    }

    if (topPageNum !== null && unpeeledPoly.length >= 3) {
      ctx.save();
      tracePoly(ctx, unpeeledPoly);
      ctx.clip();
      this._drawPageContent(topPageNum, 0, 0, w, h, "right");
      ctx.restore();
    }

    if (flapPoly.length >= 3) {
      const flapOpacity = turnFrac > 0.78 ? Math.max(0, (1 - turnFrac) / 0.22) : 1;
      if (flapOpacity <= 0.01) return;

      const shadowAlpha =
        Math.sin(Math.PI * Math.min(0.95, Math.max(0.06, turnFrac))) *
        0.36 *
        flapOpacity *
        curlFade;

      if (unpeeledPoly.length >= 3 && shadowAlpha > 0.005) {
        const castSpan = Math.min(100, dist * 0.42);
        ctx.save();
        tracePoly(ctx, unpeeledPoly);
        ctx.clip();
        const cg = ctx.createLinearGradient(mx, my, mx - nx * castSpan, my - ny * castSpan);
        cg.addColorStop(0, `rgba(0, 0, 0, ${(shadowAlpha * 0.8).toFixed(3)})`);
        cg.addColorStop(0.5, `rgba(0, 0, 0, ${(shadowAlpha * 0.26).toFixed(3)})`);
        cg.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = cg;
        ctx.fillRect(0, 0, w, h);
        ctx.restore();
      }

      this._drawFeatheredPolyShadow(
        flapPoly,
        -1,
        (0.14 + shadowAlpha * 0.3) * flapOpacity * curlFade
      );
      this._drawReflectedFlap(
        flapPoly,
        mx,
        my,
        nx,
        ny,
        dist,
        w,
        h,
        true,
        topPageNum,
        true,
        flapOpacity,
        curlFade
      );
    }
  }

  _drawFeatheredPolyShadow(poly, dirSign, baseAlpha) {
    if (baseAlpha <= 0.005) return;
    const ctx = this.ctx;
    const cwPoly = poly.slice().reverse();
    const layers = [
      [dirSign * 3, 5, baseAlpha * 0.46],
      [dirSign * 7, 10, baseAlpha * 0.28],
      [dirSign * 12, 16, baseAlpha * 0.14],
    ];
    for (let i = 0; i < layers.length; i++) {
      const [ox, oy, alpha] = layers[i];
      tracePoly(ctx, cwPoly, ox, oy);
      ctx.fillStyle = `rgba(44, 24, 28, ${alpha.toFixed(3)})`;
      ctx.fill();
    }
  }

  /**
   * Pure positive-determinant (det = +1) screen-space clipping + rigid 2D rotation!
   * Eliminates Skia/D3D11 negative-determinant stencil-clip corruption completely.
   */
  _drawReflectedFlap(
    flapPoly,
    mx,
    my,
    nx,
    ny,
    dist,
    w,
    h,
    isFwd,
    backPageNum,
    isTranslucentBack,
    opacity,
    curlFade = 1
  ) {
    if (flapPoly.length < 3) return;
    const ctx = this.ctx;
    const cwFlap = flapPoly.slice().reverse();

    ctx.save();
    if (opacity < 0.999) ctx.globalAlpha = opacity;

    // 1. Clip strictly in normal screen space (clockwise polygon, identity scale, det = +1)
    tracePoly(ctx, cwFlap);
    ctx.clip();

    // 2. Rigid rotation + translation (composition of fold reflection & page mirror = pure rotation!)
    const originSrc = isFwd ? { x: w, y: 0 } : { x: 0, y: 0 };
    const p00 = reflectPoint(originSrc, mx, my, nx, ny);
    const theta = Math.atan2(2 * nx * ny, 2 * nx * nx - 1);

    ctx.save();
    ctx.translate(p00.x, p00.y);
    ctx.rotate(theta);

    if (isTranslucentBack) {
      ctx.fillStyle = "#f7f4ed";
      ctx.fillRect(0, 0, w, h);
      const bmp = backPageNum !== null ? this.getPageBitmap(backPageNum) : null;
      if (bmp) {
        ctx.save();
        ctx.globalAlpha = opacity * 0.075;
        ctx.drawImage(bmp, 0, 0, w, h);
        ctx.restore();
      }
    } else if (backPageNum !== null) {
      this._drawPageContent(backPageNum, 0, 0, w, h, isFwd ? "left" : "right");
    } else {
      ctx.fillStyle = "#f7f4ed";
      ctx.fillRect(0, 0, w, h);
    }
    ctx.restore();

    // 3. Cylindrical paper highlight & crease shadow drawn directly in normal screen space along -N
    if (curlFade > 0.01) {
      const curlRadius = Math.max(24, Math.min(175, dist * 0.52));
      const pg = ctx.createLinearGradient(mx, my, mx - nx * curlRadius, my - ny * curlRadius);
      pg.addColorStop(0.0, `rgba(44, 24, 28, ${(0.16 * curlFade).toFixed(3)})`);
      pg.addColorStop(0.075, `rgba(255, 255, 255, ${(0.6 * curlFade).toFixed(3)})`);
      pg.addColorStop(0.21, `rgba(255, 255, 255, ${(0.16 * curlFade).toFixed(3)})`);
      pg.addColorStop(0.46, `rgba(44, 24, 28, ${(0.12 * curlFade).toFixed(3)})`);
      pg.addColorStop(0.82, `rgba(44, 24, 28, ${(0.03 * curlFade).toFixed(3)})`);
      pg.addColorStop(1.0, "rgba(44, 24, 28, 0)");
      ctx.fillStyle = pg;
      tracePoly(ctx, cwFlap);
      ctx.fill();

      ctx.strokeStyle = `rgba(44, 24, 28, ${(0.11 * curlFade).toFixed(3)})`;
      ctx.lineWidth = 1;
      tracePoly(ctx, cwFlap);
      ctx.stroke();
    }

    ctx.restore();
  }
}
