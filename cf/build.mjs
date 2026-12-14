// Build the Cloudflare Worker for one target:
//   node cf/build.mjs staging       (npm run cf:build:staging)
//   node cf/build.mjs production    (npm run cf:build:production; used by preprod and production)
//
// Needs NEXT_PUBLIC_CAPTCHA_SITE_KEY in the environment: the public reCAPTCHA v3 site key
// (it appears in every page's HTML). It is not kept in the repository.
// NEXT_PUBLIC_API_URL is set from cf/targets.mjs; BASE_URL is a runtime var in wrangler.jsonc.
// The build ends by running cf/verify-build.mjs, which refuses a mismatched build.
import { spawnSync } from "node:child_process";
import { appendFileSync, copyFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TARGETS } from "./targets.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const target = process.argv[2];

function fail(message) {
	console.error(`cf/build: ${message}`);
	process.exit(1);
}

function run(command, args, env) {
	const result = spawnSync(command, args, { cwd: root, env, stdio: "inherit" });
	if (result.status !== 0) fail(`${[command, ...args].join(" ")} exited with ${result.status ?? result.error}`);
}

function git(args) {
	const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
	if (result.status !== 0) fail(`git ${args.join(" ")} failed; the build stamp needs git`);
	return result.stdout.trim();
}

if (!TARGETS[target]) fail(`usage: node cf/build.mjs <${Object.keys(TARGETS).join("|")}>`);
const { origin } = TARGETS[target];

const siteKey = process.env.NEXT_PUBLIC_CAPTCHA_SITE_KEY ?? "";
if (!/^[A-Za-z0-9_-]{40}$/.test(siteKey)) {
	fail("set NEXT_PUBLIC_CAPTCHA_SITE_KEY (the public reCAPTCHA v3 site key) before building");
}

// Next.js reads .env files during the build and OpenNext copies their values into the
// Worker bundle (.open-next/cloudflare/next-env.mjs). Refuse to build with any present,
// so a secret in a local .env file can never be deployed inside the code.
// (It reads .env, .env.local and .env.<mode>[.local] for production, development and test.)
for (const name of readdirSync(root)) {
	if (name.startsWith(".env") && name !== ".env.example") fail(`${name} exists; move it away before a Cloudflare build`);
}

const env = { ...process.env, NEXT_PUBLIC_API_URL: origin, NEXT_TELEMETRY_DISABLED: "1" };
delete env.BASE_URL; // runtime value only; comes from wrangler.jsonc vars

run(process.execPath, [join(root, "cf/prepare.mjs")], env);
const openNext = join(root, "node_modules/@opennextjs/cloudflare/dist/cli/index.js");
run(process.execPath, [openNext, "build"], env);
// `wrangler deploy` hands OpenNext projects to `opennextjs-cloudflare deploy`, which copies
// the prerendered cache into assets/cdn-cgi before uploading. Do that copy here (it is
// idempotent), so the build hash printed below already covers exactly what gets uploaded.
run(process.execPath, [openNext, "populateCache", "local"], env);

// Static asset headers (see cf/_headers)
const headersTarget = join(root, ".open-next/assets/_headers");
const ours = readFileSync(join(root, "cf/_headers"), "utf8");
if (existsSync(headersTarget)) appendFileSync(headersTarget, `\n${ours}`);
else copyFileSync(join(root, "cf/_headers"), headersTarget);

// Uncommitted or untracked (not ignored) files mean the build is not exactly a commit.
const status = git(["status", "--porcelain", "--untracked-files=all"]);
writeFileSync(
	join(root, ".open-next/cf-target.json"),
	JSON.stringify({ target, origin, commit: git(["rev-parse", "HEAD"]), uncommittedChanges: status !== "" }, null, 2),
);

run(process.execPath, [join(root, "cf/verify-build.mjs"), target], env);
