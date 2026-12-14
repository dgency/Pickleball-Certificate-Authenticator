// Quick read-only check of a deployed site, for cutover day and after every deploy.
//   node cf/smoke-test.mjs [origin] [--capture file.json] [--reference file.json] [--expect worker|digitalocean]
// origin defaults to https://pickleballcertifiedauthentic.com.
//   --capture    save reference values from the site as it is now (run against DigitalOcean
//                before cutover)
//   --reference  compare the certificate API and PDF with a captured reference
//   --expect     fail unless the responses come from the given platform
// Uses only the public sample certificate 1234567 and a serial that does not exist.
// Prints statuses, sizes and hashes only. Sends one POST without a token (rejected, no mail).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const flag = (name) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : undefined;
};
const origin = (args.find((a) => a.startsWith("https://")) ?? "https://pickleballcertifiedauthentic.com").replace(/\/$/, "");
const host = new URL(origin).host;
const isProductionDomain = host === "pickleballcertifiedauthentic.com";
const capturePath = flag("--capture");
const reference = flag("--reference") ? JSON.parse(readFileSync(flag("--reference"), "utf8")) : null;
const expect = flag("--expect");
const UA = { "user-agent": "Mozilla/5.0 (pickleball-smoke-test)" };

const results = [];
const record = (name, ok, detail = "") => {
	results.push({ name, ok });
	console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
};
const sha = (buf) => createHash("sha256").update(buf).digest("hex");

async function get(path, init = {}) {
	const url = path.startsWith("http") ? path : origin + path;
	const response = await fetch(url, { redirect: "manual", ...init, headers: { ...UA, ...(init.headers ?? {}) } });
	const body = Buffer.from(await response.arrayBuffer());
	return { status: response.status, headers: response.headers, body };
}

const home = await get("/");
const servedBy = home.headers.get("x-do-app-origin") ? "digitalocean" : "worker";
record("home page 200", home.status === 200, `served by ${servedBy}`);
if (expect) record(`served by ${expect}`, servedBy === expect);
const robotsTag = home.headers.get("x-robots-tag");
if (isProductionDomain) record("no X-Robots-Tag on the live domain", !robotsTag, robotsTag ?? "none");

for (const path of ["/contact", "/privacy-policy", "/terms-of-service"]) {
	const r = await get(path);
	record(`page ${path} 200`, r.status === 200, String(r.status));
}
const missing = await get("/this-page-does-not-exist");
record("unknown page 404", missing.status === 404, String(missing.status));

const cert = await get("/api/certificates/1234567");
const certSha = sha(cert.body);
let certJson = false;
try {
	JSON.parse(cert.body.toString("utf8"));
	certJson = true;
} catch {}
record("certificate API 200 JSON", cert.status === 200 && certJson, `sha256 ${certSha.slice(0, 16)}`);
if (reference) record("certificate API identical to reference", certSha === reference.certSha);
const noCert = await get("/api/certificates/9999999");
record("unknown serial 404", noCert.status === 404, String(noCert.status));

const pdf = await get("/api/pdf?1234567");
const isPdf = pdf.body.subarray(0, 5).toString("binary") === "%PDF-";
record("PDF 200", pdf.status === 200 && isPdf, `${pdf.body.length} bytes`);
if (reference) {
	const drift = Math.abs(pdf.body.length - reference.pdfBytes) / reference.pdfBytes;
	record("PDF size within 1% of reference", drift < 0.01, `${(drift * 100).toFixed(2)}%`);
}
const noPdf = await get("/api/pdf?9999999");
record("PDF for unknown serial 404", noPdf.status === 404, String(noPdf.status));

const contactHtml = (await get("/contact")).body.toString("utf8");
const chunk = contactHtml.match(/\/_next\/static\/chunks\/app\/contact\/page-[a-f0-9]+\.js/)?.[0];
if (chunk) {
	const js = await get(chunk);
	const text = js.body.toString("utf8");
	const api = text.match(/"".concat\("(https:\/\/[^"]+?)\/?","\/api\/send-contact-info"\)/)?.[1];
	record("contact form posts to this site", api === origin, api ?? "not found");
	record("no dgency-com.workers.dev host in browser code", !text.includes("dgency-com.workers.dev"));
	const cc = js.headers.get("cache-control") ?? "";
	record("hashed assets cached a year", cc.includes("max-age=31536000") && cc.includes("immutable"), cc);
} else {
	record("contact page chunk found", false);
}

const post = await get("/api/send-contact-info", {
	method: "POST",
	headers: { "content-type": "application/json" },
	body: JSON.stringify({ firstName: "smoke-test", email: "smoke-test@example.invalid", message: "no token" }),
});
record("contact API rejects a request without captcha", post.status === 400, String(post.status));

if (isProductionDomain) {
	const www = await get(`https://www.${host}/contact?x=1`);
	record("www redirects 301 to apex, path and query kept", www.status === 301 && www.headers.get("location") === `${origin}/contact?x=1`, `${www.status} ${www.headers.get("location")}`);
	const http = await get(`http://${host}/contact?x=1`);
	record("http redirects to https", [301, 308].includes(http.status) && http.headers.get("location") === `${origin}/contact?x=1`, `${http.status} ${http.headers.get("location")}`);
}

const robots = await get("/robots.txt");
if (reference) record("robots.txt status as before", robots.status === reference.robotsStatus, `${robots.status} vs ${reference.robotsStatus}`);

if (capturePath) {
	writeFileSync(capturePath, JSON.stringify({ origin, capturedFrom: servedBy, certSha, pdfBytes: pdf.body.length, robotsStatus: robots.status }, null, 2));
	console.log(`reference saved to ${capturePath}`);
}
const failed = results.filter((r) => !r.ok).length;
console.log(`${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
