import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
export default defineConfig({
	plugins: [solid()],
	resolve: {
		alias: [
			{
				find: /^pulsify-core$/,
				replacement: new URL("../pulse/source/index.ts", import.meta.url)
					.pathname,
			},
			{
				find: "pulsify-core/protocol",
				replacement: new URL("../pulse/source/protocol.ts", import.meta.url)
					.pathname,
			},
		],
		dedupe: ["solid-js"],
	},
	worker: { format: "es" },
	build: { target: "es2022" },
});
