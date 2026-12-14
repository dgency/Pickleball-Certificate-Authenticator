// Check that .open-next holds a complete, correct build for a target before deploying it:
//   node cf/verify-build.mjs <staging|production>
// Exits non-zero on any problem. Prints the build hash, which the runbook uses to prove
// that the build deployed at cutover is the one that was tested on preprod.
// Prints no secret values.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { TARGETS } from "./targets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".open-next");

export function verifyBuild(target) {
	const problems = [];
	const check = (ok, message) => {
		if (!ok) problems.push(message);
	};
	if (!TARGETS[target]) throw new Error(`unknown target "${target}"`);
	const { origin } = TARGETS[target];
	const otherOrigins = Object.entries(TARGETS)
		.filter(([name]) => name !== target)
		.map(([, t]) => t.origin);

	if (!existsSync(join(out, "worker.js"))) return { problems: ["no build in .open-next; run the build first"] };

	// 1. Build stamp written by cf/build.mjs
	const stampPath = join(out, "cf-target.json");
	const stamp = existsSync(stampPath) ? JSON.parse(readFileSync(stampPath, "utf8")) : {};
	check(stamp.target === target, `build was made for "${stamp.target ?? "unknown"}", not "${target}"`);

	// Collect the text files that end up in the Worker or in the browser
	const files = walk(out).filter((f) => !f.includes(`${sep}node_modules${sep}`));
	const cache = new Map();
	const textOf = (f) => {
		if (!cache.has(f)) cache.set(f, readFileSync(f, "utf8"));
		return cache.get(f);
	};
	const isText = (f) => /\.(m?js|cjs|html|json|rsc|body|meta|css|txt)$/.test(f) || f.endsWith("_headers");
	const textFiles = files.filter(isText);
	const clientJs = textFiles.filter((f) => f.startsWith(join(out, "assets", "_next", "static")) && f.endsWith(".js"));
	const filesWith = (needle) => textFiles.filter((f) => textOf(f).includes(needle)).map((f) => relative(root, f));

	// 2. API origin compiled into the contact form (browser code), and no other target's
	//    origin. (Page text mentions the production domain, so match the API call itself.)
	const apiCall = (o) => `"".concat("${o}","/api/send-contact-info")`;
	check(clientJs.some((f) => textOf(f).includes(apiCall(origin))), `contact form is not built for ${origin}`);
	for (const other of otherOrigins) {
		const hits = filesWith(apiCall(other));
		check(hits.length === 0, `contact form also calls ${other}: ${hits.slice(0, 3).join(", ")}`);
	}
	if (target === "production") {
		// This account's workers.dev hosts (OpenNext's own code mentions ".workers.dev" generically)
		const hits = filesWith("dgency-com.workers.dev");
		check(hits.length === 0, `production build mentions a dgency-com.workers.dev host: ${hits.slice(0, 3).join(", ")}`);
	}

	// 3. reCAPTCHA site key compiled in (value not printed)
	const keyPattern = /recaptcha\/api\.js\?render=([A-Za-z0-9_-]+)/;
	const keys = new Set();
	for (const f of textFiles) {
		const m = textOf(f).match(keyPattern);
		if (m) keys.add(m[1]);
	}
	check(keys.size === 1, `expected one reCAPTCHA site key in the build, found ${keys.size}`);
	const [key] = keys;
	check(key && key !== "undefined" && key.length === 40, "reCAPTCHA site key is missing or malformed");
	if (key) check(clientJs.some((f) => textOf(f).includes(`"${key}"`)), "site key is not in the browser code");

	// 4. yoga-layout patch (cf/prepare.mjs) bundled, and the wasm it needs
	const handler = join(out, "server-functions", "default", "handler.mjs");
	const handlerText = existsSync(handler) ? textOf(handler) : "";
	check(handlerText.includes("__YOGA_WASM_MODULE__"), "yoga loader patch missing from handler.mjs (run cf/prepare.mjs)");
	check(handlerText.includes("cf: yoga wasm instantiate failed"), "yoga loader patch is an old version");
	const wasm = join(root, "cf", "yoga.wasm");
	check(existsSync(wasm) && readFileSync(wasm).subarray(0, 4).toString("binary") === "\0asm", "cf/yoga.wasm missing or invalid");

	// 5. Static asset headers
	const headers = join(out, "assets", "_headers");
	check(
		existsSync(headers) && textOf(headers).includes("/_next/static/*") && textOf(headers).includes("immutable"),
		"assets/_headers with /_next/static immutable caching is missing",
	);

	// 6. No values from .env files baked into the Worker: next-env.mjs must be the empty template
	const nextEnv = join(out, "cloudflare", "next-env.mjs");
	const emptyEnv = ["production", "development", "test"].map((m) => `export const ${m} = {};`).join("\n");
	check(
		existsSync(nextEnv) && textOf(nextEnv).replace(/\r/g, "").trim() === emptyEnv,
		"next-env.mjs is not the empty template (values from a .env file?); remove .env files and rebuild",
	);

	// 6b. next/font preload data (cf/prepare.mjs step 3); without it pages lose the font
	//     preload and size-adjust tags that DigitalOcean serves.
	const fontManifest = join(out, "server-functions", "default", ".next", "server", "next-font-manifest.json");
	const fonts = existsSync(fontManifest) ? JSON.parse(textOf(fontManifest)) : {};
	check(Object.keys(fonts.app ?? {}).length > 0, "next-font-manifest.json is empty (font preload missing); run cf/prepare.mjs and rebuild");

	// 7. Every PDF asset that cf/worker.js serves from ASSETS exists
	for (const p of ["fonts/Barlow-Bold.ttf", "fonts/Roboto-Regular.ttf", "certificates-bg.jpg", "certificatelogo.png", "check.png"]) {
		check(existsSync(join(out, "assets", p)), `assets/${p} missing`);
	}

	return { problems, stamp, hash: problems.length ? null : buildHash(files) };
}

// SHA-256 over every file of the build (path and bytes), plus the wrapper, its helpers, the
// wasm and wrangler.jsonc (bindings and variables are part of what gets deployed).
// The stamp is left out so the same bytes give the same hash.
function buildHash(files) {
	const hash = createHash("sha256");
	const all = [...files.filter((f) => !f.endsWith("cf-target.json")), ...["cf/worker.js", "cf/edge.mjs", "cf/yoga.wasm", "wrangler.jsonc"].map((f) => join(root, f))]
		.map((f) => [relative(root, f).split(sep).join("/"), f])
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	for (const [name, f] of all) {
		hash.update(name);
		hash.update("\0");
		hash.update(readFileSync(f));
		hash.update("\0");
	}
	return hash.digest("hex");
}

function walk(dir) {
	const result = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) result.push(...walk(p));
		else result.push(p);
	}
	return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	const target = process.argv[2];
	if (!TARGETS[target]) {
		console.error(`usage: node cf/verify-build.mjs <${Object.keys(TARGETS).join("|")}>`);
		process.exit(1);
	}
	const { problems, stamp, hash } = verifyBuild(target);
	if (problems.length) {
		console.error(`cf/verify-build: ${target} build FAILED:\n - ${problems.join("\n - ")}`);
		process.exit(1);
	}
	console.log(`cf/verify-build: ${target} build OK (commit ${stamp.commit?.slice(0, 7)}${stamp.uncommittedChanges ? "+changes" : ""})`);
	console.log(`build hash ${hash}`);
}
