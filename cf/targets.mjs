// The site, its one Worker, and the values compiled into the build.
export const PRODUCTION_DOMAIN = "pickleballcertifiedauthentic.com";
export const PRODUCTION_ORIGIN = `https://${PRODUCTION_DOMAIN}`;
export const WORKER_NAME = "pickleball-certificate-authenticator";
export const WORKERS_DEV_ORIGIN = `https://${WORKER_NAME}.dgency-com.workers.dev`;

// NEXT_PUBLIC_* values are compiled into the browser code at build time. The contact form
// posts to `${NEXT_PUBLIC_API_URL}/api/send-contact-info`; an empty value makes that the
// same-origin path, so one build works on the live domain and on the workers.dev copy.
export const NEXT_PUBLIC_API_URL = "";

// The DigitalOcean app's own address. It keeps serving the site whatever happens to the
// custom domain, so the rollback proxy (cf/rollback/proxy.js) forwards to it.
export const DIGITALOCEAN_ORIGIN = "https://pickleball-certificate-app-tv8rt.ondigitalocean.app";
