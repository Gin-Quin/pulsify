import { For, Show } from "solid-js";
import { articles, formatDate } from "~/components/articles";
import blog from "~/components/Blog.module.css";
import { Seo } from "~/components/Seo";

export default function Blog() {
	const latest = () => articles[0];
	const rest = () => articles.slice(1);
	return (
		<div class={blog.index}>
			<Seo
				title="Blog · Pulsify"
				description="Articles about Pulsify: typed CRDTs, local-first architecture, per-user database scalability and benchmarks."
			/>
			<header class={blog.header}>
				<p class={blog.eyebrow}>Blog</p>
				<h1 class={blog.title}>
					Building{" "}
					<span class={blog.gradient}>local-first and collaborative apps.</span>
				</h1>
				<p class={blog.lead}>
					Deep dives on typed CRDTs, local-first synchronization, benchmarks and
					building Pulsify Cloud.
				</p>
			</header>
			<Show
				when={latest()}
				fallback={<p class={blog.lead}>No articles yet. Come back soon.</p>}
			>
				{(featured) => (
					<article class={blog.featured}>
						<a href={featured().path} class={blog.featuredLink}>
							<div class={blog.featuredMedia}>
								<img
									src={featured().image}
									alt={featured().imageAlt}
									width="1536"
									height="864"
								/>
							</div>
							<div class={blog.featuredBody}>
								<span class={blog.meta}>
									<span class={blog.badge}>Latest</span>
									<time datetime={featured().date}>
										{formatDate(featured().date)}
									</time>
									<span>·</span>
									<span>{featured().readingTime}</span>
								</span>
								<h2 class={blog.featuredTitle}>{featured().title}</h2>
								<p class={blog.featuredDesc}>{featured().description}</p>
								<span class={blog.readMore}>Read article →</span>
							</div>
						</a>
					</article>
				)}
			</Show>
			<Show when={rest().length > 0}>
				<div class={blog.grid}>
					<For each={rest()}>
						{(entry) => (
							<article class={blog.card}>
								<a href={entry.path} class={blog.cardLink}>
									<div class={blog.cardMedia}>
										<img
											src={entry.image}
											alt={entry.imageAlt}
											width="1536"
											height="864"
											loading="lazy"
										/>
									</div>
									<div class={blog.cardBody}>
										<span class={blog.meta}>
											<time datetime={entry.date}>
												{formatDate(entry.date)}
											</time>
											<span>·</span>
											<span>{entry.readingTime}</span>
										</span>
										<h2 class={blog.cardTitle}>{entry.title}</h2>
										<p class={blog.cardDesc}>{entry.description}</p>
									</div>
								</a>
							</article>
						)}
					</For>
				</div>
			</Show>
		</div>
	);
}
