// Emergency rollback for the live site: forward every request to the DigitalOcean app.
// It is deployed as a new version of the Worker pickleball-certificate-authenticator (`npm run cf:rollback`), so the
// domain, DNS records and certificates stay on Cloudflare and nothing at DigitalOcean has
// to change. To return to the Cloudflare build, deploy it again or roll back to its
// version (migration/CUTOVER-RUNBOOK.md section 5).
export default {
	async fetch(request, env) {
		const incoming = new URL(request.url);
		const upstreamOrigin = new URL(env.UPSTREAM_ORIGIN).origin;
		const target = new URL(incoming.pathname + incoming.search, upstreamOrigin);
		const headers = new Headers(request.headers);
		headers.delete("host");
		const init = { method: request.method, headers, redirect: "manual" };
		if (request.method !== "GET" && request.method !== "HEAD") init.body = request.body;
		const upstream = await fetch(target, init);
		const response = new Response(upstream.body, upstream);
		// Redirects that name the DigitalOcean address point back at this site instead.
		const location = response.headers.get("location");
		if (location?.startsWith(upstreamOrigin)) {
			response.headers.set("location", incoming.origin + location.slice(upstreamOrigin.length));
		}
		if (env.NOINDEX === "true" || incoming.hostname.endsWith(".workers.dev")) {
			response.headers.set("X-Robots-Tag", "noindex, nofollow");
		}
		return response;
	},
};
