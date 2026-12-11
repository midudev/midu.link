import { env } from 'cloudflare:workers';

type Row = Record<string, unknown>;

/** Daily click counters. Created on first use, so a new database needs no setup. */
const SCHEMA = [
	`CREATE TABLE IF NOT EXISTS clicks_daily (
		slug TEXT NOT NULL,
		day  TEXT NOT NULL,
		count INTEGER NOT NULL DEFAULT 0,
		PRIMARY KEY (slug, day)
	)`,
	// `getStats` filters by day only; without this it scans the whole table.
	'CREATE INDEX IF NOT EXISTS clicks_daily_day ON clicks_daily (day)',
];

/**
 * Run a statement on the D1 binding and return its rows. If the table is
 * missing (a fresh database, local or remote), create the schema and retry in
 * the same batch: the happy path stays a single query.
 */
async function query<T = Row>(sql: string, ...args: string[]): Promise<T[]> {
	const statement = env.DB.prepare(sql).bind(...args);
	try {
		return (await statement.all<T>()).results;
	} catch (err) {
		if (!String(err).includes('no such table')) throw err;
		const results = await env.DB.batch<T>([...SCHEMA.map((ddl) => env.DB.prepare(ddl)), statement]);
		return results.at(-1)!.results;
	}
}

/** UTC calendar day as YYYY-MM-DD. */
export function utcDay(date = new Date()): string {
	return date.toISOString().slice(0, 10);
}

/**
 * Increment today's click counter for a slug. Meant for `waitUntil`: the
 * caller decides how to handle a rejection.
 */
export async function recordClick(slug: string): Promise<void> {
	await query(
		`
			INSERT INTO clicks_daily (slug, day, count)
			VALUES (?, ?, 1)
			ON CONFLICT(slug, day) DO UPDATE SET count = count + 1
		`,
		slug,
		utcDay(),
	);
}

export type DayCount = { day: string; count: number };

export type SlugStats = {
	/** Last 7 UTC days, oldest → newest (always length 7). */
	days: DayCount[];
	/** Clicks today (UTC). */
	today: number;
	/** Sum of the last 7 UTC days. */
	week: number;
};

/** Last N UTC day keys, oldest first. */
export function lastNDays(n: number, from = new Date()): string[] {
	const days: string[] = [];
	for (let i = n - 1; i >= 0; i--) {
		const d = new Date(from);
		d.setUTCDate(d.getUTCDate() - i);
		days.push(utcDay(d));
	}
	return days;
}

/**
 * Fetch last-7-day stats for every slug that has data (or for the given list).
 */
export async function getStats(slugs?: string[]): Promise<Record<string, SlugStats>> {
	const window = lastNDays(7);
	// D1 returns at most seven rows. The day index also supplies the grouping order.
	const rows = await query<{ day: string; counts: string }>(
		`
			SELECT day, json_group_object(slug, count) AS counts
			FROM clicks_daily
			WHERE day BETWEEN ? AND ?
			GROUP BY day
		`,
		window[0]!,
		window.at(-1)!,
	);

	const byDay = new Map<string, Record<string, number>>();
	for (const row of rows) byDay.set(row.day, JSON.parse(row.counts));

	const counts = window.map((day) => byDay.get(day));
	const targets = slugs ?? new Set(counts.flatMap((row) => row ? Object.keys(row) : []));
	const out: Record<string, SlugStats> = Object.create(null);

	for (const slug of targets) {
		const days = window.map((day, i) => {
			const row = counts[i];
			return { day, count: row && Object.hasOwn(row, slug) ? row[slug]! : 0 };
		});
		out[slug] = {
			days,
			today: days.at(-1)!.count,
			week: days.reduce((sum, d) => sum + d.count, 0),
		};
	}

	return out;
}

export type SlugAnalytics = {
	/** Last 30 UTC days, oldest → newest, including days with no clicks. */
	days: DayCount[];
	today: number;
	week: number;
	month: number;
	/** All-time total clicks recorded for this slug. */
	total: number;
	/** First day with any clicks, if any. */
	firstDay: string | null;
	/** Day with the highest click count. */
	peak: DayCount | null;
};

type AnalyticsRow = {
	firstDay: string | null;
	total: number;
	peakDay: string | null;
	peakCount: number | null;
	recent: string;
};

/** Keep the full history in D1 and return only the 30 daily counts used by the page. */
export async function getSlugAnalytics(slug: string): Promise<SlugAnalytics> {
	const window = lastNDays(30);
	// Resolve ties with the earliest peak day, just like the original chronological scan.
	const rows = await query<AnalyticsRow>(
		`
			WITH summary AS (
				SELECT MIN(day) AS firstDay, COALESCE(SUM(count), 0) AS total, MAX(count) AS peakCount,
					json_group_object(day, count) FILTER (WHERE day BETWEEN ? AND ?) AS recent
				FROM clicks_daily
				WHERE slug = ?
			)
			SELECT summary.*, (
				SELECT MIN(day) FROM clicks_daily
				WHERE slug = ? AND count = summary.peakCount
			) AS peakDay
			FROM summary
		`,
		window[0]!,
		window.at(-1)!,
		slug,
		slug,
	);

	// The aggregate always returns one row, even for a slug without clicks.
	const { firstDay, total, peakDay, peakCount, recent } = rows[0]!;
	const counts: Record<string, number> = JSON.parse(recent);
	const days = window.map((day) => ({ day, count: counts[day] ?? 0 }));
	const sum = (total: number, day: DayCount) => total + day.count;

	return {
		days,
		today: days.at(-1)!.count,
		week: days.slice(-7).reduce(sum, 0),
		month: days.reduce(sum, 0),
		total,
		firstDay,
		peak: peakDay && peakCount !== null ? { day: peakDay, count: peakCount } : null,
	};
}
