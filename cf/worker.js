// Cloudflare Worker entry for every environment (staging, preprod, production).
// It wraps the OpenNext worker to:
//  1. hand yoga-layout (used by @react-pdf for /api/pdf) a precompiled WebAssembly module,
//     because Workers forbid compiling WASM at runtime (see cf/prepare.mjs);
//  2. serve the PDF's own fonts and images from the bundled static assets: the PDF route
//     fetches them from BASE_URL, i.e. from this same site. Without this, each PDF makes
//     five public requests back into its own zone, which then pass through the zone's
//     WAF, rate limiting and DNS like any visitor. The files and bytes are the same;
//  3. tell search engines not to index non-production copies (any *.workers.dev host,
//     and any environment with NOINDEX = "true"), and mark API responses private, as
//     DigitalOcean does;
//  4. serve the original image if next/image optimisation fails, instead of an error.
// The helpers live in cf/edge.mjs (tested by cf/edge.test.mjs).
import yogaWasm from "./yoga.wasm";
import handler from "../.open-next/worker.js";
import { finishResponse, originalImage, pdfAssetUrl } from "./edge.mjs";

globalThis.__YOGA_WASM_MODULE__ = yogaWasm;

// Captured before OpenNext replaces globalThis.fetch and globalThis.Request on the first request.
const networkFetch = globalThis.fetch;
const NativeRequest = globalThis.Request;
let assets; // env.ASSETS, set on the first request
let siteOrigin; // origin of env.BASE_URL

globalThis.fetch = function fetch(input, init) {
	const assetUrl = assets ? pdfAssetUrl(input, init, siteOrigin) : null;
	if (assetUrl) return assets.fetch(new NativeRequest(assetUrl));
	return networkFetch(input, init);
};

export default {
	async fetch(request, env, ctx) {
		if (!assets && env.ASSETS && env.BASE_URL) {
			assets = env.ASSETS;
			siteOrigin = new URL(env.BASE_URL).origin;
		}
		const isImage = new URL(request.url).pathname === "/_next/image";
		let response;
		try {
			response = await handler.fetch(request, env, ctx);
		} catch (error) {
			if (!isImage) throw error;
			console.error("cf: image optimisation threw", error);
		}
		if (isImage && (!response || response.status >= 500)) {
			const fallback = await originalImage(request.url, env, networkFetch).catch(() => null);
			if (fallback) {
				console.warn("cf: image optimisation failed; served the original image");
				response = fallback;
			} else if (!response) {
				response = new Response("Image optimisation failed", { status: 502 });
			}
		}
		return finishResponse(response, request.url, env);
	},
};
