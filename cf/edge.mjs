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

// Requests the Worker answers itself, before Next.js, so the answer matches the Next.js
// server on DigitalOcean. Returns null for everything else.
//  - /api/... ending in "/": 308 to the same path without it, query kept (Next.js does this
//    for pages under OpenNext too, but not for API routes);
//  - /api/... with malformed percent-encoding: 400 (Next.js under OpenNext throws a 500);
//  - /_next/static/...: a plain 404. Build files that exist never reach the Worker (Workers
//    Static Assets serves them first), so any that does is missing.
export function earlyResponse(requestUrl) {
	const url = new URL(requestUrl);
	const path = url.pathname;
	if (path.startsWith("/_next/static/")) return plain(404, "Not Found");
	if (path !== "/api" && !path.startsWith("/api/")) return null;
	try {
		decodeURIComponent(path);
	} catch {
		return plain(400, "Bad Request");
	}
	if (path.endsWith("/")) {
		return new Response(null, { status: 308, headers: { Location: path.replace(/\/+$/, "") + url.search } });
	}
	return null;
}

function plain(status, text) {
	return new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

// Headers the site adds to or removes from responses produced by the Worker:
//  - X-Robots-Tag on the workers.dev review copy (or with NOINDEX = "true");
//  - Cache-Control: private on API responses that set none, as DigitalOcean sends them,
//    so no shared cache keeps a certificate or PDF response;
//  - Cache-Control on optimised images that have none, as Next.js sends it on DigitalOcean:
//    60 s for local files (minimumCacheTTL), a year for WordPress media (its own max-age);
//  - Vary without Next-Url. OpenNext adds it to every page; the Next.js router then treats
//    each link as interceptable and prefetches it twice. The site has no intercepting
//    routes, and DigitalOcean does not send it.
export function finishResponse(response, requestUrl, env) {
	const url = new URL(requestUrl);
	const set = new Map();
	if (env.NOINDEX === "true" || url.hostname.endsWith(".workers.dev")) set.set("X-Robots-Tag", "noindex, nofollow");
	if (url.pathname.startsWith("/api/") && !response.headers.has("cache-control")) set.set("Cache-Control", "private");
	if (url.pathname === "/_next/image" && response.status === 200 && !response.headers.has("cache-control")) {
		const source = url.searchParams.get("url") ?? "";
		const local = source.startsWith("/") && !source.startsWith("//");
		set.set("Cache-Control", `public, max-age=${local ? 60 : 31536000}, must-revalidate`);
	}
	const vary = response.headers.get("vary");
	const trimmed = vary === null ? null : withoutNextUrl(vary);
	if (!set.size && trimmed === vary) return response;
	const out = new Response(response.body, response);
	for (const [name, value] of set) out.headers.set(name, value);
	if (trimmed !== vary) {
		if (trimmed) out.headers.set("Vary", trimmed);
		else out.headers.delete("Vary");
	}
	return out;
}

function withoutNextUrl(vary) {
	const parts = vary.split(",").map((v) => v.trim()).filter(Boolean);
	const kept = parts.filter((v) => v.toLowerCase() !== "next-url");
	return kept.length === parts.length ? vary : kept.join(", ");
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
