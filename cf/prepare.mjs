// Cloudflare build step: run before `opennextjs-cloudflare build` (see `npm run cf:build`).
//
// @react-pdf/renderer lays out PDFs with yoga-layout, which compiles its WebAssembly
// from an embedded base64 string at runtime. Cloudflare Workers forbid runtime WASM
// compilation, so:
//   1. extract yoga's .wasm into cf/yoga.wasm (cf/worker.js imports it precompiled), and
//   2. patch yoga's loader to use that precompiled module when cf/worker.js provides one
//      (globalThis.__YOGA_WASM_MODULE__). Without it, yoga loads exactly as before.
// The DigitalOcean/Node build never runs this script.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// yoga-layout's "exports" map hides package.json, so locate the package by path.
// (There is exactly one copy, hoisted to the top-level node_modules.)
const require = createRequire(import.meta.url);
const yogaRoot = join(dirname(require.resolve("yoga-layout/load")), "..", "..");
const yogaVersion = JSON.parse(readFileSync(join(yogaRoot, "package.json"), "utf8")).version;
if (yogaVersion !== "3.1.0") {
	throw new Error(`cf/prepare.mjs was written for yoga-layout 3.1.0, found ${yogaVersion}. Re-check the patch.`);
}

// 1. Extract the wasm binary
const binaryJs = readFileSync(join(yogaRoot, "dist/binaries/yoga-wasm-base64-esm.js"), "utf8");
const match = binaryJs.match(/data:application\/octet-stream;base64,([A-Za-z0-9+/=]+)/);
if (!match) throw new Error("yoga wasm base64 payload not found");
const wasm = Buffer.from(match[1], "base64");
if (wasm.subarray(0, 4).toString("binary") !== "\0asm") throw new Error("extracted yoga payload is not WebAssembly");
writeFileSync(join(here, "yoga.wasm"), wasm);

// 2. Patch the loader (idempotent; replaces any earlier version of this patch)
const loadPath = join(yogaRoot, "dist/src/load.js");
const ORIGINAL = "return wrapAssembly(await loadYogaImpl());";
const BEGIN = "/* cf-precompiled-wasm:begin v2 */";
const END = "/* cf-precompiled-wasm:end */";
const PATCH = `${BEGIN}
  const precompiled = globalThis.__YOGA_WASM_MODULE__;
  if (!precompiled) return wrapAssembly(await loadYogaImpl());
  // Emscripten only catches synchronous errors thrown by instantiateWasm. Report an
  // asynchronous failure ourselves, otherwise every PDF request would wait forever.
  let fail;
  const failed = new Promise((_, reject) => {
    fail = reject;
  });
  const options = {
    instantiateWasm(imports, done) {
      WebAssembly.instantiate(precompiled, imports).then(
        (instance) => done(instance, precompiled),
        (error) => {
          console.error("cf: yoga wasm instantiate failed", error);
          fail(error);
        },
      );
      return {};
    },
  };
  return wrapAssembly(await Promise.race([loadYogaImpl(options), failed]));
  ${END}`;
// Earlier patch versions, restored to the original line before re-patching.
const PREVIOUS = [
	/\/\* cf-precompiled-wasm \*\/[\s\S]*?return wrapAssembly\(await loadYogaImpl\(options\)\);/,
	/\/\* cf-precompiled-wasm:begin[\s\S]*?cf-precompiled-wasm:end \*\//,
];
let load = readFileSync(loadPath, "utf8");
if (!load.includes(BEGIN)) {
	for (const previous of PREVIOUS) load = load.replace(previous, () => ORIGINAL);
	if (!load.includes(ORIGINAL)) throw new Error("unexpected yoga-layout/load.js content; patch not applied");
	load = load.replace(ORIGINAL, () => PATCH);
	writeFileSync(loadPath, load);
}
console.log(`cf/prepare: yoga-layout ${yogaVersion}: wasm ${wasm.length} bytes extracted, loader patched`);
