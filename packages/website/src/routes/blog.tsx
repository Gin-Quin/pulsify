import type { RouteSectionProps } from "@solidjs/router";
import { For, Show } from "solid-js";
import { articles, formatDate } from "~/components/articles";
import blog from "~/components/Blog.module.css";
import docs from "~/components/Docs.module.css";
import { SITE_URL } from "~/components/links";
import { Seo } from "~/components/Seo";
import { Sky } from "~/components/Sky";

/** Blog shell: wide grid on /blog, focused prose column on each article. */
export default function BlogRoot(props: RouteSectionProps) {
	const article = () =>
		articles.find(
			(entry) => entry.path === props.location.pathname.replace(/\/$/, ""),
		);
	const related = () => {
		const index = articles.findIndex(
			(entry) => entry.path === props.location.pathname.replace(/\/$/, ""),
		);
		if (index === -1) return [];
		return [1, 2]
			.filter((offset) => offset < articles.length)
			.map((offset) => articles[(index + offset) % articles.length]!);
	};
	return (
		<Sky>
			<main>
				<Show when={article()} fallback={props.children}>
					{(entry) => (
						<>
							<script
								type="application/ld+json"
								innerHTML={JSON.stringify({
									"@context": "https://schema.org",
									"@type": "TechArticle",
									headline: entry().title,
									description: entry().description,
									datePublished: entry().date,
									image: `${SITE_URL}${entry().image}`,
									url: `${SITE_URL}${entry().path}`,
									publisher: {
										"@type": "Organization",
										name: "Pulsify",
										url: SITE_URL,
									},
								})}
							/>
							<article class={`${docs.content} ${blog.article}`}>
								<Seo
									title={`${entry().title} · Pulsify`}
									description={entry().description}
									image={entry().image}
									publishedTime={entry().date}
								/>
								<a href="/blog" class={blog.back}>
									← All articles
								</a>
								<h1>{entry().title}</h1>
								<p class={blog.meta}>
									<time datetime={entry().date}>
										{formatDate(entry().date)}
									</time>{" "}
									· {entry().readingTime}
								</p>
								<figure class={blog.cover}>
									<img
										src={entry().image}
										alt={entry().imageAlt}
										width="1536"
										height="864"
									/>
								</figure>
								{props.children}
								<Show when={related().length > 0}>
									<aside class={blog.more} aria-label="More articles">
										<h2>More from the Pulsify blog</h2>
										<ul class={blog.moreList}>
											<For each={related()}>
												{(item) => (
													<li>
														<a href={item.path} class={blog.moreCard}>
															<div class={blog.moreThumb}>
																<img
																	src={item.image}
																	alt={item.imageAlt}
																	width="1536"
																	height="864"
																	loading="lazy"
																/>
															</div>
															<div class={blog.moreBody}>
																<strong>{item.title}</strong>
																<span>{item.readingTime}</span>
															</div>
														</a>
													</li>
												)}
											</For>
										</ul>
									</aside>
								</Show>
							</article>
						</>
					)}
				</Show>
			</main>
		</Sky>
	);
}
