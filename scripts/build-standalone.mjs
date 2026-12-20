import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const ROOT = process.cwd();
const OUT_DIR = path.join(ROOT, "dist");
const OUT_FILE = path.join(OUT_DIR, "청년부_조편성_스튜디오_단일파일.html");

const TS_MODULES = [
  "src/core/parsing.ts",
  "src/core/grouping.ts",
  "src/core/versioning.ts",
  "src/core/apps-script.ts",
  "src/standalone/local-api.ts",
];

function normalizeModId(relPath) {
  return relPath.replace(/\\/g, "/").replace(/\.ts$/, "");
}

function compileBundle() {
  const entries = [];
  for (const relPath of TS_MODULES) {
    const absPath = path.join(ROOT, relPath);
    const source = fs.readFileSync(absPath, "utf8");
    const transpiled = ts.transpileModule(source, {
      fileName: relPath,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.CommonJS,
        esModuleInterop: true,
        strict: false,
        removeComments: false,
      },
    });
    const modId = normalizeModId(relPath);
    entries.push(
      `  ${JSON.stringify(modId)}: function(require, module, exports) {\n${transpiled.outputText}\n  }`
    );
  }

  return `(function() {
  const __modules = {
${entries.join(",\n")}
  };
  const __cache = {};
  function __resolve(fromId, spec) {
    const fromParts = fromId.split("/").slice(0, -1);
    const specParts = spec.replace(/\\.ts$/, "").split("/");
    const stack = [...fromParts];
    for (const part of specParts) {
      if (!part || part === ".") continue;
      if (part === "..") stack.pop();
      else stack.push(part);
    }
    return stack.join("/");
  }
  function __require(fromId, spec) {
    const targetId = __resolve(fromId, spec);
    if (__cache[targetId]) return __cache[targetId].exports;
    const factory = __modules[targetId];
    if (!factory) {
      // Type-only modules (e.g. src/core/types) have no runtime exports
      return {};
    }
    const mod = { exports: {} };
    __cache[targetId] = mod;
    factory((nextSpec) => __require(targetId, nextSpec), mod, mod.exports);
    return mod.exports;
  }
  __require("src/standalone/entry", "./local-api.ts");
})();`;
}

function inlineAssetImages(html) {
  return html.replace(/src="\/assets\/([^"]+)"/g, (match, filename) => {
    const assetPath = path.join(ROOT, "public", "assets", filename);
    if (!fs.existsSync(assetPath)) return match;
    const ext = path.extname(filename).toLowerCase();
    const mime =
      ext === ".png"
        ? "image/png"
        : ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".svg"
            ? "image/svg+xml"
            : "application/octet-stream";
    const b64 = fs.readFileSync(assetPath).toString("base64");
    return `src="data:${mime};base64,${b64}"`;
  });
}

function escapeScriptTag(js) {
  return js.replace(/<\/script>/gi, "<\\/script>");
}

function build() {
  let html = fs.readFileSync(path.join(ROOT, "public", "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "public", "styles.css"), "utf8");
  let appJs = fs.readFileSync(path.join(ROOT, "public", "app.js"), "utf8");
  const localApiBundle = compileBundle();

  // Route apiFetch through standalone local API engine
  const origApiFetch = `async function apiFetch(url, options = {}) {
  const res = await fetch(url, options);`;
  const patchedApiFetch = `async function apiFetch(url, options = {}) {
  if (typeof window.__STANDALONE_API_FETCH__ === "function" && String(url).startsWith("/api/")) {
    return await window.__STANDALONE_API_FETCH__(url, options);
  }
  const res = await fetch(url, options);`;

  if (!appJs.includes(origApiFetch)) {
    throw new Error("Could not find apiFetch signature in public/app.js");
  }
  appJs = appJs.replace(origApiFetch, patchedApiFetch);

  // Update UI labels slightly to reflect standalone local storage mode cleanly
  appJs = appJs
    .replaceAll("Cloudflare D1 연동됨", "로컬 저장소 연동됨")
    .replaceAll("D1 연결 오류", "로컬 저장소 오류")
    .replaceAll("Cloudflare D1에 저장했습니다.", "브라우저 로컬 저장소에 저장했습니다.")
    .replaceAll("D1에 저장했습니다.", "로컬 저장소에 저장했습니다.")
    .replaceAll("D1에 반영하세요.", "로컬 저장소에 반영하세요.")
    .replaceAll("D1에 반영했습니다.", "로컬 저장소에 반영했습니다.");

  html = html
    .replace("Cloudflare D1 연결 확인 중...", "로컬 저장소 확인 중...")
    .replaceAll("Cloudflare D1에 저장하고", "브라우저 로컬 저장소에 저장하고")
    .replaceAll("Cloudflare D1에 병합합니다.", "브라우저 로컬 저장소에 병합합니다.")
    .replace("<span>병합 및 D1 저장</span>", "<span>병합 및 로컬 저장</span>");

  // Inline PNG assets as data URIs
  html = inlineAssetImages(html);

  // Inline CSS
  const cssLinkTag = '<link rel="stylesheet" href="/styles.css" />';
  if (!html.includes(cssLinkTag)) {
    throw new Error("Could not find styles.css link tag in public/index.html");
  }
  html = html.replace(cssLinkTag, `<style>\n${css}\n  </style>`);

  // Inline local API bundle + app.js (note: classic script works on file:// without CORS module errors!)
  const appScriptTag = '<script type="module" src="/app.js"></script>';
  if (!html.includes(appScriptTag)) {
    throw new Error("Could not find app.js script tag in public/index.html");
  }

  const combinedScripts = `  <script>\n${escapeScriptTag(localApiBundle)}\n  </script>\n  <script>\n(function() {\n${escapeScriptTag(appJs)}\n})();\n  </script>`;
  html = html.replace(appScriptTag, combinedScripts);

  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(OUT_FILE, html, "utf8");

  const stats = fs.statSync(OUT_FILE);
  console.log(`Built standalone HTML: ${OUT_FILE} (${(stats.size / 1024).toFixed(1)} KB)`);
}

build();
