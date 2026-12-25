import { getStats, recordClick } from './lib/db';
import { allTrackableSlugs, linksBySlug, specialLandingSlugs } from './lib/links';
import { openInYouTubeApp } from './lib/youtube';

const STATS_API = '/api/stats';
const STATS_PAGE = /^\/stats\/[^/]+\/?$/;

/** slug → destination, normalized once per isolate as Response.redirect would. */
const redirects = new Map([...linksBySlug].map(([slug, url]) => [slug, new URL(url).href]));

/** HTTPS only for a year; no includeSubDomains, so other hosts stay unaffected. */
const HSTS = 'max-age=31536000';

/** The `/*` rule of public/_headers, which only reaches static assets. */
const SECURITY_HEADERS: [string, string][] = [
	['Strict-Transport-Security', HSTS],
	['Content-Security-Policy', "frame-ancestors 'none'"],
	['X-Frame-Options', 'DENY'],
	['X-Content-Type-Options', 'nosniff'],
	['Referrer-Policy', 'strict-origin-when-cross-origin'],
	['Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'],
];

/** Add SECURITY_HEADERS to an Astro response (its headers may be immutable). */
function secure(response: Response): Response {
	const secured = new Response(response.body, response);
	for (const [name, value] of SECURITY_HEADERS) {
		// On-demand pages already carry Astro's script/style CSP: a second
		// policy is enforced alongside it, so append instead of replacing.
		const current = secured.headers.get(name);
		if (current === null) secured.headers.set(name, value);
		else if (name === 'Content-Security-Policy' && !current.includes(value)) secured.headers.append(name, value);
	}
	return secured;
}

// Keep Astro out of the redirect, landing and JSON paths, even on a cold start.
async function render(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
	const { handle } = await import('@astrojs/cloudflare/handler');
	return secure(await handle(request, env, ctx));
}

async function weeklyStats(): Promise<Response> {
	try {
		const stats = await getStats(allTrackableSlugs);
		return secure(Response.json(stats, {
			headers: { 'Cache-Control': 'public, max-age=30, stale-while-revalidate=60' },
		}));
	} catch (err) {
		console.error('[analytics] stats failed', err);
		return secure(new Response(null, { status: 500, headers: { 'Cache-Control': 'no-store' } }));
	}
}

// Only share completion signals within an isolate. Each request reads its own
// response stream, and the first caller can stream while the cache is filled.
const filling = new Map<string, Promise<void>>();

async function cachedStats(key: string, load: () => Promise<Response>, ctx: ExecutionContext): Promise<Response> {
	const cache = await caches.open('ssr');
	const hit = await cache.match(key);
	if (hit) return hit;

	const pending = filling.get(key);
	if (pending) {
		await pending;
		const fresh = await cache.match(key);
		if (fresh) return fresh;
		// A redirect, failed render or failed cache write must not block a retry.
		return load();
	}

	const response = load();
	const fill = response.then((res) => {
		if (res.status === 200 && /\bmax-age=\d/.test(res.headers.get('Cache-Control') ?? '')) {
			return cache.put(key, res.clone());
		}
	}).catch((err) => console.error('[analytics] cache fill failed', err))
		.finally(() => filling.delete(key));
	filling.set(key, fill);
	ctx.waitUntil(fill);
	return response;
}

/**
 * Worker entrypoint. Static files never get here (the assets layer answers
 * them for free), so this only sees short links, on-demand routes and the
 * landings listed in `assets.run_worker_first`.
 */
export default {
	async fetch(request, env, ctx) {
		const { method } = request;
		const { pathname, origin } = new URL(request.url);

		if (method === 'GET' || method === 'HEAD') {
			// Hot path: answer the 302 without booting Astro's router and count
			// the click after the response is sent.
			const slug = pathname.slice(1).replace(/\/$/, '');
			const destination = redirects.get(slug);
			if (destination) {
				if (method === 'GET') {
					ctx.waitUntil(
						recordClick(slug).catch((err) => console.error('[analytics] track failed', slug, err)),
					);
				}
				// YouTube links open the native app on phones and tablets.
				const appPage = openInYouTubeApp(destination, request);
				if (appPage) return secure(appPage);

				// Most visitors only ever see this 302: it carries HSTS too.
				return new Response(null, {
					status: 302,
					headers: { Location: destination, 'Strict-Transport-Security': HSTS },
				});
			}

			// Landings: count the visit here, then serve their static HTML. There
			// is no public tracking endpoint, so nothing outside can add clicks.
			if (specialLandingSlugs.has(slug)) {
				if (method === 'GET') {
					ctx.waitUntil(
						recordClick(slug).catch((err) => console.error('[analytics] track failed', slug, err)),
					);
				}
				return env.ASSETS.fetch(request);
			}

			// Ignore query strings. Only the API aliases share a key: HTML contains a canonical URL.
			const isApi = pathname === STATS_API || pathname === '/api/stats/';
			if (isApi || STATS_PAGE.test(pathname)) {
				const key = origin + (isApi ? STATS_API : pathname);
				const response = await cachedStats(key, isApi ? weeklyStats : () => {
					// A cold HEAD also fills the GET cache with a complete page.
					const get = method === 'HEAD' ? new Request(request, { method: 'GET' }) : request;
					return render(get, env, ctx);
				}, ctx);
				return method === 'HEAD' ? new Response(null, response) : response;
			}
		}

		return render(request, env, ctx);
	},
} satisfies ExportedHandler<Env>;
