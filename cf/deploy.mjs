// Deploy the current build to one Wrangler environment, after verifying it:
//   node cf/deploy.mjs staging | preprod | production
//   node cf/deploy.mjs production --cutover     (npm run cf:cutover)
//
// "production" uploads code to the production Worker, which has no public URL until the
// domain is attached. "--cutover" attaches pickleballcertifiedauthentic.com to it: that
// SWITCHES LIVE TRAFFIC (Wrangler replaces the domain's address records). It runs only
//   - in an interactive terminal (Wrangler then asks before replacing DNS records),
//   - with CONFIRM_CUTOVER=pickleballcertifiedauthentic.com,
//   - with EXPECT_BUILD_HASH=<hash of the build that passed preprod>, and
//   - once the production Worker has all its secrets.
// See migration/CUTOVER-RUNBOOK.md.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ENV_TARGET, PRODUCTION_DOMAIN } from "./targets.mjs";
import { verifyBuild } from "./verify-build.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = join(root, "node_modules/wrangler/bin/wrangler.js");
const REQUIRED_SECRETS = ["EMAIL_HOST", "EMAIL_USER", "EMAIL_PASSWORD", "CAPTCHA_SECRET_KEY"];

function fail(message) {
	console.error(`cf/deploy: ${message}`);
	process.exit(1);
}

const [envName, ...flags] = process.argv.slice(2);
const target = ENV_TARGET[envName];
if (!target) fail(`usage: node cf/deploy.mjs <${Object.keys(ENV_TARGET).join("|")}> [--cutover]`);
const unknown = flags.filter((f) => f !== "--cutover");
if (unknown.length) fail(`unknown argument(s): ${unknown.join(" ")} (nothing was deployed)`);
const cutover = flags.includes("--cutover");
if (cutover && envName !== "production") fail("--cutover applies to production only");
// Wrangler reads CLOUDFLARE_ENV when no --env is given, which would send a staging deploy elsewhere.
if (process.env.CLOUDFLARE_ENV) fail("CLOUDFLARE_ENV is set in this shell; clear it first");

const { problems, stamp, hash } = verifyBuild(target);
if (problems.length) fail(`build check failed for ${envName}:\n - ${problems.join("\n - ")}`);
console.log(`cf/deploy: ${target} build OK, hash ${hash}`);

if (cutover) {
	if (!process.stdout.isTTY || !process.stdin.isTTY) {
		fail("run the cutover yourself in an interactive terminal, so Wrangler shows its DNS prompt");
	}
	if (process.env.CONFIRM_CUTOVER !== PRODUCTION_DOMAIN) {
		fail(`cutover switches live traffic. Set CONFIRM_CUTOVER=${PRODUCTION_DOMAIN} to proceed.`);
	}
	if (process.env.EXPECT_BUILD_HASH !== hash) {
		fail("EXPECT_BUILD_HASH does not match this build. Deploy only the build that passed preprod.");
	}
	// Secret names only; Wrangler never prints values.
	const listed = spawnSync(process.execPath, [wrangler, "secret", "list", "--env=production", "--format=json"], {
		cwd: root,
		encoding: "utf8",
	});
	let names = [];
	try {
		names = JSON.parse(listed.stdout).map((s) => s.name);
	} catch {
		fail(`could not list the production Worker's secrets (wrangler exited ${listed.status})`);
	}
	const missing = REQUIRED_SECRETS.filter((n) => !names.includes(n));
	if (missing.length) fail(`production Worker is missing secret(s): ${missing.join(", ")} (runbook 2.2)`);
	console.log(`cf/deploy: production secrets present: ${REQUIRED_SECRETS.join(", ")}`);
}

const shortCommit = (stamp.commit || "unknown").slice(0, 7) + (stamp.uncommittedChanges ? "-dirty" : "");
const args = [
	wrangler,
	"deploy",
	...(envName === "staging" ? [] : [`--env=${envName}`]),
	`--message=${envName}-${shortCommit}-build-${hash.slice(0, 12)}`,
	...(cutover ? [`--domain=${PRODUCTION_DOMAIN}`] : []),
];
const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
process.exit(result.status ?? 1);
