import { createSignal, Show } from "solid-js";
import { Icon } from "./Icon";
import { account, message } from "./client";

/** The dashboard's emailed-code sign-in, so Studio opens on its own. */
export function SignIn(props: { expired: boolean; signedIn: () => void }) {
	const [email, setEmail] = createSignal("");
	const [sentTo, setSentTo] = createSignal("");
	const [code, setCode] = createSignal("");
	const [error, setError] = createSignal("");
	const [busy, setBusy] = createSignal(false);
	async function run(event: SubmitEvent, work: () => Promise<void>) {
		event.preventDefault();
		setBusy(true);
		setError("");
		try {
			await work();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<div class="sign-in">
			<Show
				when={sentTo()}
				fallback={
					<form
						onSubmit={(e) =>
							run(e, async () => {
								await account("login", { email: email().trim() });
								setCode("");
								setSentTo(email().trim());
							})
						}
					>
						<Show when={props.expired}>
							<p class="problem">
								That sign-in link is invalid or expired. Ask for a new code.
							</p>
						</Show>
						<p>Sign in with the email of your Pulsify Cloud account.</p>
						<input
							type="email"
							aria-label="Email"
							autocomplete="email"
							placeholder="you@example.com"
							required
							value={email()}
							onInput={(e) => setEmail(e.currentTarget.value)}
						/>
						<button class="primary" type="submit" disabled={busy()}>
							{busy() ? "Sending code…" : "Email me a code"}
							<Icon name="arrow" />
						</button>
					</form>
				}
			>
				<form
					onSubmit={(e) =>
						run(e, async () => {
							await account("code", { email: sentTo(), code: code() });
							props.signedIn();
						})
					}
				>
					<p>
						If <strong>{sentTo()}</strong> is a valid address, a code is on its
						way. Type it below or open the link in the email.
					</p>
					<input
						type="text"
						aria-label="Code"
						inputmode="numeric"
						autocomplete="one-time-code"
						pattern="[0-9]{6}"
						maxlength="6"
						placeholder="123456"
						required
						value={code()}
						onInput={(e) => setCode(e.currentTarget.value.trim())}
					/>
					<button class="primary" type="submit" disabled={busy()}>
						{busy() ? "Signing in…" : "Sign in"}
						<Icon name="arrow" />
					</button>
					<button
						class="link"
						type="button"
						onClick={() => {
							setError("");
							setSentTo("");
						}}
					>
						Use another address
					</button>
				</form>
			</Show>
			<Show when={error()}>
				<p class="problem" role="alert">
					{error()}
				</p>
			</Show>
		</div>
	);
}
