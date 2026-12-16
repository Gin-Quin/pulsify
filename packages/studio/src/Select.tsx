import { createSignal, For, onCleanup, Show, type JSX } from "solid-js";
import { Icon } from "./Icon";

export type Option<T> = { value: T; label: string };

/** A listbox styled like the rest of Studio, used instead of a native select. */
export function Select<T>(props: {
	label: string;
	value: T;
	options: Option<T>[];
	onChange: (value: T) => void;
	icon?: JSX.Element;
	class?: string;
	disabled?: boolean;
}) {
	const [open, setOpen] = createSignal(false);
	const [active, setActive] = createSignal(0);
	let root!: HTMLDivElement;
	let button!: HTMLButtonElement;
	const current = () => props.options.find((o) => o.value === props.value);
	const outside = (e: PointerEvent) => {
		if (!root.contains(e.target as Node)) setOpen(false);
	};
	document.addEventListener("pointerdown", outside);
	onCleanup(() => document.removeEventListener("pointerdown", outside));
	function show() {
		setActive(Math.max(0, props.options.indexOf(current()!)));
		setOpen(true);
	}
	function pick(index: number) {
		setOpen(false);
		button.focus();
		const option = props.options[index];
		if (option && option.value !== props.value) props.onChange(option.value);
	}
	function key(e: KeyboardEvent) {
		const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
		if (e.key === "Escape" && open()) {
			e.stopPropagation();
			setOpen(false);
		} else if (step) {
			e.preventDefault();
			if (!open()) return show();
			const last = props.options.length - 1;
			setActive((i) => Math.min(last, Math.max(0, i + step)));
		} else if ((e.key === "Enter" || e.key === " ") && open()) {
			e.preventDefault();
			pick(active());
		} else if (e.key === "Tab") setOpen(false);
	}
	return (
		<div
			ref={root}
			class={"select " + (props.class ?? "")}
			classList={{ open: open() }}
			onKeyDown={key}
		>
			{props.icon}
			<button
				ref={button}
				type="button"
				aria-haspopup="listbox"
				aria-expanded={open()}
				aria-label={props.label}
				disabled={props.disabled}
				onClick={() => (open() ? setOpen(false) : show())}
			>
				<span class="clip">{current()?.label}</span>
			</button>
			<Show when={open()}>
				<ul class="menu" role="listbox" aria-label={props.label}>
					<For each={props.options}>
						{(option, i) => (
							<li
								role="option"
								aria-selected={option.value === props.value}
								classList={{ active: active() === i() }}
								onPointerEnter={() => setActive(i())}
								onClick={() => pick(i())}
							>
								<Icon name="check" size={13} />
								{option.label}
							</li>
						)}
					</For>
				</ul>
			</Show>
			<Icon name="down" size={13} />
		</div>
	);
}
