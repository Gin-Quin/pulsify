import {
	Icon as BrandIcon,
	type IconName,
} from "../../website/src/components/Icon";

const paths = {
	chevron: "m9 6 6 6-6 6",
	down: "m6 9 6 6 6-6",
	back: "M20 12H4m7-7-7 7 7 7",
	search: "M18 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 5 6",
	filter: "M3 5h18l-7 8v6l-4 2v-8z",
	lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
	unlock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0M12 14v3",
	history: "M3 12a9 9 0 1 0 2-6L3 9m0-5v5h5m4-2v5l3 2",
	braces:
		"M8 3H7q-2 0-2 2v5l-2 2 2 2v5q0 2 2 2h1m8-18h1q2 0 2 2v5l2 2-2 2v5q0 2-2 2h-1",
	tree: "M5 4v14h5M5 9h5m3-2h7v4h-7zm0 9h7v4h-7z",
	folder: "M3 6q0-2 2-2h5l2 3h7q2 0 2 2v9q0 2-2 2H5q-2 0-2-2z",
	switch: "m8 9 4-4 4 4m-8 6 4 4 4-4",
	schema: "M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4m-6 4v-4h12v4",
	upload: "M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5",
	collapse: "m8 4 4 4 4-4M8 20l4-4 4 4M4 12h16",
	panel: "M3 4h18v16H3zM10 4v16",
	book: "M12 6C8 3 4 4 2 5v14c3-1 6-2 10 1 4-3 7-2 10-1V5c-3-1-6-2-10 1v14",
	signal: "M3 12h4l3-7 4 14 3-7h4",
};
export type Name = keyof typeof paths | IconName;
export function Icon(props: { name: Name; size?: number }) {
	const size = () => props.size ?? 16;
	if (!(props.name in paths))
		return <BrandIcon name={props.name as IconName} size={size() + "px"} />;
	return (
		<svg
			aria-hidden="true"
			width={size()}
			height={size()}
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.75"
			stroke-linecap="round"
			stroke-linejoin="round"
		>
			<path d={paths[props.name as keyof typeof paths]} />
		</svg>
	);
}
