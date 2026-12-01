// The address is never in the HTML or the bundle as a whole: it is assembled
// when the visitor interacts with the link, which keeps scrapers from reading it.
const address = () => ["matthieu.gindre", "pulsify.cloud"].join("@");

export function ContactLink(props: { children?: string }) {
	const reveal = (link: HTMLAnchorElement) => {
		link.href = `mailto:${address()}`;
	};
	return (
		<a
			href="#contact"
			onPointerEnter={(event) => reveal(event.currentTarget)}
			onFocus={(event) => reveal(event.currentTarget)}
			onClick={(event) => reveal(event.currentTarget)}
		>
			{props.children ?? "Contact us"}
		</a>
	);
}
