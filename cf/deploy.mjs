// Deploy the verified build to the site's one Worker (pickleball-certificate-authenticator):
//   node cf/deploy.mjs              (npm run cf:deploy)   code only; never touches DNS
//   node cf/deploy.mjs --cutover    (npm run cf:cutover)  also attaches the live domain
//
// --cutover SWITCHES LIVE TRAFFIC: Wrangler points pickleballcertifiedauthentic.com at this
// Worker and replaces the domain's A/AAAA records (in an interactive terminal it asks first;
// otherwise it replaces them without asking). It runs only
//   - with CONFIRM_CUTOVER=pickleballcertifiedauthentic.com,
//   - with EXPECT_BUILD_HASH=<hash of the build that passed the workers.dev tests>,
//   - once the Worker has its four secrets, and
//   - once the domain's nameservers are Cloudflare's.
// See CLOUDFLARE-DEPLOYMENT.md.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PRODUCTION_DOMAIN, WORKER_NAME } from "./targets.mjs";
import { verifyBuild } from "./verify-build.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
const REQUIRED_SECRETS = ["EMAIL_HOST", "EMAIL_USER", "EMAIL_PASSWORD", "CAPTCHA_SECRET_KEY"];

function fail(message) {
	console.error(`cf/deploy: ${message}`);
	process.exit(1);
}

const flags = process.argv.slice(2);
const unknown = flags.filter((f) => f !== "--cutover");
if (unknown.length) fail(`unknown argument(s): ${unknown.join(" ")} (nothing was deployed). usage: node cf/deploy.mjs [--cutover]`);
const cutover = flags.includes("--cutover");
// Wrangler reads CLOUDFLARE_ENV when no --env is given; this project has no environments.
if (process.env.CLOUDFLARE_ENV) fail("CLOUDFLARE_ENV is set in this shell; clear it first");

const { problems, stamp, hash } = verifyBuild();
if (problems.length) fail(`build check failed:\n - ${problems.join("\n - ")}`);
console.log(`cf/deploy: build OK, hash ${hash}`);

if (cutover) {
	if (process.env.CONFIRM_CUTOVER !== PRODUCTION_DOMAIN) {
		fail(`cutover switches live traffic. Set CONFIRM_CUTOVER=${PRODUCTION_DOMAIN} to proceed.`);
	}
	if (process.env.EXPECT_BUILD_HASH !== hash) {
		fail("EXPECT_BUILD_HASH does not match this build. Attach the domain only to the build that passed the tests.");
	}
	// Secret names only; Wrangler never prints values.
	const listed = spawnSync(process.execPath, [wrangler, "secret", "list", "--format=json"], { cwd: root, encoding: "utf8" });
	let names = [];
	try {
		names = JSON.parse(listed.stdout).map((s) => s.name);
	} catch {
		fail(`could not list the Worker's secrets (wrangler exited ${listed.status})`);
	}
	const missing = REQUIRED_SECRETS.filter((n) => !names.includes(n));
	if (missing.length) fail(`${WORKER_NAME} is missing secret(s): ${missing.join(", ")}`);
	console.log(`cf/deploy: secrets present: ${REQUIRED_SECRETS.join(", ")}`);
	// The custom domain needs the zone active on Cloudflare (nameservers changed at GoDaddy).
	let ns = [];
	try {
		const r = await fetch(`https://cloudflare-dns.com/dns-query?name=${PRODUCTION_DOMAIN}&type=NS`, {
			headers: { accept: "application/dns-json" },
			signal: AbortSignal.timeout(15_000),
		});
		ns = ((await r.json()).Answer ?? []).map((a) => a.data);
	} catch (error) {
		fail(`could not look up the domain's nameservers: ${error.message}`);
	}
	if (!ns.length || !ns.every((n) => /\.ns\.cloudflare\.com\.?$/.test(n))) {
		fail(`the domain's nameservers are not Cloudflare's yet (${ns.join(", ") || "none"})`);
	}
	console.log(`cf/deploy: nameservers ${ns.join(", ")}`);
}

const shortCommit = (stamp.commit || "unknown").slice(0, 7) + (stamp.uncommittedChanges ? "-dirty" : "");
const args = [
	wrangler,
	"deploy",
	`--message=${cutover ? "cutover" : "deploy"}-${shortCommit}-build-${hash.slice(0, 12)}`,
	...(cutover ? [`--domain=${PRODUCTION_DOMAIN}`] : []),
];
const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
process.exit(result.status ?? 1);
