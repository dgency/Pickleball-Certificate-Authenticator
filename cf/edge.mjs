// Small request/response helpers used by cf/worker.js. Kept free of Worker-only imports so
// cf/edge.test.mjs can test them under plain Node.

// Exactly the files src/app/api/pdf/route.jsx loads from BASE_URL (all in public/).
export const PDF_ASSET_PATHS = new Set([
	"/fonts/Barlow-Bold.ttf",
	"/fonts/Roboto-Regular.ttf",
	"/certificates-bg.jpg",
	"/certificatelogo.png",
	"/check.png",
]);

// next.config.js remotePatterns: next/image may load images from this host only.
export const REMOTE_IMAGE_HOST = "certificate.thepickleballscoreboard.com";
const IMAGE_TYPES = /^image\/(png|jpeg|webp|avif|gif)\b/;

function requestedUrl(input) {
	if (typeof input === "string") return input;
	if (input instanceof URL) return input.href;
	return input?.url;
}

// The URL to serve from ASSETS when a fetch is a GET for one of the PDF's own files on
// this site, else null. `input` may be a string, a URL or any Request (also a subclass or
// a Request from another realm, so the method is read without instanceof).
export function pdfAssetUrl(input, init, siteOrigin) {
	if (!siteOrigin) return null;
	const method = String(init?.method ?? (typeof input?.method === "string" ? input.method : "GET")).toUpperCase();
	if (method !== "GET") return null;
	const href = requestedUrl(input);
	if (!href) return null;
	let url;
	try {
		url = new URL(href);
	} catch {
		return null;
	}
	return url.origin === siteOrigin && PDF_ASSET_PATHS.has(url.pathname) ? url.href : null;
}

// Headers the site adds to responses produced by the Worker:
//  - X-Robots-Tag on non-production copies (any *.workers.dev host, or NOINDEX = "true");
//  - Cache-Control: private on API responses that set none, as DigitalOcean sends them,
//    so no shared cache keeps a certificate or PDF response.
export function finishResponse(response, requestUrl, env) {
	const url = new URL(requestUrl);
	const noindex = env.NOINDEX === "true" || url.hostname.endsWith(".workers.dev");
	const privateApi = url.pathname.startsWith("/api/") && !response.headers.has("cache-control");
	if (!noindex && !privateApi) return response;
	const out = new Response(response.body, response);
	if (noindex) out.headers.set("X-Robots-Tag", "noindex, nofollow");
	if (privateApi) out.headers.set("Cache-Control", "private");
	return out;
}

// When next/image optimisation fails (for example the account's monthly Images
// transformation allowance is used up), serve the original image instead of an error.
// Only sources next/image itself accepts: a local path, or the WordPress media host.
export async function originalImage(requestUrl, env, fetchImpl) {
	const url = new URL(requestUrl);
	const source = url.searchParams.get("url");
	if (!source) return null;
	let upstream;
	if (source.startsWith("/") && !source.startsWith("//")) {
		if (!env.ASSETS) return null;
		upstream = await env.ASSETS.fetch(new Request(new URL(source, url.origin).href));
	} else {
		let remote;
		try {
			remote = new URL(source);
		} catch {
			return null;
		}
		if (remote.hostname !== REMOTE_IMAGE_HOST || !["https:", "http:"].includes(remote.protocol)) return null;
		upstream = await fetchImpl(remote.href);
	}
	const type = upstream.headers.get("content-type") ?? "";
	if (!upstream.ok || !upstream.body || !IMAGE_TYPES.test(type)) return null;
	return new Response(upstream.body, {
		status: 200,
		headers: { "Content-Type": type, "Cache-Control": "public, max-age=3600", "X-Image-Fallback": "original" },
	});
}
