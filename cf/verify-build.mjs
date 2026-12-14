// Check that .open-next holds a complete, correct build before deploying it:
//   node cf/verify-build.mjs        (npm run cf:verify)
// Exits non-zero on any problem. Prints the build hash, which the cutover uses to prove
// that the build attached to the domain is the one that was tested on workers.dev.
// Prints no secret values.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { NEXT_PUBLIC_API_URL } from "./targets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, ".open-next");

export function verifyBuild() {
	const problems = [];
	const check = (ok, message) => {
		if (!ok) problems.push(message);
	};

	if (!existsSync(join(out, "worker.js"))) return { problems: ["no build in .open-next; run the build first"] };

	// 1. Build stamp written by cf/build.mjs
	const stampPath = join(out, "cf-target.json");
	const stamp = existsSync(stampPath) ? JSON.parse(readFileSync(stampPath, "utf8")) : {};
	check(stamp.apiUrl === NEXT_PUBLIC_API_URL, "build stamp is missing or from an older build script; rebuild with npm run cf:build");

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

	// 2. The contact form posts to its own site: NEXT_PUBLIC_API_URL compiled in as "".
	//    (An unset value would compile to "undefined/api/...".) No absolute API origin and
	//    no workers.dev host of this account (OpenNext mentions ".workers.dev" generically).
	const apiCall = `"".concat(${JSON.stringify(NEXT_PUBLIC_API_URL)},"/api/send-contact-info")`;
	check(clientJs.some((f) => textOf(f).includes(apiCall)), `contact form does not post to its own site (${apiCall} not found)`);
	const absolute = textFiles.filter((f) => /"\.concat\("[^"]+","\/api\/send-contact-info"\)/.test(textOf(f)));
	check(absolute.length === 0, `contact form calls an absolute origin: ${absolute.slice(0, 3).map((f) => relative(root, f)).join(", ")}`);
	const hosts = filesWith("dgency-com.workers.dev");
	check(hosts.length === 0, `build mentions a dgency-com.workers.dev host: ${hosts.slice(0, 3).join(", ")}`);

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

	// 8. cf/edge.mjs drops Next-Url from Vary, which is only correct while the app has no
	//    intercepting or parallel routes. Fail if one is ever added.
	const special = walk(join(root, "src", "app"), true).filter((d) => /^(\(\.{1,3}\)|@)/.test(d.split(sep).pop()));
	check(special.length === 0, `intercepting or parallel routes found (update cf/edge.mjs Vary handling): ${special.map((d) => relative(root, d)).join(", ")}`);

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

// Every file under dir, or with dirs = true every folder.
function walk(dir, dirs = false) {
	const result = [];
	for (const name of readdirSync(dir)) {
		const p = join(dir, name);
		if (statSync(p).isDirectory()) result.push(...(dirs ? [p] : []), ...walk(p, dirs));
		else if (!dirs) result.push(p);
	}
	return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	if (process.argv.length > 2) {
		console.error("usage: node cf/verify-build.mjs (no arguments)");
		process.exit(1);
	}
	const { problems, stamp, hash } = verifyBuild();
	if (problems.length) {
		console.error(`cf/verify-build: build FAILED:\n - ${problems.join("\n - ")}`);
		process.exit(1);
	}
	console.log(`cf/verify-build: build OK (commit ${stamp.commit?.slice(0, 7)}${stamp.uncommittedChanges ? "+changes" : ""})`);
	console.log(`build hash ${hash}`);
}
