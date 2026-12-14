// Cloudflare Worker entry for every environment (staging, preprod, production).
// It wraps the OpenNext worker for three reasons:
//  1. hand yoga-layout (used by @react-pdf for /api/pdf) a precompiled WebAssembly module,
//     because Workers forbid compiling WASM at runtime (see cf/prepare.mjs);
//  2. serve the PDF's own fonts and images from the bundled static assets: the PDF route
//     fetches them from BASE_URL, i.e. from this same site. Without this, each PDF makes
//     five public requests back into its own zone, which then pass through the zone's
//     WAF, rate limiting and DNS like any visitor. The files and bytes are the same;
//  3. tell search engines not to index non-production copies: any *.workers.dev host,
//     and any environment with NOINDEX = "true".
import yogaWasm from "./yoga.wasm";
import handler from "../.open-next/worker.js";

globalThis.__YOGA_WASM_MODULE__ = yogaWasm;

// Exactly the files src/app/api/pdf/route.jsx loads from BASE_URL (all in public/).
const PDF_ASSET_PATHS = new Set([
	"/fonts/Barlow-Bold.ttf",
	"/fonts/Roboto-Regular.ttf",
	"/certificates-bg.jpg",
	"/certificatelogo.png",
	"/check.png",
]);

const networkFetch = globalThis.fetch;
let assets; // env.ASSETS, set on the first request
let siteOrigin; // origin of env.BASE_URL

function requestedUrl(input) {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.href;
	return input?.url;
}

globalThis.fetch = function fetch(input, init) {
	if (assets && siteOrigin) {
		const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
		const href = requestedUrl(input);
		if (method === "GET" && href) {
			let url;
			try {
				url = new URL(href);
			} catch {
				url = undefined;
			}
			if (url && url.origin === siteOrigin && PDF_ASSET_PATHS.has(url.pathname)) {
				return assets.fetch(new Request(url.href));
			}
		}
	}
	return networkFetch(input, init);
};

export default {
	async fetch(request, env, ctx) {
		if (!assets && env.ASSETS && env.BASE_URL) {
			assets = env.ASSETS;
			siteOrigin = new URL(env.BASE_URL).origin;
		}
		const response = await handler.fetch(request, env, ctx);
		const hostname = new URL(request.url).hostname;
		if (env.NOINDEX !== "true" && !hostname.endsWith(".workers.dev")) return response;
		const tagged = new Response(response.body, response);
		tagged.headers.set("X-Robots-Tag", "noindex, nofollow");
		return tagged;
	},
};
