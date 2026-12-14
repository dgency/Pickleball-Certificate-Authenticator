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
//  - /api/... or /_next/static/... ending in "/": 308 to the same path without it, query
//    kept, with Next.js's Refresh header and body (OpenNext does this for pages already);
//  - /api/certificates/... with malformed percent-encoding: 400. Next.js answers 400 for its
//    one dynamic API route; under OpenNext it would throw a 500. Other /api paths go on to
//    Next.js, which answers 404 as on DigitalOcean;
//  - /_next/static/...: a plain 404. Build files that exist never reach the Worker (Workers
//    Static Assets serves them first), so any that does is missing. Requests naming a
//    deployment (?dpl= or x-deployment-id) are left to OpenNext, in case its skew
//    protection is ever turned on (it is off: open-next.config.ts).
export function earlyResponse(requestUrl, requestHeaders) {
	const url = new URL(requestUrl);
	const path = url.pathname;
	const api = path === "/api" || path.startsWith("/api/");
	const statics = path.startsWith("/_next/static/");
	if (!api && !statics) return null;
	if (path.endsWith("/")) {
		const location = path.replace(/\/+$/, "") + url.search;
		return new Response(location, { status: 308, headers: { Location: location, Refresh: `0;url=${location}` } });
	}
	if (statics) {
		const deployment = url.searchParams.has("dpl") || requestHeaders?.has?.("x-deployment-id");
		return deployment ? null : plain(404, "Not Found");
	}
	if (path.startsWith("/api/certificates/")) {
		try {
			decodeURIComponent(path);
		} catch {
			return plain(400, "Bad Request");
		}
	}
	return null;
}

// Plain-text answer with the no-store header Next.js puts on its own errors.
function plain(status, text) {
	return new Response(text, {
		status,
		headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-cache, no-store, max-age=0, must-revalidate" },
	});
}

// Headers the site adds to or removes from responses produced by the Worker:
//  - X-Robots-Tag on the workers.dev review copy (or with NOINDEX = "true");
//  - Cache-Control: private on API responses that set none, as DigitalOcean sends them,
//    so no shared cache keeps a certificate or PDF response;
//  - Cache-Control on optimised images that have none, as Next.js sends it on DigitalOcean:
//    60 s for local files (minimumCacheTTL), a year for WordPress media (Next.js uses the
//    upstream max-age, and WordPress sends a year; re-check if its media caching changes);
//  - Vary without Next-Url, plus Accept-Encoding. OpenNext adds Next-Url to every page; the
//    Next.js router then treats each link as interceptable and prefetches it twice. The
//    site has no intercepting routes (cf/verify-build.mjs fails if one appears), and
//    DigitalOcean sends neither that nor a Vary without Accept-Encoding. Accept-Encoding
//    keeps any shared cache from serving compressed pages to clients that cannot read them;
//  - Cache-Control without stale-while-revalidate (OpenNext adds it to pages; DigitalOcean
//    sends "s-maxage=31536000" alone). With it, a returning browser serves its copy and
//    revalidates in the background, which doubled every link prefetch and held the extra
//    requests open for about 20 s.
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
	const cacheControl = response.headers.get("cache-control");
	if (cacheControl && !set.has("Cache-Control")) {
		const kept = cacheControl.split(",").map((v) => v.trim()).filter((v) => v && !/^stale-while-revalidate\b/i.test(v));
		if (kept.length !== cacheControl.split(",").filter((v) => v.trim()).length) set.set("Cache-Control", kept.join(", "));
	}
	const vary = response.headers.get("vary");
	const trimmed = vary === null ? null : withAcceptEncoding(withoutNextUrl(vary));
	if (!set.size && trimmed === vary) return response;
	const out = new Response(response.body, response);
	for (const [name, value] of set) {
		if (value) out.headers.set(name, value);
		else out.headers.delete(name);
	}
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

function withAcceptEncoding(vary) {
	if (!vary) return vary;
	const parts = vary.split(",").map((v) => v.trim().toLowerCase());
	return parts.includes("accept-encoding") || parts.includes("*") ? vary : `${vary}, Accept-Encoding`;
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
