import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	accountId: "599228840df452ef6b4df93a2b67c0ee",
	worker: {
		name: "midu-link",
		compatibilityDate: "2026-11-24",
		entrypoint: "./src/worker.ts",
		observability: {
			enabled: true,
		},
		assets: {
			runWorkerFirst: [
				"/42",
				"/aws-nerdearla",
				"/ia",
				"/mwc",
			],
		},
		domains: [
			"midu.link",
		],
		env: {
			DB: bindings.d1({
				name: "midu-link",
				id: "9e253029-8ea7-4453-ba3b-055a9bb4364b",
			}),
			ASSETS: bindings.assets(),
		},
	},
});
