// Cloudflare Worker entry for staging and production.
// It wraps the OpenNext worker for two reasons:
//  - hand yoga-layout (used by @react-pdf for /api/pdf) a precompiled WebAssembly module,
//    because Workers forbid compiling WASM at runtime (see cf/prepare.mjs);
//  - on staging only (NOINDEX = "true"), tell search engines not to index the copy.
import yogaWasm from "./yoga.wasm";
import handler from "../.open-next/worker.js";

globalThis.__YOGA_WASM_MODULE__ = yogaWasm;

export default {
	async fetch(request, env, ctx) {
		const response = await handler.fetch(request, env, ctx);
		if (env.NOINDEX !== "true") return response;
		const tagged = new Response(response.body, response);
		tagged.headers.set("X-Robots-Tag", "noindex, nofollow");
		return tagged;
	},
};
