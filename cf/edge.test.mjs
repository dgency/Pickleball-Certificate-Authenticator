// Tests for cf/edge.mjs under plain Node:  node --test cf/edge.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { finishResponse, originalImage, pdfAssetUrl } from "./edge.mjs";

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
