/**
 * User-Agents of crawlers and link-preview bots. When a link is shared in
 * Slack, X, Discord or WhatsApp, their bots fetch it to build the preview:
 * those requests still get the 302, but they are not clicks.
 */
const BOT_USER_AGENT =
	/googlebot|bingbot|slackbot|twitterbot|facebookexternalhit|discordbot|whatsapp|telegrambot|linkedinbot/i;

/** Whether the request comes from a known crawler or preview bot. */
export function isBot(userAgent: string | null): boolean {
	return userAgent !== null && BOT_USER_AGENT.test(userAgent);
}
