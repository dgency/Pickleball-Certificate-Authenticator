// Roll the site back to DigitalOcean WITHOUT changing DNS (migration/CUTOVER-RUNBOOK.md §4):
//   node cf/rollback.mjs preprod       rehearsal, on the preprod Worker   (npm run cf:rollback:rehearse)
//   node cf/rollback.mjs production    live rollback                      (npm run cf:rollback)
// Deploys cf/rollback/proxy.js as a new version of that Worker, so it forwards every request
// to the DigitalOcean app. The live rollback runs only with
//   CONFIRM_ROLLBACK=pickleballcertifiedauthentic.com
// Before deploying, it checks that the DigitalOcean app answers. To return to the Cloudflare
// build afterwards: `npx wrangler rollback <version-id> --env <env>`, or deploy it again.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIGITALOCEAN_ORIGIN, PRODUCTION_DOMAIN } from "./targets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

function fail(message) {
	console.error(`cf/rollback: ${message}`);
	process.exit(1);
}

const envName = args[0];
if (args.length !== 1 || !["preprod", "production"].includes(envName)) fail("usage: node cf/rollback.mjs <preprod|production>");
if (process.env.CLOUDFLARE_ENV) fail("CLOUDFLARE_ENV is set in this shell; clear it first (it would redirect the deploy)");
if (envName === "production" && process.env.CONFIRM_ROLLBACK !== PRODUCTION_DOMAIN) {
	fail(`this sends live traffic to DigitalOcean. Set CONFIRM_ROLLBACK=${PRODUCTION_DOMAIN} to proceed.`);
}

// The DigitalOcean app must be serving, or the rollback would make things worse.
const UA = { "user-agent": "Mozilla/5.0 (pickleball-rollback-check)" };
for (const path of ["/", "/api/certificates/1234567"]) {
	let response;
	try {
		response = await fetch(DIGITALOCEAN_ORIGIN + path, { headers: UA, redirect: "manual", signal: AbortSignal.timeout(30_000) });
	} catch (error) {
		fail(`DigitalOcean app unreachable at ${path}: ${error.message}`);
	}
	if (response.status !== 200 || !response.headers.get("x-do-app-origin")) {
		fail(`DigitalOcean app answered ${response.status} at ${path}; not rolling back to it`);
	}
	await response.arrayBuffer();
}
console.log(`cf/rollback: DigitalOcean app answers at ${DIGITALOCEAN_ORIGIN}`);

const result = spawnSync(
	process.execPath,
	[
		join(root, "node_modules/wrangler/bin/wrangler.js"),
		"deploy",
		"--config=cf/rollback/wrangler.jsonc",
		`--env=${envName}`,
		"--message=rollback-proxy-to-digitalocean",
	],
	{ cwd: root, stdio: "inherit" },
);
process.exit(result.status ?? 1);
