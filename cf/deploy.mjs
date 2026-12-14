// Deploy the current build to one Wrangler environment, after verifying it:
//   node cf/deploy.mjs staging | preprod | production
//   node cf/deploy.mjs production --cutover     (npm run cf:cutover)
//
// "production" uploads code to the production Worker, which has no public URL until the
// domain is attached. "--cutover" attaches pickleballcertifiedauthentic.com to it: that
// SWITCHES LIVE TRAFFIC (Wrangler replaces the domain's DNS records). It runs only when
//   CONFIRM_CUTOVER=pickleballcertifiedauthentic.com  and
//   EXPECT_BUILD_HASH=<hash of the build that passed preprod>
// are both set. See migration/CUTOVER-RUNBOOK.md.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ENV_TARGET, PRODUCTION_DOMAIN } from "./targets.mjs";
import { verifyBuild } from "./verify-build.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const [envName, ...flags] = process.argv.slice(2);
const cutover = flags.includes("--cutover");

function fail(message) {
	console.error(`cf/deploy: ${message}`);
	process.exit(1);
}

const target = ENV_TARGET[envName];
if (!target) fail(`usage: node cf/deploy.mjs <${Object.keys(ENV_TARGET).join("|")}> [--cutover]`);
if (cutover && envName !== "production") fail("--cutover applies to production only");

const { problems, stamp, hash } = verifyBuild(target);
if (problems.length) fail(`build check failed for ${envName}:\n - ${problems.join("\n - ")}`);
console.log(`cf/deploy: ${target} build OK, hash ${hash}`);

if (cutover) {
	if (process.env.CONFIRM_CUTOVER !== PRODUCTION_DOMAIN) {
		fail(`cutover switches live traffic. Set CONFIRM_CUTOVER=${PRODUCTION_DOMAIN} to proceed.`);
	}
	if (process.env.EXPECT_BUILD_HASH !== hash) {
		fail("EXPECT_BUILD_HASH does not match this build. Deploy only the build that passed preprod.");
	}
}

const shortCommit = (stamp.commit ?? "unknown").slice(0, 7) + (stamp.uncommittedChanges ? "-dirty" : "");
const args = [
	join(root, "node_modules/wrangler/bin/wrangler.js"),
	"deploy",
	...(envName === "staging" ? [] : [`--env=${envName}`]),
	`--message=${envName}-${shortCommit}-build-${hash.slice(0, 12)}`,
	...(cutover ? [`--domain=${PRODUCTION_DOMAIN}`] : []),
];
const result = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
process.exit(result.status ?? 1);
