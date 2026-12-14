// Build targets and the Wrangler environments that may deploy each build.
// NEXT_PUBLIC_* values are compiled into the browser code at build time, so a build is
// tied to one public origin. preprod and production deploy the same production build.
export const PRODUCTION_DOMAIN = "pickleballcertifiedauthentic.com";

export const TARGETS = {
	staging: {
		origin: "https://pickleball-certificate-staging.dgency-com.workers.dev",
		envs: ["staging"],
	},
	production: {
		origin: `https://${PRODUCTION_DOMAIN}`,
		envs: ["preprod", "production"],
	},
};

// Wrangler environment -> build target
export const ENV_TARGET = {
	staging: "staging",
	preprod: "production",
	production: "production",
};

// The DigitalOcean app's own address. It keeps serving the site whatever happens to the
// custom domain, so the rollback proxy (cf/rollback/proxy.js) forwards to it.
export const DIGITALOCEAN_ORIGIN = "https://pickleball-certificate-app-tv8rt.ondigitalocean.app";
