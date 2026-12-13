import { createMemo, For, Show } from "solid-js";
import {
	formatScore,
	rankScore,
	type ComparisonColumn,
	type ComparisonRow,
} from "~/data/benchmarks";
import styles from "./Benchmarks.module.css";

/** An info button whose bubble is placed in viewport coordinates, so the scrolling table cannot clip it. */
export function Info(props: { text: string; fail?: boolean }) {
	let bubble!: HTMLSpanElement;
	const place = (event: { currentTarget: HTMLElement }) => {
		const box = event.currentTarget.getBoundingClientRect();
		bubble.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - bubble.offsetWidth - 8))}px`;
		bubble.style.top = `${box.bottom + 8}px`;
	};
	return (
		<button
			type="button"
			class={styles.info}
			classList={{ [styles.fail]: props.fail }}
			aria-label={props.text}
			onMouseEnter={place}
			onFocus={place}
		>
			{props.fail ? "!" : "i"}
			<span ref={bubble} aria-hidden="true">
				{props.text}
			</span>
		</button>
	);
}

/** A row of mutually exclusive options, all visible at once. */
export function Choice<T extends string | number>(props: {
	label: string;
	help?: string;
	value: T;
	options: [T, string][];
	onChange: (value: T) => void;
}) {
	return (
		<fieldset class={styles.choice}>
			<legend>
				{props.label}
				<Show when={props.help}>{(help) => <Info text={help()} />}</Show>
			</legend>
			<div>
				<For each={props.options}>
					{([value, label]) => (
						<label>
							<input
								type="radio"
								name={props.label}
								checked={props.value === value}
								onChange={() => props.onChange(value)}
							/>
							{label}
						</label>
					)}
				</For>
			</div>
		</fieldset>
	);
}

export function BenchmarkTable(props: {
	caption: string;
	unit: string;
	columns: ComparisonColumn[];
	rows: ComparisonRow[];
	direction?: "lower" | "higher";
	/** Keep `columns` in the given order instead of ranking them by this table's values. */
	fixedOrder?: boolean;
	/** A caveat about the whole table, shown in an info bubble after the caption. */
	note?: string;
}) {
	// Keep Pulsify first, then sort the other engines by their unrounded mean.
	const columns = createMemo(() =>
		props.fixedOrder
			? props.columns
			: props.columns
					.map((column) => {
						const values = props.rows
							.map((row) => row.values[column.id]?.value)
							.filter(
								(value): value is number =>
									value !== undefined && Number.isFinite(value),
							);
						return {
							column,
							mean: values.length
								? values.reduce((sum, value) => sum + value, 0) / values.length
								: undefined,
						};
					})
					.sort((a, b) => {
						if (a.column.id === b.column.id) return 0;
						if (a.column.id === "pulsify") return -1;
						if (b.column.id === "pulsify") return 1;
						if (a.mean === undefined) return b.mean === undefined ? 0 : 1;
						if (b.mean === undefined) return -1;
						return props.direction === "higher"
							? b.mean - a.mean
							: a.mean - b.mean;
					})
					.map(({ column }) => column),
	);
	return (
		<div
			class={styles.tableWrap}
			role="region"
			aria-label={props.caption}
			tabindex="0"
		>
			<table class={styles.table}>
				<caption>
					{props.caption}
					<Show when={props.note}>{(note) => <Info text={note()} />}</Show>{" "}
					<span>
						{props.unit} · {props.direction === "higher" ? "higher" : "lower"}{" "}
						is better
					</span>
				</caption>
				<thead>
					<tr>
						<th scope="col">Scenario</th>
						<For each={columns()}>
							{(column) => (
								<th scope="col" data-engine={column.id}>
									{column.label}
									<Show when={column.help}>
										{(help) => <Info text={help()} />}
									</Show>
									<small>{column.detail}</small>
								</th>
							)}
						</For>
					</tr>
				</thead>
				<tbody>
					<For each={props.rows}>
						{(row) => (
							<tr>
								<th scope="row">
									{row.label}
									<Show when={row.help}>
										{(help) => <Info text={help()} />}
									</Show>
									<small>{row.detail}</small>
								</th>
								<For each={columns()}>
									{(column) => {
										const cell = () => row.values[column.id];
										const rank = () =>
											rankScore(
												cell()?.value,
												props.columns.map((col) => row.values[col.id]?.value),
												props.direction,
											);
										return (
											<td
												data-rank={rank()}
												data-failed={cell()?.failed ? "true" : undefined}
											>
												<Show
													when={cell()?.value !== undefined}
													fallback={
														<span class={styles.missing}>
															—
															<Show when={cell()?.missing}>
																<small>{cell()?.missing}</small>
															</Show>
														</span>
													}
												>
													{formatScore(cell()!.value!)}
													<Show when={cell()?.failed}>
														{(failed) => <Info fail text={failed()} />}
													</Show>
													<Show when={cell()?.detail}>
														<small>{cell()?.detail}</small>
													</Show>
												</Show>
											</td>
										);
									}}
								</For>
							</tr>
						)}
					</For>
				</tbody>
			</table>
		</div>
	);
}
