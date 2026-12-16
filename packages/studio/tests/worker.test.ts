import { expect, test } from "bun:test";
import { encodeMessage } from "pulsify-core";
import { makeSample } from "../src/sample";
import type { Request } from "../src/worker";
import type { Inspection } from "../src/engine";

test("the definitions module shares the worker's codec and reveals an existing typed document", async () => {
	const worker = new Worker(new URL("../src/worker.ts", import.meta.url).href);
	const send = (input: Request) =>
		new Promise<unknown>((resolve, reject) => {
			worker.onmessage = (e) =>
				e.data.error ? reject(Error(e.data.error)) : resolve(e.data.result);
			worker.onerror = (e) => reject(Error(e.message));
			worker.postMessage({ input, key: 1 });
		});
	try {
		const id = "settings";
		const { rows, vv } = makeSample().get(id)!;
		const frame = encodeMessage({
			kind: 2,
			docId: id,
			vv,
			rows,
			found: true,
			complete: true,
			requestId: 1,
		});
		const data = new ArrayBuffer(4 + frame.length);
		new DataView(data).setUint32(0, frame.length);
		new Uint8Array(data, 4).set(frame);
		const read = () => send({ op: "open", id, data }) as Promise<Inspection>;
		expect((await read()).fields).toBeUndefined();
		expect(
			await send({
				op: "import",
				source:
					'import {definePulse,object} from "pulsify-core"; export const Preferences=definePulse("Preferences", object({theme:"string",locale:"string",weeklyDigest:"boolean"})).materialize();',
			}),
		).toEqual(["Preferences"]);
		expect((await read()).data).toMatchObject({ theme: "Midnight" });
	} finally {
		worker.terminate();
	}
});
