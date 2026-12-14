// Send the site back to DigitalOcean WITHOUT changing DNS:
//   node cf/rollback.mjs      (npm run cf:rollback), only with
//   CONFIRM_ROLLBACK=pickleballcertifiedauthentic.com
// Deploys cf/rollback/proxy.js as a new version of the site's one Worker, so it forwards
// every request to the DigitalOcean app. The domain, DNS, certificate and secrets stay as
// they are. Before deploying, it checks that the DigitalOcean app answers.
// No data is at stake: both apps read certificates from the same WordPress database and
// neither stores anything of its own.
// Back to the Cloudflare build afterwards: `npm run cf:deploy` (the verified build), or
// `npx wrangler rollback <version-id>`.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIGITALOCEAN_ORIGIN, PRODUCTION_DOMAIN } from "./targets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function fail(message) {
	console.error(`cf/rollback: ${message}`);
	process.exit(1);
}

if (process.argv.length > 2) fail("usage: node cf/rollback.mjs (no arguments)");
if (process.env.CLOUDFLARE_ENV) fail("CLOUDFLARE_ENV is set in this shell; clear it first (it would redirect the deploy)");
if (process.env.CONFIRM_ROLLBACK !== PRODUCTION_DOMAIN) {
	fail(`this sends the site's traffic to DigitalOcean. Set CONFIRM_ROLLBACK=${PRODUCTION_DOMAIN} to proceed.`);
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
		"--message=rollback-proxy-to-digitalocean",
	],
	{ cwd: root, stdio: "inherit" },
);
process.exit(result.status ?? 1);
