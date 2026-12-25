/** YouTube Music and Studio are separate apps, so they are left out. */
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com']);

/** Crawlers with a mobile User-Agent (Googlebot) must keep getting the 302. */
const BOT = /bot|crawl|spider|facebookexternalhit/i;

type Platform = 'android' | 'ios';

function detectPlatform(userAgent: string): Platform | null {
	if (BOT.test(userAgent)) return null;
	if (/android/i.test(userAgent)) return 'android';
	if (/iphone|ipad|ipod/i.test(userAgent)) return 'ios';
	return null;
}

/**
 * www.youtube.com URL without the scheme, or null for any other site. Video
 * URLs (youtu.be, live, shorts, embed) become `/watch`, as the app deep links
 * expect; the rest of the parameters (`t`, `list`) are kept.
 */
function appPath(destination: string): string | null {
	const { hostname, pathname, searchParams } = new URL(destination);
	const isShort = hostname === 'youtu.be';
	if (!isShort && !YOUTUBE_HOSTS.has(hostname)) return null;

	const id = isShort ? pathname.slice(1) : pathname.match(/^\/(?:live|shorts|embed)\/([\w-]+)/)?.[1];
	if (id) searchParams.set('v', id);
	const query = searchParams.size ? `?${searchParams}` : '';
	return `www.youtube.com${id ? '/watch' : pathname}${query}`;
}

function appUrl(platform: Platform, path: string): string {
	if (platform === 'ios') return `youtube://${path}`;
	const fallback = encodeURIComponent(`https://${path}`);
	return `intent://${path}#Intent;package=com.google.android.youtube;scheme=https;S.browser_fallback_url=${fallback};end`;
}

const escapeAttribute = (value: string) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');

const page = (app: string, web: string, nonce: string) => `<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0a0a0a">
<title>Abriendo YouTube… · midu.link</title>
<style nonce="${nonce}">
body { margin: 0; min-height: 100dvh; display: grid; place-content: center; justify-items: center; gap: 1rem; background: #0a0a0a; color: #ededed; font: 1rem ui-monospace, Menlo, monospace; text-align: center; }
p { margin: 0; }
a { padding: .75rem; color: #a78bfa; font-size: .85rem; }
.loader { width: 2.5rem; height: 2.5rem; box-sizing: border-box; border: 3px solid #1e1e1e; border-top-color: #a78bfa; border-radius: 50%; animation: spin .8s linear infinite; }
@keyframes spin { to { rotate: 1turn; } }
@media (prefers-reduced-motion: reduce) { .loader { animation: none; } }
</style>
</head>
<body>
<div class="loader"></div>
<p>Abriendo YouTube…</p>
<a href="${escapeAttribute(web)}" data-app="${escapeAttribute(app)}">¿No se abre? Ver en la web</a>
<script nonce="${nonce}">
const link = document.querySelector('a');
const start = Date.now();
location.href = link.dataset.app;
// Without the app the page stays visible. A paused timer that fires late means
// the visitor is coming back from the app, so leave them here.
setTimeout(() => {
	if (!document.hidden && Date.now() - start < 2000) location.replace(link.href);
}, 1500);
</script>
</body>
</html>`;

/**
 * Page that opens a YouTube destination in the native app, with the web as a
 * fallback. Null when a plain redirect is the right answer: desktop, crawlers
 * (they read YouTube's own Open Graph tags) and any other destination.
 */
export function openInYouTubeApp(destination: string, request: Request): Response | null {
	const platform = detectPlatform(request.headers.get('User-Agent') ?? '');
	const path = platform && appPath(destination);
	if (!path) return null;

	const nonce = crypto.randomUUID();
	const html = page(appUrl(platform, path), `https://${path}`, nonce);
	return new Response(request.method === 'HEAD' ? null : html, {
		headers: {
			'Content-Type': 'text/html; charset=utf-8',
			// The body depends on the User-Agent and every visit has to be counted.
			'Cache-Control': 'no-store',
			'Content-Security-Policy': `default-src 'none'; img-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
		},
	});
}
