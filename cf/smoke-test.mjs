// Quick check of a deployed site, for cutover day and after every deploy. It changes
// nothing: its only POST (skip with --no-post) is rejected by the site before any mail code.
//   node cf/smoke-test.mjs [origin] [--expect worker|digitalocean] [--reference file.json]
//                          [--capture file.json] [--no-post]
// origin defaults to https://pickleballcertifiedauthentic.com (https only; http only for localhost).
//   --expect     fail unless the pages come from that platform. "worker" = the Cloudflare
//                build (OpenNext headers); "digitalocean" = DigitalOcean's app, directly or
//                through the rollback proxy (x-do-app-origin header)
//   --reference  compare the certificate API, PDF size and robots.txt with a capture
//   --capture    save those reference values; written only when every check passed and the
//                site was served by DigitalOcean
//   --no-post    skip the one POST (a contact request without a captcha token, which the
//                site rejects with 400 before any mail code runs)
// Uses only the public sample certificate 1234567 and a serial that does not exist.
// Prints statuses, sizes and hashes only.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const VALUE_FLAGS = ["--capture", "--reference", "--expect"];
const BOOL_FLAGS = ["--no-post"];
const usage = () => {
	console.error("usage: node cf/smoke-test.mjs [https://origin] [--expect worker|digitalocean] [--reference f] [--capture f] [--no-post]");
	process.exit(2);
};
let originArg;
const opts = {};
for (let i = 0; i < args.length; i++) {
	const a = args[i];
	if (VALUE_FLAGS.includes(a)) {
		if (args[i + 1] === undefined) usage();
		opts[a] = args[++i];
	} else if (BOOL_FLAGS.includes(a)) opts[a] = true;
	else if (!a.startsWith("--") && originArg === undefined) originArg = a;
	else usage();
}
let originUrl;
try {
	originUrl = new URL(originArg ?? "https://pickleballcertifiedauthentic.com");
} catch {
	usage();
}
const local = ["localhost", "127.0.0.1", "[::1]"].includes(originUrl.hostname);
if (originUrl.protocol !== "https:" && !(local && originUrl.protocol === "http:")) usage();
const origin = originUrl.origin;
const host = originUrl.host;
const isProductionDomain = host === "pickleballcertifiedauthentic.com";
const expect = opts["--expect"];
if (expect && !["worker", "digitalocean"].includes(expect)) usage();
const reference = opts["--reference"] ? JSON.parse(readFileSync(opts["--reference"], "utf8")) : null;
const UA = { "user-agent": "Mozilla/5.0 (pickleball-smoke-test)" };

const results = [];
const record = (name, ok, detail = "") => {
	results.push({ name, ok });
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

// Never throws: a network error becomes status 0 with the message in `error`.
async function get(path, init = {}) {
	const url = path.startsWith("http") ? path : origin + path;
	try {
		const response = await fetch(url, {
			redirect: "manual",
			signal: AbortSignal.timeout(30_000),
			...init,
			headers: { ...UA, ...(init.headers ?? {}) },
		});
		const body = Buffer.from(await response.arrayBuffer());
		return { status: response.status, headers: response.headers, body };
	} catch (error) {
		return { status: 0, headers: new Headers(), body: Buffer.alloc(0), error: error.cause?.code ?? error.message };
	}
}
const statusText = (r) => (r.status ? String(r.status) : `network error: ${r.error}`);
const platformOf = (r) =>
	r.headers.get("x-do-app-origin") ? "digitalocean" : r.headers.get("x-opennext") || r.headers.get("x-opennext-cache") ? "worker" : "unknown";

const home = await get("/");
const servedBy = platformOf(home);
record("home page 200", home.status === 200, `${statusText(home)}, served by ${servedBy}`);
if (expect) record(`served by ${expect}`, servedBy === expect, servedBy);
const robotsTag = home.headers.get("x-robots-tag");
if (isProductionDomain) record("no X-Robots-Tag on the live domain", !robotsTag, robotsTag ?? "none");
if (host.endsWith(".workers.dev")) record("X-Robots-Tag noindex on a workers.dev copy", (robotsTag ?? "").includes("noindex"), robotsTag ?? "none");

for (const path of ["/contact", "/privacy-policy", "/terms-of-service"]) {
	const r = await get(path);
	record(`page ${path} 200`, r.status === 200, statusText(r));
}
const missing = await get("/this-page-does-not-exist");
record("unknown page 404", missing.status === 404, statusText(missing));

const cert = await get("/api/certificates/1234567");
const certSha = sha(cert.body);
let certJson = false;
try {
	JSON.parse(cert.body.toString("utf8"));
	certJson = true;
} catch {}
record("certificate API 200 JSON", cert.status === 200 && certJson, `${statusText(cert)}, sha256 ${certSha.slice(0, 16)}`);
if (reference) record("certificate API identical to reference", certSha === reference.certSha);
const noCert = await get("/api/certificates/9999999");
record("unknown serial 404", noCert.status === 404, statusText(noCert));

const slash = await get("/api/certificates/1234567/?x=1");
record(
	"API trailing slash redirects 308",
	slash.status === 308 && (slash.headers.get("location") ?? "").replace(origin, "") === "/api/certificates/1234567?x=1",
	`${statusText(slash)} ${slash.headers.get("location")}`,
);
const vary = home.headers.get("vary") ?? "";
record("pages do not Vary on Next-Url", !/next-url/i.test(vary), vary || "none");

const pdf = await get("/api/pdf?1234567");
const isPdf = pdf.body.subarray(0, 5).toString("binary") === "%PDF-";
record("PDF 200", pdf.status === 200 && isPdf, `${statusText(pdf)}, ${pdf.body.length} bytes`);
if (reference) {
	const drift = Math.abs(pdf.body.length - reference.pdfBytes) / reference.pdfBytes;
	record("PDF size within 1% of reference", drift < 0.01, `${(drift * 100).toFixed(2)}%`);
}
const noPdf = await get("/api/pdf?9999999");
record("PDF for unknown serial 404", noPdf.status === 404, statusText(noPdf));

const contactHtml = (await get("/contact")).body.toString("utf8");
const chunk = contactHtml.match(/\/_next\/static\/chunks\/app\/contact\/page-[a-f0-9]+\.js/)?.[0];
if (chunk) {
	const js = await get(chunk);
	const text = js.body.toString("utf8");
	// The Cloudflare build posts to the same-origin path ("" + "/api/..."), so it works on any
	// host. DigitalOcean's build names the origin with a trailing slash ("//api/...", which
	// the site 308-redirects to "/api/..."). Same endpoint either way.
	const posts = [
		`"".concat("","/api/send-contact-info")`,
		`"".concat("${origin}","/api/send-contact-info")`,
		`"".concat("${origin}/","/api/send-contact-info")`,
	];
	record("contact form posts to this site", posts.some((p) => text.includes(p)), origin);
	record("no dgency-com.workers.dev host in browser code", !text.includes("dgency-com.workers.dev"));
	const cc = js.headers.get("cache-control") ?? "";
	record("hashed assets cached a year", cc.includes("max-age=31536000") && cc.includes("immutable"), cc);
} else {
	record("contact page chunk found", false);
}

if (!opts["--no-post"]) {
	const post = await get("/api/send-contact-info", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ firstName: "smoke-test", email: "smoke-test@example.invalid", message: "no token" }),
	});
	record("contact API rejects a request without captcha", post.status === 400, statusText(post));
}

if (isProductionDomain) {
	const www = await get(`https://www.${host}/contact?x=1`);
	record(
		"www redirects 301 to apex, path and query kept",
		www.status === 301 && www.headers.get("location") === `${origin}/contact?x=1`,
		`${statusText(www)} ${www.headers.get("location")}`,
	);
	// After the www switch (runbook 4.1), Cloudflare's redirect rule answers, not DigitalOcean.
	if (expect === "worker") record("www redirect answered by Cloudflare", !www.headers.get("x-do-app-origin"), www.headers.get("x-do-app-origin") ? "DigitalOcean" : "Cloudflare");
	const http = await get(`http://${host}/contact?x=1`);
	record(
		"http redirects to https",
		[301, 308].includes(http.status) && http.headers.get("location") === `${origin}/contact?x=1`,
		`${statusText(http)} ${http.headers.get("location")}`,
	);
}

const robots = await get("/robots.txt");
if (reference) record("robots.txt status as before", robots.status === reference.robotsStatus, `${statusText(robots)} vs ${reference.robotsStatus}`);

const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
if (opts["--capture"]) {
	if (failed || servedBy !== "digitalocean") {
		console.log(`reference NOT saved: capture only from DigitalOcean with every check passing (served by ${servedBy}, ${failed} failed)`);
	} else {
		writeFileSync(opts["--capture"], JSON.stringify({ origin, capturedFrom: servedBy, certSha, pdfBytes: pdf.body.length, robotsStatus: robots.status }, null, 2));
		console.log(`reference saved to ${opts["--capture"]}`);
	}
}
process.exit(failed ? 1 : 0);
