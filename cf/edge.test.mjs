// Tests for cf/edge.mjs under plain Node:  node --test cf/edge.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { earlyResponse, finishResponse, originalImage, pdfAssetUrl } from "./edge.mjs";

const SITE = "https://pickleballcertifiedauthentic.com";

test("PDF asset GETs on the site origin are served from ASSETS", () => {
	assert.equal(pdfAssetUrl(`${SITE}/check.png`, undefined, SITE), `${SITE}/check.png`);
	assert.equal(pdfAssetUrl(new URL(`${SITE}/fonts/Roboto-Regular.ttf`), undefined, SITE), `${SITE}/fonts/Roboto-Regular.ttf`);
	assert.equal(pdfAssetUrl(new Request(`${SITE}/certificatelogo.png`), undefined, SITE), `${SITE}/certificatelogo.png`);
});

test("anything else goes to the network", () => {
	assert.equal(pdfAssetUrl(`${SITE}/other.png`, undefined, SITE), null);
	assert.equal(pdfAssetUrl("https://elsewhere.example/check.png", undefined, SITE), null);
	assert.equal(pdfAssetUrl(`${SITE}/check.png`, { method: "POST" }, SITE), null);
	assert.equal(pdfAssetUrl(new Request(`${SITE}/check.png`, { method: "HEAD" }), undefined, SITE), null);
	assert.equal(pdfAssetUrl("not a url", undefined, SITE), null);
	assert.equal(pdfAssetUrl(`${SITE}/check.png`, undefined, undefined), null);
});

test("a Request subclass (as OpenNext installs) keeps its method", () => {
	class CustomRequest extends Request {}
	assert.equal(pdfAssetUrl(new Request(`${SITE}/check.png`, { method: "POST" }), undefined, SITE), null);
	assert.equal(pdfAssetUrl(new CustomRequest(`${SITE}/check.png`, { method: "POST" }), undefined, SITE), null);
	assert.equal(pdfAssetUrl(new CustomRequest(`${SITE}/check.png`), undefined, SITE), `${SITE}/check.png`);
});

test("production pages pass through untouched", () => {
	const r = new Response("x", { headers: { "content-type": "text/html" } });
	assert.equal(finishResponse(r, `${SITE}/`, {}), r);
});

test("workers.dev and NOINDEX responses are tagged noindex", () => {
	const a = finishResponse(new Response("x"), "https://a.b.workers.dev/", {});
	assert.equal(a.headers.get("x-robots-tag"), "noindex, nofollow");
	const b = finishResponse(new Response("x"), `${SITE}/`, { NOINDEX: "true" });
	assert.equal(b.headers.get("x-robots-tag"), "noindex, nofollow");
});

test("API responses without Cache-Control become private; others keep theirs", () => {
	const a = finishResponse(new Response("{}"), `${SITE}/api/certificates/1`, {});
	assert.equal(a.headers.get("cache-control"), "private");
	const b = finishResponse(new Response("{}", { headers: { "cache-control": "no-store" } }), `${SITE}/api/x`, {});
	assert.equal(b.headers.get("cache-control"), "no-store");
	const c = finishResponse(new Response("x"), `${SITE}/apiary`, {});
	assert.equal(c.headers.get("cache-control"), null);
});

const png = () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });

test("image fallback serves local and WordPress originals", async () => {
	const seen = [];
	const env = { ASSETS: { fetch: async (req) => (seen.push(req.url), png()) } };
	const local = await originalImage(`${SITE}/_next/image?url=%2Fhome%2Fhero.png&w=640&q=75`, env, async () => assert.fail("no network"));
	assert.equal(local.status, 200);
	assert.equal(local.headers.get("content-type"), "image/png");
	assert.deepEqual(seen, [`${SITE}/home/hero.png`]);

	const remoteUrl = "https://certificate.thepickleballscoreboard.com/wp-content/uploads/a.png";
	const remote = await originalImage(`${SITE}/_next/image?url=${encodeURIComponent(remoteUrl)}&w=64&q=75`, {}, async (u) => (assert.equal(u, remoteUrl), png()));
	assert.equal(remote.status, 200);
});

test("image fallback refuses other hosts, protocol-relative paths and non-images", async () => {
	const never = async () => assert.fail("must not fetch");
	assert.equal(await originalImage(`${SITE}/_next/image?url=${encodeURIComponent("https://evil.example/a.png")}`, {}, never), null);
	assert.equal(await originalImage(`${SITE}/_next/image?url=${encodeURIComponent("//evil.example/a.png")}`, {}, never), null);
	assert.equal(await originalImage(`${SITE}/_next/image?w=64`, {}, never), null);
	const html = { ASSETS: { fetch: async () => new Response("<html>", { headers: { "content-type": "text/html" } }) } };
	assert.equal(await originalImage(`${SITE}/_next/image?url=%2Fx`, html, never), null);
	const missing = { ASSETS: { fetch: async () => new Response("no", { status: 404, headers: { "content-type": "image/png" } }) } };
	assert.equal(await originalImage(`${SITE}/_next/image?url=%2Fx.png`, missing, never), null);
});

test("API and build-file trailing slashes redirect 308 to the path without them, query kept", async () => {
	const r = earlyResponse(`${SITE}/api/certificates/1234567/?x=1`);
	assert.equal(r.status, 308);
	assert.equal(r.headers.get("location"), "/api/certificates/1234567?x=1");
	assert.equal(r.headers.get("refresh"), "0;url=/api/certificates/1234567?x=1");
	assert.equal(await r.text(), "/api/certificates/1234567?x=1");
	assert.equal(earlyResponse(`${SITE}/api/`).headers.get("location"), "/api");
	assert.equal(earlyResponse(`${SITE}/api/pdf/?1234567`).headers.get("location"), "/api/pdf?1234567");
	assert.equal(earlyResponse(`${SITE}/api/%FF/`).headers.get("location"), "/api/%FF");
	assert.equal(earlyResponse(`${SITE}/_next/static/chunks/a.js/`).headers.get("location"), "/_next/static/chunks/a.js");
});

test("malformed percent-encoding in a certificate path is a 400; other API paths go to Next.js", () => {
	const r = earlyResponse(`${SITE}/api/certificates/%`);
	assert.equal(r.status, 400);
	assert.match(r.headers.get("cache-control"), /no-store/);
	assert.equal(earlyResponse(`${SITE}/api/certificates/%E0%A4%A`).status, 400);
	assert.equal(earlyResponse(`${SITE}/api/certificates/1234567%FF`).status, 400);
	assert.equal(earlyResponse(`${SITE}/api/x%C0%AF`), null);
	assert.equal(earlyResponse(`${SITE}/api/send-contact-info%FF`), null);
});

test("missing build files get a plain no-store 404, unless they name a deployment", async () => {
	const r = earlyResponse(`${SITE}/_next/static/chunks/nope.js`);
	assert.equal(r.status, 404);
	assert.equal(await r.text(), "Not Found");
	assert.match(r.headers.get("cache-control"), /no-store/);
	assert.equal(earlyResponse(`${SITE}/_next/static/chunks/nope.js?dpl=abc`), null);
	assert.equal(earlyResponse(`${SITE}/_next/static/chunks/nope.js`, new Headers({ "x-deployment-id": "abc" })), null);
});

test("everything else reaches Next.js", () => {
	for (const p of ["/", "/contact", "/contact/", "/api", "/api/certificates/1234567", "/api/pdf?1234567", "/api/certificates/%20", "/apiary/", "//api/x/", "/_next/image?url=%2Fx.png&w=64"]) {
		assert.equal(earlyResponse(SITE + p), null, p);
	}
});

test("optimised images get the Cache-Control Next.js sends; others keep theirs", () => {
	const local = finishResponse(new Response("x"), `${SITE}/_next/image?url=%2Fcertificatelogo.png&w=384&q=75`, {});
	assert.equal(local.headers.get("cache-control"), "public, max-age=60, must-revalidate");
	const remote = finishResponse(new Response("x"), `${SITE}/_next/image?url=${encodeURIComponent("https://certificate.thepickleballscoreboard.com/a.jpg")}&w=64`, {});
	assert.equal(remote.headers.get("cache-control"), "public, max-age=31536000, must-revalidate");
	const hashed = finishResponse(new Response("x", { headers: { "cache-control": "public, max-age=315360000, immutable" } }), `${SITE}/_next/image?url=%2F_next%2Fstatic%2Fmedia%2Fa.png&w=64`, {});
	assert.equal(hashed.headers.get("cache-control"), "public, max-age=315360000, immutable");
	const error = finishResponse(new Response("x", { status: 400 }), `${SITE}/_next/image?url=x`, {});
	assert.equal(error.headers.get("cache-control"), null);
});

test("Next-Url is removed from Vary and Accept-Encoding added; other values stay", () => {
	const v = "RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Next-Url";
	const a = finishResponse(new Response("x", { headers: { vary: v } }), `${SITE}/`, {});
	assert.equal(a.headers.get("vary"), "RSC, Next-Router-State-Tree, Next-Router-Prefetch, Next-Router-Segment-Prefetch, Accept-Encoding");
	const b = finishResponse(new Response("x", { headers: { vary: "Next-Url" } }), `${SITE}/`, {});
	assert.equal(b.headers.get("vary"), null);
	const c = new Response("x", { headers: { vary: "Accept-Encoding" } });
	assert.equal(finishResponse(c, `${SITE}/`, {}), c);
	const d = finishResponse(new Response("x", { headers: { vary: "RSC" } }), `${SITE}/`, {});
	assert.equal(d.headers.get("vary"), "RSC, Accept-Encoding");
});

test("stale-while-revalidate is dropped from Cache-Control, as DigitalOcean sends it", () => {
	const a = finishResponse(new Response("x", { headers: { "cache-control": "s-maxage=31536000, stale-while-revalidate=2592000" } }), `${SITE}/`, {});
	assert.equal(a.headers.get("cache-control"), "s-maxage=31536000");
	const b = finishResponse(new Response("x", { headers: { "cache-control": "stale-while-revalidate" } }), `${SITE}/`, {});
	assert.equal(b.headers.get("cache-control"), null);
	const c = new Response("x", { headers: { "cache-control": "public, max-age=0, must-revalidate" } });
	assert.equal(finishResponse(c, `${SITE}/`, {}), c);
	const d = finishResponse(new Response("x", { headers: { "cache-control": "private, stale-while-revalidate=60" } }), `${SITE}/api/x`, {});
	assert.equal(d.headers.get("cache-control"), "private");
});
