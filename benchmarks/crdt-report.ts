export type ComparisonReport = {
	schemaVersion: number;
	suite: string;
	generatedAt: string;
	commit: string;
	dirty: boolean;
	/** The runtime of the main tables. */
	defaultRuntime: string;
	environment: {
		runtimes: Record<string, string>;
		loroBackends: Record<string, string>;
		codec: string;
		jsonJoy: string;
		yjs: string;
		loro: string;
		platform: string;
		release: string;
		arch: string;
		cpu: string | undefined;
		cores: number;
	};
	parameters: {
		samples: number;
		warmup: number;
		quick: boolean;
		filter: string;
		seed: number;
		fixtureVersion: number;
		defaultYjsFormat: string;
		gcBeforeSamples: boolean;
		ordering: string;
		timer: string;
		aged: { peers: number; rounds: number; edits: number; items: number };
		pulsifyEngine?: string;
		pulsifySchema?: string;
	};
	descriptions: Record<string, string>;
	results: {
		name: string;
		runtime: string;
		scenario: string;
		participant: string;
		iterations: number;
		states: number;
		samples: number;
		sampleMeanUs: { median: number; p95: number; min: number; max: number };
		opsPerSecond: number;
		metrics?: Record<string, number>;
	}[];
	memory: Record<string, number>;
};
// ponytail: the saved reference is named by hand; point it at the next campaign.
const baseline = "baselines/crdt-runtimes-20261208.json";
const runtimeNames: Record<string, string> = {
	chrome: "Chrome Headless (V8)",
	node: "Node (V8)",
	bun: "Bun (JavaScriptCore)",
};
const participants = ["pulsify", "json-joy", "yjs-v2", "loro", "yjs-v1"];
const header = [
	"| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |",
	"| --- | ---: | ---: | ---: | ---: | ---: |",
];
const number = (value: number) => value.toFixed(2);
const format = (value: number | undefined) =>
	value === undefined ? "—" : number(value);
const integer = (value: number | undefined) =>
	value === undefined ? "—" : Math.round(value).toLocaleString("fr-FR");

export function renderComparison(report: ComparisonReport): string {
	const { environment: env, parameters, defaultRuntime } = report;
	const runtimes = Object.keys(env.runtimes);
	const find = (runtime: string, scenario: string, participant: string) =>
		report.results.find(
			(result) =>
				result.runtime === runtime &&
				result.scenario === scenario &&
				result.participant === participant,
		);
	const time = (
		scenario: string,
		participant: string,
		runtime = defaultRuntime,
	) => find(runtime, scenario, participant)?.sampleMeanUs.median;
	const bytes = (scenario: string, participant: string) =>
		find(defaultRuntime, scenario, participant)?.metrics?.["bytes"];
	const scenarios = [
		...new Set(
			report.results
				.filter((result) => !result.scenario.startsWith("proxy-overhead/"))
				.map((result) => result.scenario),
		),
	];
	const timeTable = (runtime: string) => [
		...header,
		...scenarios.map(
			(scenario) =>
				`| \`${scenario}\` | ${participants.map((participant) => format(time(scenario, participant, runtime))).join(" | ")} |`,
		),
	];
	const sizes = [
		...header,
		...scenarios
			.filter((scenario) =>
				participants.some(
					(participant) => bytes(scenario, participant) !== undefined,
				),
			)
			.map(
				(scenario) =>
					`| \`${scenario}\` | ${participants.map((participant) => format(bytes(scenario, participant))).join(" | ")} |`,
			),
	];
	// Payload bytes must not depend on the runtime: the same code encodes the same edits.
	const differingBytes = report.results.filter((result) => {
		const reference = bytes(result.scenario, result.participant);
		return (
			result.metrics?.["bytes"] !== undefined &&
			reference !== undefined &&
			result.metrics["bytes"] !== reference
		);
	});
	const { aged } = parameters;
	const session = `${aged.peers}-peers`;
	/** The aged session's table, for `aged` or `aged-versioned`; the latter adds the halfway checkout. */
	const agedTable = (name: string, variants: string[], checkout = false) => [
		`| Variante | Items finaux | Octets échangés pendant la session | Export complet (octets) | Rattrapage (octets) | Session (µs) | Export (µs) | Chargement + vue (µs) | Rattrapage (µs) |${checkout ? " Version passée (µs) |" : ""}`,
		`| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |${checkout ? " ---: |" : ""}`,
		...variants.map(
			(participant) =>
				`| ${participant} | ${integer(find(defaultRuntime, `${name}-encode/${session}`, participant)?.metrics?.["items"])} | ${integer(bytes(`${name}-session/${session}`, participant))} | ${integer(bytes(`${name}-encode/${session}`, participant))} | ${integer(bytes(`${name}-catch-up/${session}`, participant))} | ${integer(time(`${name}-session/${session}`, participant))} | ${integer(time(`${name}-encode/${session}`, participant))} | ${integer(time(`${name}-load+materialize/${session}`, participant))} | ${integer(time(`${name}-catch-up/${session}`, participant))} |${checkout ? ` ${integer(time(`${name}-checkout/${session}`, participant))} |` : ""}`,
		),
	];
	const agedRows = agedTable("aged", [...participants, "loro-shallow"]);
	const versionedRows = agedTable(
		"aged-versioned",
		["pulsify", "json-joy", "loro"],
		true,
	);
	const pairs: [string, string, string][] = [
		["Écriture scalaire", "mutate/history-0", "batch-mutate/100"],
		["Ajout d'objet", "list-append/10", "batch-append/100"],
		[
			"Import de 16 deltas",
			"upstream-map-conflict/16-peers",
			"upstream-map-conflict-batch/16-peers",
		],
	];
	const batches = [
		"| Opération | Moteur | Une par une (µs) | En lot (µs) | Gain du lot |",
		"| --- | --- | ---: | ---: | ---: |",
		...pairs.flatMap(([label, single, batch]) =>
			participants.slice(0, 4).map((participant) => {
				const one = time(single, participant);
				const many = time(batch, participant);
				return `| ${label} | ${participant} | ${format(one)} | ${format(many)} | ${one && many ? `${number(one / many)}×` : "—"} |`;
			}),
		),
	];
	const materialization = [
		"| Moteur | Import seul (µs) | Import + vue JSON (µs) | Part de la vue JSON |",
		"| --- | ---: | ---: | ---: |",
		...participants.slice(0, 4).map((participant) => {
			const load = time("initial-load/1000", participant);
			const full = time("initial-load+materialize/1000", participant);
			return `| ${participant} | ${format(load)} | ${format(full)} | ${load && full ? `${Math.round((1 - load / full) * 100)} %` : "—"} |`;
		}),
	];
	const layerScenarios = [
		...new Set(
			report.results
				.filter((result) => result.scenario.startsWith("proxy-overhead/"))
				.map((result) => result.scenario),
		),
	];
	const overhead = [
		"| Scénario | json-joy natif | Pipeline Pulsify sans proxy | Pulsify avec proxy | Écart proxy − pipeline |",
		"| --- | ---: | ---: | ---: | ---: |",
		...layerScenarios.map((scenario) => {
			const native = time(scenario, "native-json-joy");
			const direct = time(scenario, "pulsify-direct");
			const proxy = time(scenario, "pulsify-proxy");
			return `| \`${scenario}\` | ${format(native)} | ${format(direct)} | ${format(proxy)} | ${direct === undefined || proxy === undefined ? "—" : number(proxy - direct)} |`;
		}),
	];
	const all = [
		"| Runtime | Scénario | Variante | Échantillons | États × itérations | Médiane µs/op | p95 des moyennes µs/op | Min µs/op | Max µs/op | Octets/op |",
		"| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
		...report.results.map(
			(result) =>
				`| ${result.runtime} | \`${result.scenario}\` | ${result.participant} | ${result.samples} | ${result.states} × ${result.iterations} | ${number(result.sampleMeanUs.median)} | ${number(result.sampleMeanUs.p95)} | ${number(result.sampleMeanUs.min)} | ${number(result.sampleMeanUs.max)} | ${format(result.metrics?.["bytes"])} |`,
		),
	];
	const layerMutation = "proxy-overhead/mutate-history-0";
	const nativeMutation = time(layerMutation, "native-json-joy");
	const directMutation = time(layerMutation, "pulsify-direct");
	const proxyMutation = time(layerMutation, "pulsify-proxy");
	const interpretation =
		nativeMutation && directMutation && proxyMutation
			? `Sur la mutation scalaire sans historique préparé, l’API publique Pulsify prend ${number(proxyMutation / nativeMutation)} fois le temps de json-joy natif. L'écart proxy − pipeline est de ${number(proxyMutation - directMutation)} µs, soit ${number(((proxyMutation - directMutation) / directMutation) * 100)} % du pipeline sans proxy. Le moteur Pulsify sans proxy prend ${number(directMutation / nativeMutation)} fois le temps natif : ce scénario distingue le coût du chemin public et celui de la mutation interne. Cette décomposition concerne le champ scalaire mis en cache, pas toutes les opérations de listes ou la création des vues.`
			: "";
	const defaultName = runtimeNames[defaultRuntime] ?? defaultRuntime;
	const others = runtimes.filter((runtime) => runtime !== defaultRuntime);
	return `# Pulsify, json-joy, Yjs et Loro : comparaison dans Chrome, Node et Bun

Ce fichier est généré par \`bun run bench:crdt\`. Les données brutes sont dans le JSON indiqué par \`--output\` (par défaut \`benchmarks/results/crdt-comparison.json\`). La référence complète conservée est [${baseline}](${baseline}).

Les tableaux principaux viennent de **${defaultName}**, le runtime par défaut : une application collaborative tourne d'abord dans un navigateur. La même suite est mesurée sous ${others.map((runtime) => runtimeNames[runtime] ?? runtime).join(" et ") || "aucun autre runtime"} ; le moteur JavaScript, la frontière WASM et le GC changent d'un runtime à l'autre, et les classements aussi.

## Environnement et protocole

- ${env.cpu}, ${env.arch}, ${env.platform} ${env.release}, ${env.cores} cœurs.
${runtimes.map((runtime) => `- ${runtimeNames[runtime] ?? runtime} : ${env.runtimes[runtime]}, Loro ${env.loroBackends[runtime]}.`).join("\n")}
- codec ${env.codec}, json-joy ${env.jsonJoy}, Yjs ${env.yjs}, loro-crdt ${env.loro}.
- Le même code de suite (\`crdt-suite.ts\`) est empaqueté par Bun pour Node et Bun d'une part, pour le navigateur d'autre part. Chaque runtime charge la version publiée de Loro qui lui est destinée. Les runtimes passent l'un après l'autre, jamais en parallèle.
- Chrome Headless est piloté par Playwright. La page est isolée (COOP/COEP) : \`performance.now()\` y a une résolution de 5 µs au lieu de 100 µs. Pour que cette résolution reste négligeable, chaque échantillon chronomètre plusieurs états indépendants préparés à l'avance (colonne « États » des résultats détaillés) et dure environ une milliseconde ou plus.
- ${parameters.warmup} échantillons d'échauffement puis ${parameters.samples} mesurés ; le document vieilli, dont chaque échantillon rejoue une session complète, en utilise 1 puis ${report.results.find((result) => result.scenario.startsWith("aged-"))?.samples ?? "—"}. ${report.results.length} résultats. Mode court : ${parameters.quick}. Filtre : \`${parameters.filter || "aucun"}\`.
- Ordre des participants mélangé à chaque bloc avec une graine fixe (${parameters.seed}). GC complet forcé avant et après la préparation de chaque échantillon, hors chronométrage (\`Bun.gc(true)\`, ou \`gc()\` exposé par \`--expose-gc\` dans Node et Chrome). Chaque échantillon utilise des états neufs.
- Les durées sont des **médianes de moyennes par échantillon**, en µs/op. Le p95 final porte lui aussi sur ces moyennes et ne représente pas la latence p95 de chaque événement individuel.
- Mesure UTC : ${report.generatedAt}. Commit de base : \`${report.commit}\`. Copie de travail modifiée : ${report.dirty}.
${parameters.pulsifyEngine ? `- Moteur Pulsify : ${parameters.pulsifyEngine}. Schéma fourni explicitement : ${parameters.pulsifySchema}. Sa compilation et la définition sont préparées hors chronométrage.` : ""}
- Les schémas applicatifs compilent leurs codecs, copies et contrôles de valeurs. Pulsify exécute les contrôles des champs affectés avant leur commit ou application.

## Temps comparés : ${defaultName}

Les mêmes champs et valeurs sont utilisés : métadonnées de document, chaîne atomique, map imbriquée modifiable et liste de maps à deux champs. Les conteneurs imbriqués sont des CRDT dans les quatre implémentations, pas des objets JSON opaques. Les références du champ imbriqué sont mises en cache pour les lectures et mutations scalaires.

${timeTable(defaultRuntime).join("\n")}

${others.map((runtime) => `## Temps comparés : ${runtimeNames[runtime] ?? runtime}\n\n${timeTable(runtime).join("\n")}`).join("\n\n")}

## Taille des représentations transférées

Octets moyens par opération mesurée. Pour \`offline-merge\`, la valeur est la somme des deux deltas ; pour le conflit à 16 pairs, la somme des deltas importés par un seul récepteur. Ces octets sont des charges utiles, hors TCP/WebSocket/TLS. ${differingBytes.length ? `**Attention :** ${differingBytes.length} mesures d'octets diffèrent selon le runtime (${[...new Set(differingBytes.map((result) => `${result.scenario}/${result.participant}`))].join(", ")}).` : "Ils sont identiques dans tous les runtimes mesurés."}

${sizes.join("\n")}

Les représentations ne retiennent pas toutes le même historique : Pulsify conserve le journal exact au producteur et peut transmettre un état scalaire condensé. Le schéma de la suite n'utilise pas \`versioned()\` : ses champs gardent leur dernière valeur seulement, et leurs écritures voyagent en lignes exactes ; la trame compacte d'une écriture scalaire isolée ne s'applique qu'aux champs \`versioned()\`. json-joy natif utilise ses snapshots structurels et deltas ; Yjs utilise son état avec le GC activé par défaut ; Loro utilise un snapshot avec historique, puis des updates. Seul le document vieilli mesure aussi le snapshot superficiel de Loro.

## Document vieilli

${aged.peers} répliques d'un document de ${aged.items} items éditent hors ligne en ${aged.rounds} tours de ${aged.edits} éditions chacune, puis fusionnent après chaque tour par une neuvième réplique toujours en ligne (topologie en étoile). Les éditions suivent un même script à graine fixe pour tous les moteurs : 40 % de champs d'items, 25 % de compteur, 10 % de titre, 15 % d'ajouts et 10 % de suppressions. La dernière réplique part à la moitié de la session et ne revient qu'à la fin. Les octets et les temps viennent de ${defaultName}.

${agedRows.join("\n")}

- **Export complet** : premier export de la réplique toujours en ligne, après la session. C'est ce que reçoit un nouveau client, et ce que stocke un serveur qui conserve un snapshot.
- **Rattrapage** : la réplique partie à la moitié capture son vecteur, reçoit un seul delta des ${(aged.rounds / 2) * (aged.peers - 1) * aged.edits} éditions manquées, l'importe et matérialise sa vue.
- Ce que chaque export garde : Pulsify, son journal compacté : une seule ligne par champ non versionné (la dernière écriture gagnante), mais chaque insertion et suppression de liste, avec leurs métadonnées ; json-joy, la structure courante avec ses tombstones ; Yjs, la structure après GC des valeurs écrasées et des contenus supprimés ; Loro, tout l'historique compressé, ou seulement l'état pour \`loro-shallow\`, qui ne peut plus servir d'anciennes versions.

### Avec tout l'historique

La même session, sur un document dont chaque moteur garde tout l'historique et peut rendre n'importe quelle version passée : le document Pulsify est \`versioned()\`, json-joy tient un journal de patches (\`Log\`) et se synchronise par patches, Loro garde son historique comme toujours. Yjs ne sait pas reconstruire une version passée arbitraire et n'y figure pas, pas plus que \`loro-shallow\`. La réplique chargée depuis l'export doit reconstruire le document tel qu'il était à la moitié de la session ; **Version passée** mesure cette reconstruction depuis le document chargé.

${versionedRows.join("\n")}

## Petits appels ou lot

Ces tableaux séparent le coût d'un appel, en particulier la traversée de la frontière JavaScript ↔ WASM de Loro, du travail du moteur. Les temps des lots sont rapportés à une écriture ou à un ajout ; l'import de 16 deltas est mesuré en entier. Pulsify n'a pas d'API de transaction : chaque écriture d'un « lot » y reste un commit. json-joy n'a pas d'import par lot. ${defaultName}.

${batches.join("\n")}

L'import seul et l'import suivi d'une vue JSON détachée de 1 000 items séparent le travail du moteur de la conversion du document en objets JavaScript, qui traverse la frontière WASM pour Loro.

${materialization.join("\n")}

## Isolation du coût des proxies

Le pipeline « sans proxy » utilise la même instance Pulsify et le même chemin de commit et de journal que le proxy public, mais appelle directement \`CoreModel.set\` pour le champ scalaire. Aucun encodage n'est effectué dans ces écritures locales. Un test exporte ensuite les deux historiques et vérifie **exactement les mêmes octets**. ${defaultName}.

${overhead.join("\n")}

Les écarts sont des différences de médianes observées, pas un profil instruction par instruction. Un petit écart ou un écart négatif peut être du bruit ou une différence d'optimisation JIT. L'écart public − direct inclut aussi les contrôles et conversions du setter public.

${interpretation}

Pulsify utilise son propre moteur : registres LWW pour les champs et RGA pour les listes. Aucun moteur json-joy ou Yjs ne se trouve dans son chemin d’exécution. L’import prévalide les références et modifications puis applique chaque patch, sans cloner le document entier. Le journal ne garde que la dernière écriture gagnante d’un champ non versionné, mais chaque écriture d’un champ \`versioned()\` et chaque opération de liste ; le transport v3 négocié peut condenser les valeurs scalaires écrasées.

## Ce que mesure chaque scénario

${Object.entries(report.descriptions)
	.map(([name, description]) => `- \`${name}\` : ${description}`)
	.join("\n")}

## Limites de la comparaison

- Un runtime ne prédit pas les autres : JavaScriptCore (Bun, Safari) et V8 (Chrome, Node) n'optimisent ni la frontière WASM, ni le GC, ni les proxies de la même façon. Chrome Headless donne le moteur de Chrome, pas Safari ni Firefox, et une page sans rendu ni autre onglet.
- \`create\` et \`mutate\` mesurent le travail local sans export binaire, y compris pour Pulsify qui conserve ses patches natifs. \`create+encode\`, \`edit+encode\` et \`delta-roundtrip\` ajoutent explicitement la production de données binaires pour tous.
- \`export-first\` mesure le premier export d'un document préparé ; \`export-repeat\` effectue un export préparatoire hors chrono puis mesure un export sans modification. Chaque moteur utilise ses propres caches.
- \`delta-roundtrip\` et le document vieilli sont des échanges synchrones entre moteurs en mémoire ; le protocole réseau, l'acquittement, l'authentification et une base durable ne sont pas inclus.
- Dans le document vieilli, la réplique centrale est un pair ordinaire de chaque moteur. Un serveur Pulsify est un relais qui ne charge pas les documents ; ce scénario ne mesure pas un serveur.
- L'adaptateur json-joy exporte un delta structurel via \`model.delta(vecteur)\` ; Pulsify utilise son échange public v4 : état condensé pour les longues séries scalaires et opérations exactes sinon (la trame compacte exige des champs \`versioned()\`, absents de ce schéma).
- Loro est la version WASM publiée : le build navigateur dans Chrome, le build Node sous Node et Bun, chargés une fois avant les mesures. Le chargement du module et la compilation WASM ne sont pas chronométrés. Ce n'est pas un benchmark Rust natif.
- La mémoire JS seule n'est pas comparée à la mémoire WASM : un classement fondé uniquement sur \`heapUsed\` serait trompeur.
- Cette suite ne compare pas le texte caractère par caractère, les déplacements natifs de \`MovableList\`, les arbres ou le voyage dans le temps comme tâches équivalentes.
- Le conflit multi-pairs est réduit à 16 participants. Le test amont avec \`N = 6000\` et \`20 × floor(√N)\` dépasserait la limite de 1 024 acteurs de Pulsify.

## Sources GitHub consultées et adaptations

La méthode et les adaptateurs ont été contrôlés par un [agent indépendant](INDEPENDENT-AUDIT.md), avant l'ajout des runtimes, des lots et du document vieilli. Ces tableaux comparent des tâches complètes et ne constituent pas un classement universel des moteurs ou codecs.

- [Yjs : README et lien vers crdt-benchmarks](https://github.com/yjs/yjs#readme).
- [crdt-benchmarks, B1 (auteur de Yjs)](https://github.com/dmonad/crdt-benchmarks/blob/796f70250c8c003dfb3a50369d0b2733a760e54d/js-lib/b1.js) : éditions individuelles, mises à jour binaires, export et import. L'ajout en liste reprend la famille B1.8 avec des objets éditables au lieu de nombres.
- [B3.1, conflits de maps](https://github.com/dmonad/crdt-benchmarks/blob/796f70250c8c003dfb3a50369d0b2733a760e54d/js-lib/b3.js) : adaptation à 16 pairs partageant notre document initial.
- [Adaptateur Yjs amont](https://github.com/dmonad/crdt-benchmarks/blob/796f70250c8c003dfb3a50369d0b2733a760e54d/benchmarks/yjs/factory.js) : format V2 utilisé pour la colonne principale ; V1 est aussi mesuré pour les scénarios de sérialisation.
- [Adaptateur Loro amont](https://github.com/dmonad/crdt-benchmarks/blob/796f70250c8c003dfb3a50369d0b2733a760e54d/benchmarks/loro/factory.js) : snapshots pour le chargement initial, deltas pour les échanges, API adaptée à Loro ${env.loro} ; \`importBatch\` pour l'import par lot.
- [Loro : complexité et recherches répétées](https://github.com/loro-dev/loro/blob/ea1d383e2c106c0233ac6986a998f6af688cf613/loro-js/benchmarks/complexity.mjs), [snapshot/import/toJSON et listes](https://github.com/loro-dev/loro/blob/ea1d383e2c106c0233ac6986a998f6af688cf613/loro-js/benchmarks/movable-list.mjs) et [mesures mémoire séparées JS/external/RSS](https://github.com/loro-dev/loro/blob/ea1d383e2c106c0233ac6986a998f6af688cf613/loro-js/benchmarks/snapshot-memory.mjs) : séparation lecture, mutation, import et matérialisation.

## Résultats détaillés

${all.join("\n")}
`;
}
