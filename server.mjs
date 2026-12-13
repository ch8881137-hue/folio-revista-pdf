import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const samplesDir = path.join(root, "samples");
const libraryPath = path.join(root, "library.json");
const port = Number(process.env.PORT || 4173);

const ADMIN_USER = process.env.FOLIO_USER || "admin";
const ADMIN_PASS = process.env.FOLIO_PASS || "admin123";
const activeTokens = new Set();

if (!fs.existsSync(samplesDir)) {
  fs.mkdirSync(samplesDir, { recursive: true });
}

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

function readLibrary() {
  try {
    const raw = fs.readFileSync(libraryPath, "utf8");
    return JSON.parse(raw);
  } catch {
    const initial = { title: "Biblioteca Folio", books: [] };
    fs.writeFileSync(libraryPath, JSON.stringify(initial, null, 2), "utf8");
    return initial;
  }
}

function writeLibrary(data) {
  fs.writeFileSync(libraryPath, JSON.stringify(data, null, 2), "utf8");
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(payload));
}

function isAuthenticated(req) {
  const auth = req.headers.authorization || "";
  if (!auth.startsWith("Bearer ")) return false;
  const token = auth.slice(7).trim();
  return activeTokens.has(token);
}

function readJsonBody(req, maxBytes = 1024 * 64) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload demasiado grande"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("JSON inválido"));
      }
    });
    req.on("error", reject);
  });
}

function sanitizeSlug(str) {
  return (
    str
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-zA-Z0-9_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 60) || "documento"
  );
}

function getLanAddress() {
  const nets = os.networkInterfaces();
  for (const list of Object.values(nets)) {
    for (const net of list || []) {
      if (net.family === "IPv4" && !net.internal) return net.address;
    }
  }
  return null;
}

const server = http.createServer(async (req, res) => {
  const parsedUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = decodeURIComponent(parsedUrl.pathname);

  // ── API: Library & Auth ────────────────────────────────────────────
  if (pathname === "/api/library" && req.method === "GET") {
    return sendJson(res, 200, readLibrary());
  }

  if (pathname === "/api/session" && req.method === "GET") {
    return sendJson(res, 200, {
      authenticated: isAuthenticated(req),
      username: isAuthenticated(req) ? ADMIN_USER : null,
    });
  }

  if (pathname === "/api/login" && req.method === "POST") {
    try {
      const body = await readJsonBody(req);
      if (body.username === ADMIN_USER && body.password === ADMIN_PASS) {
        const token = crypto.randomBytes(24).toString("hex");
        activeTokens.add(token);
        return sendJson(res, 200, { ok: true, token, username: ADMIN_USER });
      }
      return sendJson(res, 401, { ok: false, error: "Usuario o contraseña incorrectos." });
    } catch (err) {
      return sendJson(res, 400, { ok: false, error: err.message });
    }
  }

  if (pathname === "/api/logout" && req.method === "POST") {
    const auth = req.headers.authorization || "";
    if (auth.startsWith("Bearer ")) activeTokens.delete(auth.slice(7).trim());
    return sendJson(res, 200, { ok: true });
  }

  if (pathname === "/api/library" && req.method === "PATCH") {
    if (!isAuthenticated(req)) return sendJson(res, 401, { error: "No autorizado" });
    try {
      const body = await readJsonBody(req);
      const lib = readLibrary();
      if (typeof body.title === "string" && body.title.trim()) {
        lib.title = body.title.trim().slice(0, 60);
      }
      writeLibrary(lib);
      return sendJson(res, 200, { ok: true, library: lib });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === "/api/books" && req.method === "POST") {
    if (!isAuthenticated(req)) return sendJson(res, 401, { error: "Inicia sesión para subir archivos." });

    const rawTitle = decodeURIComponent(req.headers["x-book-title"] || "Nuevo Documento");
    const rawFile = decodeURIComponent(req.headers["x-book-filename"] || "documento.pdf");
    const shelfNum = Math.max(1, Math.min(3, Number(req.headers["x-book-shelf"] || 1)));

    const baseSlug = sanitizeSlug(rawFile.replace(/\.pdf$/i, ""));
    const uniqueSuffix = Date.now().toString(36);
    const savedName = `${baseSlug}_${uniqueSuffix}.pdf`;
    const destPath = path.join(samplesDir, savedName);

    const maxUpload = 120 * 1024 * 1024; // 120 MB
    let received = 0;
    const outStream = fs.createWriteStream(destPath);
    let aborted = false;

    req.on("data", (chunk) => {
      received += chunk.length;
      if (received > maxUpload) {
        aborted = true;
        outStream.destroy();
        fs.unlink(destPath, () => {});
        sendJson(res, 413, { error: "El PDF supera el límite de 120 MB." });
        req.destroy();
      }
    });

    req.pipe(outStream);

    outStream.on("finish", () => {
      if (aborted) return;
      const lib = readLibrary();
      const newBook = {
        id: `${baseSlug}-${uniqueSuffix}`,
        title: rawTitle.trim().slice(0, 80) || baseSlug,
        shelf: shelfNum,
        url: `samples/${savedName}`,
      };
      lib.books.push(newBook);
      writeLibrary(lib);
      sendJson(res, 201, { ok: true, book: newBook });
    });

    outStream.on("error", () => {
      if (!aborted) sendJson(res, 500, { error: "Error guardando el archivo PDF." });
    });
    return;
  }

  if (pathname === "/api/books/layout" && req.method === "PUT") {
    try {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.items)) {
        return sendJson(res, 400, { error: "Formato de orden inválido" });
      }
      const lib = readLibrary();
      const byId = new Map(lib.books.map((b) => [b.id, b]));
      const nextBooks = [];

      for (const item of body.items) {
        if (!item || typeof item.id !== "string") continue;
        const existing = byId.get(item.id);
        if (!existing) continue;
        existing.shelf = Math.max(1, Math.min(3, Number(item.shelf) || existing.shelf || 1));
        nextBooks.push(existing);
        byId.delete(item.id);
      }
      for (const leftover of byId.values()) {
        nextBooks.push(leftover);
      }

      lib.books = nextBooks;
      writeLibrary(lib);
      return sendJson(res, 200, { ok: true, library: lib });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname.startsWith("/api/books/") && req.method === "DELETE") {
    if (!isAuthenticated(req)) return sendJson(res, 401, { error: "No autorizado" });
    const bookId = pathname.slice("/api/books/".length);
    const lib = readLibrary();
    const idx = lib.books.findIndex((b) => b.id === bookId);
    if (idx === -1) return sendJson(res, 404, { error: "Publicación no encontrada" });
    lib.books.splice(idx, 1);
    writeLibrary(lib);
    return sendJson(res, 200, { ok: true });
  }

  // ── Static File Serving ────────────────────────────────────────────
  const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  const fullPath = path.resolve(root, relPath);

  if (!fullPath.startsWith(root)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(fullPath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": mimeTypes[ext] || "application/octet-stream",
      "Cache-Control": "no-cache",
    });
    res.end(data);
  });
});

server.listen(port, "0.0.0.0", () => {
  const lan = getLanAddress();
  console.log(`Folio Estantería y Visor PDF listo en:`);
  console.log(`  PC:      http://127.0.0.1:${port}`);
  if (lan) {
    console.log(`  Celular: http://${lan}:${port}  (en la misma red Wi-Fi)`);
  }
  console.log(`  Acceso Admin por defecto: usuario "${ADMIN_USER}" / clave "${ADMIN_PASS}"`);
});
