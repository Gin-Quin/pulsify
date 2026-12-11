# Pulsify, json-joy, Yjs et Loro : comparaison dans Chrome, Node et Bun

Ce fichier est généré par `bun run bench:crdt`. Les données brutes sont dans le JSON indiqué par `--output` (par défaut `benchmarks/results/crdt-comparison.json`). La référence complète conservée est [baselines/crdt-runtimes-20261208.json](baselines/crdt-runtimes-20261208.json).

Les tableaux principaux viennent de **Chrome Headless (V8)**, le runtime par défaut : une application collaborative tourne d'abord dans un navigateur. La même suite est mesurée sous Node (V8) et Bun (JavaScriptCore) ; le moteur JavaScript, la frontière WASM et le GC changent d'un runtime à l'autre, et les classements aussi.

## Environnement et protocole

- Apple M4, arm64, darwin 27.2.0, 10 cœurs.
- Chrome Headless (V8) : Chrome Headless 156.0.8078.4, Loro wasm-browser.
- Node (V8) : Node 22.23.4, Loro wasm-nodejs.
- Bun (JavaScriptCore) : Bun 1.4.4, Loro wasm-nodejs.
- codec 3.0.0, json-joy 18.28.0, Yjs 13.6.33, loro-crdt 1.17.1.
- Le même code de suite (`crdt-suite.ts`) est empaqueté par Bun pour Node et Bun d'une part, pour le navigateur d'autre part. Chaque runtime charge la version publiée de Loro qui lui est destinée. Les runtimes passent l'un après l'autre, jamais en parallèle.
- Chrome Headless est piloté par Playwright. La page est isolée (COOP/COEP) : `performance.now()` y a une résolution de 5 µs au lieu de 100 µs. Pour que cette résolution reste négligeable, chaque échantillon chronomètre plusieurs états indépendants préparés à l'avance (colonne « États » des résultats détaillés) et dure environ une milliseconde ou plus.
- 5 échantillons d'échauffement puis 25 mesurés ; le document vieilli, dont chaque échantillon rejoue une session complète, en utilise 1 puis 10. 405 résultats. Mode court : false. Filtre : `aucun`.
- Ordre des participants mélangé à chaque bloc avec une graine fixe (5370206). GC complet forcé avant et après la préparation de chaque échantillon, hors chronométrage (`Bun.gc(true)`, ou `gc()` exposé par `--expose-gc` dans Node et Chrome). Chaque échantillon utilise des états neufs.
- Les durées sont des **médianes de moyennes par échantillon**, en µs/op. Le p95 final porte lui aussi sur ces moyennes et ne représente pas la latence p95 de chaque événement individuel.
- Mesure UTC : 2026-12-08T02:53:08.308Z. Commit de base : `28a966a2a91aa04751486e369c0a18afa4250686`. Copie de travail modifiée : true.
- Moteur Pulsify : native-core-v4-hybrid-compact. Schéma fourni explicitement : codec object: title string, nested count float64, items editable array of { value float64, label string }. Sa compilation et la définition sont préparées hors chronométrage.
- Les schémas applicatifs compilent leurs codecs, copies et contrôles de valeurs. Pulsify exécute les contrôles des champs affectés avant leur commit ou application.

## Temps comparés : Chrome Headless (V8)

Les mêmes champs et valeurs sont utilisés : métadonnées de document, chaîne atomique, map imbriquée modifiable et liste de maps à deux champs. Les conteneurs imbriqués sont des CRDT dans les quatre implémentations, pas des objets JSON opaques. Les références du champ imbriqué sont mises en cache pour les lectures et mutations scalaires.

| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `create/10` | 16.45 | 22.10 | 30.45 | 49.70 | — |
| `create+encode/10` | 21.20 | 19.40 | 50.10 | 95.05 | 44.10 |
| `create/1000` | 776.25 | 1091.25 | 606.25 | 3340.00 | — |
| `create+encode/1000` | 842.50 | 1405.00 | 1170.00 | 5135.00 | 1270.00 |
| `export-first/1000` | 45.94 | 311.25 | 505.63 | 1891.88 | 703.75 |
| `export-repeat/1000` | 7.00 | 306.88 | 413.63 | 54.75 | 684.00 |
| `read-count/10` | 0.05 | 0.02 | 0.02 | 0.16 | — |
| `mutate/history-0` | 0.55 | 0.38 | 1.39 | 1.27 | — |
| `mutate/history-1000` | 0.32 | 0.43 | 1.32 | 1.25 | — |
| `mutate/history-5000` | 0.30 | 0.44 | 1.20 | 1.17 | — |
| `batch-mutate/100` | 0.69 | 0.42 | 0.32 | 0.49 | — |
| `list-append/10` | 2.55 | 2.01 | 2.57 | 4.56 | — |
| `batch-append/100` | 1.81 | 1.58 | 1.27 | 3.49 | — |
| `edit+encode/10` | 3.63 | 3.79 | 10.47 | 8.14 | 4.69 |
| `delta-roundtrip/10` | 8.13 | 6.89 | 17.03 | 17.65 | 9.14 |
| `delta-roundtrip/1000` | 14.00 | 153.44 | 35.94 | 31.06 | 26.19 |
| `initial-load+materialize/10` | 22.06 | 11.94 | 45.81 | 45.69 | 45.75 |
| `initial-load/1000` | 780.00 | 327.50 | 1045.00 | 200.00 | 1237.50 |
| `initial-load+materialize/1000` | 846.25 | 730.00 | 1102.50 | 2311.25 | 1338.75 |
| `offline-merge/100-per-peer` | 41.87 | 35.94 | 70.00 | 192.19 | 49.06 |
| `upstream-map-conflict/16-peers` | 61.56 | 48.44 | 99.69 | 392.19 | 77.50 |
| `upstream-map-conflict-batch/16-peers` | 60.62 | 50.94 | 72.81 | 236.87 | 51.88 |
| `aged-session/8-peers` | 164350.00 | 179965.00 | 102440.00 | 372005.00 | 101880.00 |
| `aged-encode/8-peers` | 2385.00 | 540.00 | 1765.00 | 4330.00 | 1540.00 |
| `aged-load+materialize/8-peers` | 15810.00 | 1270.00 | 5500.00 | 1790.00 | 5265.00 |
| `aged-catch-up/8-peers` | 9535.00 | 5245.00 | 5765.00 | 8570.00 | 5460.00 |

## Temps comparés : Node (V8)

| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `create/10` | 25.25 | 42.73 | 50.43 | 65.93 | — |
| `create+encode/10` | 33.90 | 33.43 | 83.46 | 130.61 | 69.45 |
| `create/1000` | 1642.01 | 2133.48 | 1685.89 | 5051.49 | — |
| `create+encode/1000` | 1621.10 | 2159.21 | 2897.18 | 7423.81 | 2467.56 |
| `export-first/1000` | 95.17 | 300.47 | 693.41 | 2541.72 | 714.35 |
| `export-repeat/1000` | 11.25 | 299.37 | 463.78 | 98.62 | 548.73 |
| `read-count/10` | 0.07 | 0.02 | 0.02 | 0.19 | — |
| `mutate/history-0` | 1.31 | 1.04 | 2.42 | 1.68 | — |
| `mutate/history-1000` | 0.44 | 0.97 | 2.15 | 1.52 | — |
| `mutate/history-5000` | 0.39 | 0.92 | 2.28 | 1.41 | — |
| `batch-mutate/100` | 1.27 | 1.00 | 0.83 | 0.75 | — |
| `list-append/10` | 4.29 | 3.72 | 4.38 | 6.50 | — |
| `batch-append/100` | 3.89 | 3.43 | 2.92 | 5.17 | — |
| `edit+encode/10` | 5.67 | 5.23 | 13.49 | 10.88 | 7.50 |
| `delta-roundtrip/10` | 11.93 | 9.18 | 22.00 | 21.99 | 13.17 |
| `delta-roundtrip/1000` | 19.97 | 153.44 | 52.85 | 43.90 | 43.74 |
| `initial-load+materialize/10` | 33.56 | 18.22 | 75.23 | 61.23 | 73.64 |
| `initial-load/1000` | 1624.26 | 584.41 | 2189.34 | 346.97 | 2421.11 |
| `initial-load+materialize/1000` | 1623.70 | 1038.24 | 2396.17 | 2884.74 | 2547.78 |
| `offline-merge/100-per-peer` | 46.45 | 44.22 | 68.31 | 241.27 | 45.50 |
| `upstream-map-conflict/16-peers` | 86.05 | 58.53 | 85.53 | 464.48 | 80.54 |
| `upstream-map-conflict-batch/16-peers` | 82.94 | 59.26 | 52.33 | 283.95 | 45.51 |
| `aged-session/8-peers` | 207322.79 | 249339.58 | 161282.38 | 495820.25 | 156493.63 |
| `aged-encode/8-peers` | 3233.83 | 860.63 | 4550.96 | 5985.33 | 3680.17 |
| `aged-load+materialize/8-peers` | 27017.83 | 1745.42 | 10672.12 | 2368.96 | 9891.17 |
| `aged-catch-up/8-peers` | 13325.67 | 7366.96 | 10589.62 | 10791.83 | 9008.75 |

## Temps comparés : Bun (JavaScriptCore)

| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `create/10` | 5.21 | 5.88 | 7.86 | 40.74 | — |
| `create+encode/10` | 7.56 | 8.63 | 14.83 | 81.47 | 11.63 |
| `create/1000` | 264.21 | 457.14 | 313.11 | 3179.97 | — |
| `create+encode/1000` | 318.10 | 714.44 | 473.49 | 5283.65 | 503.53 |
| `export-first/1000` | 38.76 | 276.16 | 168.46 | 1752.27 | 194.33 |
| `export-repeat/1000` | 3.76 | 247.69 | 146.41 | 39.21 | 180.18 |
| `read-count/10` | 0.02 | 0.01 | 0.01 | 0.13 | — |
| `mutate/history-0` | 0.22 | 0.22 | 0.79 | 1.22 | — |
| `mutate/history-1000` | 0.20 | 0.21 | 0.78 | 1.25 | — |
| `mutate/history-5000` | 0.19 | 0.21 | 0.77 | 1.18 | — |
| `batch-mutate/100` | 0.19 | 0.19 | 0.14 | 0.45 | — |
| `list-append/10` | 0.75 | 0.69 | 1.12 | 3.93 | — |
| `batch-append/100` | 0.64 | 0.63 | 0.67 | 3.15 | — |
| `edit+encode/10` | 1.22 | 2.02 | 4.81 | 7.28 | 1.92 |
| `delta-roundtrip/10` | 2.91 | 3.13 | 6.58 | 14.50 | 3.23 |
| `delta-roundtrip/1000` | 4.27 | 109.33 | 16.46 | 23.17 | 12.99 |
| `initial-load+materialize/10` | 7.42 | 9.20 | 11.12 | 36.19 | 12.22 |
| `initial-load/1000` | 330.84 | 255.84 | 435.73 | 143.69 | 525.76 |
| `initial-load+materialize/1000` | 345.60 | 628.51 | 504.79 | 1615.84 | 601.39 |
| `offline-merge/100-per-peer` | 23.57 | 25.61 | 23.66 | 137.35 | 17.00 |
| `upstream-map-conflict/16-peers` | 34.46 | 27.03 | 52.09 | 321.90 | 40.52 |
| `upstream-map-conflict-batch/16-peers` | 33.14 | 26.22 | 34.25 | 179.02 | 22.48 |
| `aged-session/8-peers` | 150444.21 | 172385.54 | 121785.79 | 374377.75 | 122835.29 |
| `aged-encode/8-peers` | 2005.58 | 465.96 | 701.96 | 3959.12 | 582.92 |
| `aged-load+materialize/8-peers` | 8182.37 | 959.96 | 3265.04 | 1402.87 | 3232.38 |
| `aged-catch-up/8-peers` | 5622.92 | 2507.46 | 3037.00 | 7243.67 | 2819.79 |

## Taille des représentations transférées

Octets moyens par opération mesurée. Pour `offline-merge`, la valeur est la somme des deux deltas ; pour le conflit à 16 pairs, la somme des deltas importés par un seul récepteur. Ces octets sont des charges utiles, hors TCP/WebSocket/TLS. Ils sont identiques dans tous les runtimes mesurés.

| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `create+encode/10` | 284.00 | 439.00 | 449.00 | 1030.00 | 593.00 |
| `create+encode/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `export-first/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `export-repeat/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `edit+encode/10` | 104.00 | 58.79 | 33.44 | 86.57 | 23.54 |
| `delta-roundtrip/10` | 104.00 | 63.88 | 32.94 | 86.00 | 22.96 |
| `delta-roundtrip/1000` | 104.00 | 70.60 | 34.20 | 88.00 | 25.20 |
| `initial-load+materialize/10` | 284.00 | 439.00 | 449.00 | 1030.00 | 593.00 |
| `initial-load/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `initial-load+materialize/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `offline-merge/100-per-peer` | 505.00 | 139.00 | 97.00 | 1624.00 | 75.00 |
| `upstream-map-conflict/16-peers` | 1728.00 | 1024.00 | 512.00 | 1536.00 | 336.00 |
| `upstream-map-conflict-batch/16-peers` | 1728.00 | 1024.00 | 512.00 | 1536.00 | 336.00 |
| `aged-session/8-peers` | 4415728.00 | 1837175.00 | 934403.00 | 958164.00 | 1260102.00 |
| `aged-encode/8-peers` | 383432.00 | 24551.00 | 45100.00 | 120980.00 | 61348.00 |
| `aged-load+materialize/8-peers` | 383432.00 | 24551.00 | 45100.00 | 120980.00 | 61348.00 |
| `aged-catch-up/8-peers` | 198759.00 | 36181.00 | 27821.00 | 49144.00 | 37641.00 |

Les représentations ne retiennent pas toutes le même historique : Pulsify conserve le journal exact au producteur et peut transmettre un état scalaire condensé. Le schéma de la suite n'utilise pas `versioned()` : ses champs gardent leur dernière valeur seulement, et leurs écritures voyagent en lignes exactes ; la trame compacte d'une écriture scalaire isolée ne s'applique qu'aux champs `versioned()`. json-joy natif utilise ses snapshots structurels et deltas ; Yjs utilise son état avec le GC activé par défaut ; Loro utilise un snapshot avec historique, puis des updates. Seul le document vieilli mesure aussi le snapshot superficiel de Loro.

## Document vieilli

8 répliques d'un document de 100 items éditent hors ligne en 20 tours de 50 éditions chacune, puis fusionnent après chaque tour par une neuvième réplique toujours en ligne (topologie en étoile). Les éditions suivent un même script à graine fixe pour tous les moteurs : 40 % de champs d'items, 25 % de compteur, 10 % de titre, 15 % d'ajouts et 10 % de suppressions. La dernière réplique part à la moitié de la session et ne revient qu'à la fin. Les octets et les temps viennent de Chrome Headless (V8).

| Variante | Items finaux | Octets échangés pendant la session | Export complet (octets) | Rattrapage (octets) | Session (µs) | Export (µs) | Chargement + vue (µs) | Rattrapage (µs) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pulsify | 505 | 4 415 728 | 383 432 | 198 759 | 164 350 | 2 385 | 15 810 | 9 535 |
| json-joy | 505 | 1 837 175 | 24 551 | 36 181 | 179 965 | 540 | 1 270 | 5 245 |
| yjs-v2 | 505 | 934 403 | 45 100 | 27 821 | 102 440 | 1 765 | 5 500 | 5 765 |
| loro | 505 | 958 164 | 120 980 | 49 144 | 372 005 | 4 330 | 1 790 | 8 570 |
| yjs-v1 | 505 | 1 260 102 | 61 348 | 37 641 | 101 880 | 1 540 | 5 265 | 5 460 |
| loro-shallow | 505 | — | 130 060 | — | — | 27 160 | 2 090 | — |

- **Export complet** : premier export de la réplique toujours en ligne, après la session. C'est ce que reçoit un nouveau client, et ce que stocke un serveur qui conserve un snapshot.
- **Rattrapage** : la réplique partie à la moitié capture son vecteur, reçoit un seul delta des 3500 éditions manquées, l'importe et matérialise sa vue.
- Ce que chaque export garde : Pulsify, son journal compacté : une seule ligne par champ non versionné (la dernière écriture gagnante), mais chaque insertion et suppression de liste, avec leurs métadonnées ; json-joy, la structure courante avec ses tombstones ; Yjs, la structure après GC des valeurs écrasées et des contenus supprimés ; Loro, tout l'historique compressé, ou seulement l'état pour `loro-shallow`, qui ne peut plus servir d'anciennes versions.

## Petits appels ou lot

Ces tableaux séparent le coût d'un appel, en particulier la traversée de la frontière JavaScript ↔ WASM de Loro, du travail du moteur. Les temps des lots sont rapportés à une écriture ou à un ajout ; l'import de 16 deltas est mesuré en entier. Pulsify n'a pas d'API de transaction : chaque écriture d'un « lot » y reste un commit. json-joy n'a pas d'import par lot. Chrome Headless (V8).

| Opération | Moteur | Une par une (µs) | En lot (µs) | Gain du lot |
| --- | --- | ---: | ---: | ---: |
| Écriture scalaire | pulsify | 0.55 | 0.69 | 0.79× |
| Écriture scalaire | json-joy | 0.38 | 0.42 | 0.91× |
| Écriture scalaire | yjs-v2 | 1.39 | 0.32 | 4.29× |
| Écriture scalaire | loro | 1.27 | 0.49 | 2.59× |
| Ajout d'objet | pulsify | 2.55 | 1.81 | 1.41× |
| Ajout d'objet | json-joy | 2.01 | 1.58 | 1.27× |
| Ajout d'objet | yjs-v2 | 2.57 | 1.27 | 2.02× |
| Ajout d'objet | loro | 4.56 | 3.49 | 1.30× |
| Import de 16 deltas | pulsify | 61.56 | 60.62 | 1.02× |
| Import de 16 deltas | json-joy | 48.44 | 50.94 | 0.95× |
| Import de 16 deltas | yjs-v2 | 99.69 | 72.81 | 1.37× |
| Import de 16 deltas | loro | 392.19 | 236.87 | 1.66× |

L'import seul et l'import suivi d'une vue JSON détachée de 1 000 items séparent le travail du moteur de la conversion du document en objets JavaScript, qui traverse la frontière WASM pour Loro.

| Moteur | Import seul (µs) | Import + vue JSON (µs) | Part de la vue JSON |
| --- | ---: | ---: | ---: |
| pulsify | 780.00 | 846.25 | 8 % |
| json-joy | 327.50 | 730.00 | 55 % |
| yjs-v2 | 1045.00 | 1102.50 | 5 % |
| loro | 200.00 | 2311.25 | 91 % |

## Isolation du coût des proxies

Le pipeline « sans proxy » utilise la même instance Pulsify et le même chemin de commit et de journal que le proxy public, mais appelle directement `CoreModel.set` pour le champ scalaire. Aucun encodage n'est effectué dans ces écritures locales. Un test exporte ensuite les deux historiques et vérifie **exactement les mêmes octets**. Chrome Headless (V8).

| Scénario | json-joy natif | Pipeline Pulsify sans proxy | Pulsify avec proxy | Écart proxy − pipeline |
| --- | ---: | ---: | ---: | ---: |
| `proxy-overhead/read-count` | 0.02 | 0.01 | 0.05 | 0.04 |
| `proxy-overhead/mutate-history-0` | 0.46 | 0.53 | 0.43 | -0.10 |
| `proxy-overhead/mutate-history-1000` | 0.47 | 0.33 | 0.37 | 0.04 |
| `proxy-overhead/mutate-history-5000` | 0.45 | 0.32 | 0.35 | 0.03 |

Les écarts sont des différences de médianes observées, pas un profil instruction par instruction. Un petit écart ou un écart négatif peut être du bruit ou une différence d'optimisation JIT. L'écart public − direct inclut aussi les contrôles et conversions du setter public.

Sur la mutation scalaire sans historique préparé, l’API publique Pulsify prend 0.95 fois le temps de json-joy natif. L'écart proxy − pipeline est de -0.10 µs, soit -18.52 % du pipeline sans proxy. Le moteur Pulsify sans proxy prend 1.17 fois le temps natif : ce scénario distingue le coût du chemin public et celui de la mutation interne. Cette décomposition concerne le champ scalaire mis en cache, pas toutes les opérations de listes ou la création des vues.

Pulsify utilise son propre moteur : registres LWW pour les champs et RGA pour les listes. Aucun moteur json-joy ou Yjs ne se trouve dans son chemin d’exécution. L’import prévalide les références et modifications puis applique chaque patch, sans cloner le document entier. Le journal ne garde que la dernière écriture gagnante d’un champ non versionné, mais chaque écriture d’un champ `versioned()` et chaque opération de liste ; le transport v3 négocié peut condenser les valeurs scalaires écrasées.

## Ce que mesure chaque scénario

- `create/10` : Create an editable 10-item graph; cleanup is outside timing.
- `create+encode/10` : Create an editable 10-item graph and export a transferable initial state; cleanup is outside timing.
- `create/1000` : Create an editable 1000-item graph; cleanup is outside timing.
- `create+encode/1000` : Create an editable 1000-item graph and export a transferable initial state; cleanup is outside timing.
- `export-first/1000` : Export a prepared 1000-item document for the first time; construction, import verification and cleanup are outside timing.
- `export-repeat/1000` : Export a prepared 1000-item document after one untimed export, without any edit; construction, import verification and cleanup are outside timing.
- `read-count/10` : Read a cached editable nested count; initial container lookup is outside timing.
- `mutate/history-0` : One committed count update through each library's default local API; Pulsify retains its native patch without encoding. Encoding is measured separately in edit+encode.
- `mutate/history-1000` : One committed count update through each library's default local API; Pulsify retains its native patch without encoding. Encoding is measured separately in edit+encode.
- `mutate/history-5000` : One committed count update through each library's default local API; Pulsify retains its native patch without encoding. Encoding is measured separately in edit+encode.
- `batch-mutate/100` : 100 count updates committed together through each library's grouping API (Yjs transact, one Loro commit, one json-joy flush); time per update. Pulsify has no transaction API and commits each write.
- `list-append/10` : Append a new editable two-field object to the list and commit once per append (adapted from B1.8; objects replace upstream's numbers).
- `batch-append/100` : Append 100 editable two-field objects committed together through each library's grouping API; time per append. Pulsify commits each push.
- `edit+encode/10` : Capture a version, commit one count edit, encode its incremental update; verify all encoded packets on a peer outside timing.
- `delta-roundtrip/10` : Version-vector capture + edit + delta encoding + peer import + peer count read; synchronous CPU-only, without transport or acknowledgement.
- `delta-roundtrip/1000` : Version-vector capture + edit + delta encoding + peer import + peer count read; synchronous CPU-only, without transport or acknowledgement.
- `initial-load+materialize/10` : Construct an empty replica, import an initial state and materialize a detached JSON view. Export is prepared outside timing; cleanup is outside timing.
- `initial-load/1000` : Construct an empty replica and import an initial state, without reading it back: the import half of initial-load+materialize. Export, verification and cleanup are outside timing.
- `initial-load+materialize/1000` : Construct an empty replica, import an initial state and materialize a detached JSON view. Export is prepared outside timing; cleanup is outside timing.
- `offline-merge/100-per-peer` : Two initialized peers make 100 committed offline edits each; time vector capture, two-way delta encode/import and materialization. Edits are outside timing.
- `upstream-map-conflict/16-peers` : Adapted B3.1: 16 peers sharing a baseline concurrently update one map key; time importing all deltas one by one and materializing one peer. Setup/encoding and a reference merge are outside timing.
- `upstream-map-conflict-batch/16-peers` : Same 16-peer conflict, but the receiver imports the 16 deltas in one call (Loro importBatch, one Pulsify apply, one Yjs transaction; json-joy has no batch import).
- `aged-session/8-peers` : 8 replicas of a 100-item document edit offline in 20 rounds of 50 edits each (40% item field, 25% count, 10% title, 15% append, 10% delete, from one seeded script), then merge through a ninth always-online replica after every round; the last replica leaves after round 10. Times the whole session, 7500 edits and their merges; bytes are every delta exchanged.
- `aged-encode/8-peers` : The aged document's first full export from its always-online replica, history included where the engine keeps it; loro-shallow drops Loro's history. The session is outside timing.
- `aged-load+materialize/8-peers` : A new replica imports the aged document's full export and materializes a detached JSON view. The session and the export are outside timing.
- `aged-catch-up/8-peers` : The replica that left halfway catches up: vector capture, one delta of the 3500 edits it missed, import and materialization. The session is outside timing.
- `proxy-overhead/read-count` : Same cached nested field, native API versus the Pulsify pipeline bypassing proxies versus the public proxy.
- `proxy-overhead/mutate-history-0` : Native json-joy versus identical Pulsify commit/native-journal pipeline with and without proxy traps; no encoding during local writes, encoded rows are verified identical after export.
- `proxy-overhead/mutate-history-1000` : Native json-joy versus identical Pulsify commit/native-journal pipeline with and without proxy traps; no encoding during local writes, encoded rows are verified identical after export.
- `proxy-overhead/mutate-history-5000` : Native json-joy versus identical Pulsify commit/native-journal pipeline with and without proxy traps; no encoding during local writes, encoded rows are verified identical after export.

## Limites de la comparaison

- Un runtime ne prédit pas les autres : JavaScriptCore (Bun, Safari) et V8 (Chrome, Node) n'optimisent ni la frontière WASM, ni le GC, ni les proxies de la même façon. Chrome Headless donne le moteur de Chrome, pas Safari ni Firefox, et une page sans rendu ni autre onglet.
- `create` et `mutate` mesurent le travail local sans export binaire, y compris pour Pulsify qui conserve ses patches natifs. `create+encode`, `edit+encode` et `delta-roundtrip` ajoutent explicitement la production de données binaires pour tous.
- `export-first` mesure le premier export d'un document préparé ; `export-repeat` effectue un export préparatoire hors chrono puis mesure un export sans modification. Chaque moteur utilise ses propres caches.
- `delta-roundtrip` et le document vieilli sont des échanges synchrones entre moteurs en mémoire ; le protocole réseau, l'acquittement, l'authentification et une base durable ne sont pas inclus.
- Dans le document vieilli, la réplique centrale est un pair ordinaire de chaque moteur. Un serveur Pulsify est un relais qui ne charge pas les documents ; ce scénario ne mesure pas un serveur.
- L'adaptateur json-joy exporte un delta structurel via `model.delta(vecteur)` ; Pulsify utilise son échange public v4 : état condensé pour les longues séries scalaires et opérations exactes sinon (la trame compacte exige des champs `versioned()`, absents de ce schéma).
- Loro est la version WASM publiée : le build navigateur dans Chrome, le build Node sous Node et Bun, chargés une fois avant les mesures. Le chargement du module et la compilation WASM ne sont pas chronométrés. Ce n'est pas un benchmark Rust natif.
- La mémoire JS seule n'est pas comparée à la mémoire WASM : un classement fondé uniquement sur `heapUsed` serait trompeur.
- Cette suite ne compare pas le texte caractère par caractère, les déplacements natifs de `MovableList`, les arbres ou le voyage dans le temps comme tâches équivalentes.
- Le conflit multi-pairs est réduit à 16 participants. Le test amont avec `N = 6000` et `20 × floor(√N)` dépasserait la limite de 1 024 acteurs de Pulsify.

## Sources GitHub consultées et adaptations

La méthode et les adaptateurs ont été contrôlés par un [agent indépendant](INDEPENDENT-AUDIT.md), avant l'ajout des runtimes, des lots et du document vieilli. Ces tableaux comparent des tâches complètes et ne constituent pas un classement universel des moteurs ou codecs.

- [Yjs : README et lien vers crdt-benchmarks](https://github.com/yjs/yjs#readme).
- [crdt-benchmarks, B1 (auteur de Yjs)](https://github.com/dmonad/crdt-benchmarks/blob/796f70250c8c003dfb3a50369d0b2733a760e54d/js-lib/b1.js) : éditions individuelles, mises à jour binaires, export et import. L'ajout en liste reprend la famille B1.8 avec des objets éditables au lieu de nombres.
- [B3.1, conflits de maps](https://github.com/dmonad/crdt-benchmarks/blob/796f70250c8c003dfb3a50369d0b2733a760e54d/js-lib/b3.js) : adaptation à 16 pairs partageant notre document initial.
- [Adaptateur Yjs amont](https://github.com/dmonad/crdt-benchmarks/blob/796f70250c8c003dfb3a50369d0b2733a760e54d/benchmarks/yjs/factory.js) : format V2 utilisé pour la colonne principale ; V1 est aussi mesuré pour les scénarios de sérialisation.
- [Adaptateur Loro amont](https://github.com/dmonad/crdt-benchmarks/blob/796f70250c8c003dfb3a50369d0b2733a760e54d/benchmarks/loro/factory.js) : snapshots pour le chargement initial, deltas pour les échanges, API adaptée à Loro 1.17.1 ; `importBatch` pour l'import par lot.
- [Loro : complexité et recherches répétées](https://github.com/loro-dev/loro/blob/ea1d383e2c106c0233ac6986a998f6af688cf613/loro-js/benchmarks/complexity.mjs), [snapshot/import/toJSON et listes](https://github.com/loro-dev/loro/blob/ea1d383e2c106c0233ac6986a998f6af688cf613/loro-js/benchmarks/movable-list.mjs) et [mesures mémoire séparées JS/external/RSS](https://github.com/loro-dev/loro/blob/ea1d383e2c106c0233ac6986a998f6af688cf613/loro-js/benchmarks/snapshot-memory.mjs) : séparation lecture, mutation, import et matérialisation.

## Résultats détaillés

| Runtime | Scénario | Variante | Échantillons | États × itérations | Médiane µs/op | p95 des moyennes µs/op | Min µs/op | Max µs/op | Octets/op |
| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| chrome | `create/10` | pulsify | 25 | 5 × 20 | 16.45 | 16.80 | 14.20 | 16.85 | — |
| chrome | `create/10` | json-joy | 25 | 5 × 20 | 22.10 | 23.25 | 17.10 | 23.90 | — |
| chrome | `create/10` | yjs-v2 | 25 | 5 × 20 | 30.45 | 31.20 | 29.30 | 31.80 | — |
| chrome | `create/10` | loro | 25 | 5 × 20 | 49.70 | 55.70 | 47.75 | 56.75 | — |
| chrome | `create+encode/10` | pulsify | 25 | 5 × 20 | 21.20 | 21.85 | 20.60 | 22.75 | 284.00 |
| chrome | `create+encode/10` | json-joy | 25 | 5 × 20 | 19.40 | 22.10 | 17.85 | 25.85 | 439.00 |
| chrome | `create+encode/10` | yjs-v2 | 25 | 5 × 20 | 50.10 | 52.10 | 45.35 | 54.65 | 449.00 |
| chrome | `create+encode/10` | loro | 25 | 5 × 20 | 95.05 | 101.30 | 92.35 | 105.00 | 1030.00 |
| chrome | `create+encode/10` | yjs-v1 | 25 | 5 × 20 | 44.10 | 46.30 | 38.70 | 47.30 | 593.00 |
| chrome | `create/1000` | pulsify | 25 | 2 × 2 | 776.25 | 807.50 | 730.00 | 827.50 | — |
| chrome | `create/1000` | json-joy | 25 | 2 × 2 | 1091.25 | 1147.50 | 1050.00 | 1150.00 | — |
| chrome | `create/1000` | yjs-v2 | 25 | 2 × 2 | 606.25 | 747.50 | 473.75 | 760.00 | — |
| chrome | `create/1000` | loro | 25 | 2 × 2 | 3340.00 | 3462.50 | 3286.25 | 3466.25 | — |
| chrome | `create+encode/1000` | pulsify | 25 | 2 × 2 | 842.50 | 892.50 | 822.50 | 1086.25 | 17027.00 |
| chrome | `create+encode/1000` | json-joy | 25 | 2 × 2 | 1405.00 | 1506.25 | 1356.25 | 1582.50 | 36766.00 |
| chrome | `create+encode/1000` | yjs-v2 | 25 | 2 × 2 | 1170.00 | 1431.25 | 926.25 | 1522.50 | 30012.00 |
| chrome | `create+encode/1000` | loro | 25 | 2 × 2 | 5135.00 | 5631.25 | 5041.25 | 5777.50 | 49733.00 |
| chrome | `create+encode/1000` | yjs-v1 | 25 | 2 × 2 | 1270.00 | 1472.50 | 1083.75 | 1647.50 | 47879.00 |
| chrome | `export-first/1000` | pulsify | 25 | 16 × 1 | 45.94 | 54.69 | 42.19 | 55.00 | 17027.00 |
| chrome | `export-first/1000` | json-joy | 25 | 16 × 1 | 311.25 | 342.19 | 296.56 | 343.44 | 36766.00 |
| chrome | `export-first/1000` | yjs-v2 | 25 | 16 × 1 | 505.63 | 559.69 | 470.31 | 602.81 | 30012.00 |
| chrome | `export-first/1000` | loro | 25 | 16 × 1 | 1891.88 | 2146.87 | 1729.38 | 2165.94 | 49733.00 |
| chrome | `export-first/1000` | yjs-v1 | 25 | 16 × 1 | 703.75 | 766.25 | 630.62 | 771.87 | 47879.00 |
| chrome | `export-repeat/1000` | pulsify | 25 | 40 × 1 | 7.00 | 8.50 | 6.00 | 8.62 | 17027.00 |
| chrome | `export-repeat/1000` | json-joy | 25 | 40 × 1 | 306.88 | 332.87 | 293.13 | 336.38 | 36766.00 |
| chrome | `export-repeat/1000` | yjs-v2 | 25 | 40 × 1 | 413.63 | 473.87 | 376.50 | 487.13 | 30012.00 |
| chrome | `export-repeat/1000` | loro | 25 | 40 × 1 | 54.75 | 62.12 | 52.75 | 62.38 | 49733.00 |
| chrome | `export-repeat/1000` | yjs-v1 | 25 | 40 × 1 | 684.00 | 745.50 | 602.75 | 758.37 | 47879.00 |
| chrome | `read-count/10` | pulsify | 25 | 1 × 100000 | 0.05 | 0.06 | 0.05 | 0.06 | — |
| chrome | `read-count/10` | json-joy | 25 | 1 × 100000 | 0.02 | 0.02 | 0.01 | 0.02 | — |
| chrome | `read-count/10` | yjs-v2 | 25 | 1 × 100000 | 0.02 | 0.02 | 0.01 | 0.02 | — |
| chrome | `read-count/10` | loro | 25 | 1 × 100000 | 0.16 | 0.17 | 0.15 | 0.18 | — |
| chrome | `mutate/history-0` | pulsify | 25 | 40 × 200 | 0.55 | 0.63 | 0.40 | 0.93 | — |
| chrome | `mutate/history-0` | json-joy | 25 | 40 × 200 | 0.38 | 0.43 | 0.35 | 0.44 | — |
| chrome | `mutate/history-0` | yjs-v2 | 25 | 40 × 200 | 1.39 | 1.47 | 1.11 | 1.52 | — |
| chrome | `mutate/history-0` | loro | 25 | 40 × 200 | 1.27 | 1.34 | 1.15 | 1.38 | — |
| chrome | `mutate/history-1000` | pulsify | 25 | 40 × 200 | 0.32 | 0.36 | 0.30 | 0.44 | — |
| chrome | `mutate/history-1000` | json-joy | 25 | 40 × 200 | 0.43 | 0.48 | 0.28 | 0.52 | — |
| chrome | `mutate/history-1000` | yjs-v2 | 25 | 40 × 200 | 1.32 | 1.53 | 1.15 | 1.65 | — |
| chrome | `mutate/history-1000` | loro | 25 | 40 × 200 | 1.25 | 1.33 | 1.11 | 1.37 | — |
| chrome | `mutate/history-5000` | pulsify | 25 | 40 × 200 | 0.30 | 0.36 | 0.29 | 0.39 | — |
| chrome | `mutate/history-5000` | json-joy | 25 | 40 × 200 | 0.44 | 0.48 | 0.43 | 0.49 | — |
| chrome | `mutate/history-5000` | yjs-v2 | 25 | 40 × 200 | 1.20 | 1.36 | 1.16 | 1.39 | — |
| chrome | `mutate/history-5000` | loro | 25 | 40 × 200 | 1.17 | 1.31 | 1.11 | 1.31 | — |
| chrome | `batch-mutate/100` | pulsify | 25 | 8 × 10 | 0.69 | 0.76 | 0.36 | 0.79 | — |
| chrome | `batch-mutate/100` | json-joy | 25 | 8 × 10 | 0.42 | 0.45 | 0.37 | 0.46 | — |
| chrome | `batch-mutate/100` | yjs-v2 | 25 | 8 × 10 | 0.32 | 0.36 | 0.28 | 0.36 | — |
| chrome | `batch-mutate/100` | loro | 25 | 8 × 10 | 0.49 | 0.52 | 0.47 | 0.54 | — |
| chrome | `list-append/10` | pulsify | 25 | 10 × 100 | 2.55 | 2.89 | 1.11 | 3.04 | — |
| chrome | `list-append/10` | json-joy | 25 | 10 × 100 | 2.01 | 2.26 | 1.75 | 2.42 | — |
| chrome | `list-append/10` | yjs-v2 | 25 | 10 × 100 | 2.57 | 2.72 | 1.97 | 2.80 | — |
| chrome | `list-append/10` | loro | 25 | 10 × 100 | 4.56 | 4.91 | 4.26 | 4.96 | — |
| chrome | `batch-append/100` | pulsify | 25 | 4 × 5 | 1.81 | 1.99 | 1.21 | 2.69 | — |
| chrome | `batch-append/100` | json-joy | 25 | 4 × 5 | 1.58 | 1.75 | 1.39 | 1.86 | — |
| chrome | `batch-append/100` | yjs-v2 | 25 | 4 × 5 | 1.27 | 1.47 | 1.03 | 1.69 | — |
| chrome | `batch-append/100` | loro | 25 | 4 × 5 | 3.49 | 4.08 | 3.34 | 4.11 | — |
| chrome | `edit+encode/10` | pulsify | 25 | 8 × 100 | 3.63 | 3.83 | 3.52 | 3.84 | 104.00 |
| chrome | `edit+encode/10` | json-joy | 25 | 8 × 100 | 3.79 | 4.16 | 3.02 | 4.19 | 58.79 |
| chrome | `edit+encode/10` | yjs-v2 | 25 | 8 × 100 | 10.47 | 11.24 | 9.46 | 11.52 | 33.44 |
| chrome | `edit+encode/10` | loro | 25 | 8 × 100 | 8.14 | 9.09 | 7.54 | 9.15 | 86.57 |
| chrome | `edit+encode/10` | yjs-v1 | 25 | 8 × 100 | 4.69 | 5.23 | 4.00 | 5.26 | 23.54 |
| chrome | `delta-roundtrip/10` | pulsify | 25 | 8 × 50 | 8.13 | 8.66 | 7.56 | 9.15 | 104.00 |
| chrome | `delta-roundtrip/10` | json-joy | 25 | 8 × 50 | 6.89 | 7.89 | 6.24 | 8.35 | 63.88 |
| chrome | `delta-roundtrip/10` | yjs-v2 | 25 | 8 × 50 | 17.03 | 18.54 | 14.79 | 18.83 | 32.94 |
| chrome | `delta-roundtrip/10` | loro | 25 | 8 × 50 | 17.65 | 18.60 | 16.44 | 19.10 | 86.00 |
| chrome | `delta-roundtrip/10` | yjs-v1 | 25 | 8 × 50 | 9.14 | 9.65 | 7.24 | 9.87 | 22.96 |
| chrome | `delta-roundtrip/1000` | pulsify | 25 | 16 × 5 | 14.00 | 16.06 | 12.31 | 19.88 | 104.00 |
| chrome | `delta-roundtrip/1000` | json-joy | 25 | 16 × 5 | 153.44 | 162.25 | 134.19 | 170.94 | 70.60 |
| chrome | `delta-roundtrip/1000` | yjs-v2 | 25 | 16 × 5 | 35.94 | 40.75 | 28.50 | 41.69 | 34.20 |
| chrome | `delta-roundtrip/1000` | loro | 25 | 16 × 5 | 31.06 | 33.06 | 28.75 | 33.38 | 88.00 |
| chrome | `delta-roundtrip/1000` | yjs-v1 | 25 | 16 × 5 | 26.19 | 33.56 | 19.50 | 34.69 | 25.20 |
| chrome | `initial-load+materialize/10` | pulsify | 25 | 8 × 10 | 22.06 | 24.50 | 21.56 | 25.63 | 284.00 |
| chrome | `initial-load+materialize/10` | json-joy | 25 | 8 × 10 | 11.94 | 14.44 | 11.06 | 14.81 | 439.00 |
| chrome | `initial-load+materialize/10` | yjs-v2 | 25 | 8 × 10 | 45.81 | 47.69 | 38.00 | 47.81 | 449.00 |
| chrome | `initial-load+materialize/10` | loro | 25 | 8 × 10 | 45.69 | 49.00 | 44.31 | 49.06 | 1030.00 |
| chrome | `initial-load+materialize/10` | yjs-v1 | 25 | 8 × 10 | 45.75 | 47.87 | 37.00 | 48.12 | 593.00 |
| chrome | `initial-load/1000` | pulsify | 25 | 2 × 2 | 780.00 | 888.75 | 747.50 | 923.75 | 17027.00 |
| chrome | `initial-load/1000` | json-joy | 25 | 2 × 2 | 327.50 | 396.25 | 306.25 | 462.50 | 36766.00 |
| chrome | `initial-load/1000` | yjs-v2 | 25 | 2 × 2 | 1045.00 | 1180.00 | 875.00 | 1241.25 | 30012.00 |
| chrome | `initial-load/1000` | loro | 25 | 2 × 2 | 200.00 | 228.75 | 180.00 | 236.25 | 49733.00 |
| chrome | `initial-load/1000` | yjs-v1 | 25 | 2 × 2 | 1237.50 | 1346.25 | 1105.00 | 1390.00 | 47879.00 |
| chrome | `initial-load+materialize/1000` | pulsify | 25 | 2 × 2 | 846.25 | 942.50 | 767.50 | 962.50 | 17027.00 |
| chrome | `initial-load+materialize/1000` | json-joy | 25 | 2 × 2 | 730.00 | 815.00 | 681.25 | 816.25 | 36766.00 |
| chrome | `initial-load+materialize/1000` | yjs-v2 | 25 | 2 × 2 | 1102.50 | 1230.00 | 961.25 | 1241.25 | 30012.00 |
| chrome | `initial-load+materialize/1000` | loro | 25 | 2 × 2 | 2311.25 | 2438.75 | 2115.00 | 2532.50 | 49733.00 |
| chrome | `initial-load+materialize/1000` | yjs-v1 | 25 | 2 × 2 | 1338.75 | 1501.25 | 1128.75 | 1530.00 | 47879.00 |
| chrome | `offline-merge/100-per-peer` | pulsify | 25 | 16 × 1 | 41.87 | 50.31 | 35.94 | 52.19 | 505.00 |
| chrome | `offline-merge/100-per-peer` | json-joy | 25 | 16 × 1 | 35.94 | 43.44 | 30.94 | 47.19 | 139.00 |
| chrome | `offline-merge/100-per-peer` | yjs-v2 | 25 | 16 × 1 | 70.00 | 84.69 | 58.75 | 85.63 | 97.00 |
| chrome | `offline-merge/100-per-peer` | loro | 25 | 16 × 1 | 192.19 | 233.44 | 167.81 | 248.75 | 1624.00 |
| chrome | `offline-merge/100-per-peer` | yjs-v1 | 25 | 16 × 1 | 49.06 | 55.94 | 35.94 | 60.31 | 75.00 |
| chrome | `upstream-map-conflict/16-peers` | pulsify | 25 | 16 × 1 | 61.56 | 69.06 | 54.38 | 72.50 | 1728.00 |
| chrome | `upstream-map-conflict/16-peers` | json-joy | 25 | 16 × 1 | 48.44 | 60.31 | 36.88 | 63.75 | 1024.00 |
| chrome | `upstream-map-conflict/16-peers` | yjs-v2 | 25 | 16 × 1 | 99.69 | 114.06 | 87.50 | 116.25 | 512.00 |
| chrome | `upstream-map-conflict/16-peers` | loro | 25 | 16 × 1 | 392.19 | 424.38 | 351.87 | 433.13 | 1536.00 |
| chrome | `upstream-map-conflict/16-peers` | yjs-v1 | 25 | 16 × 1 | 77.50 | 88.44 | 62.81 | 97.19 | 336.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | pulsify | 25 | 16 × 1 | 60.62 | 67.19 | 54.69 | 75.00 | 1728.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | json-joy | 25 | 16 × 1 | 50.94 | 59.69 | 44.69 | 60.62 | 1024.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | yjs-v2 | 25 | 16 × 1 | 72.81 | 77.19 | 45.63 | 78.44 | 512.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | loro | 25 | 16 × 1 | 236.87 | 251.25 | 222.19 | 252.81 | 1536.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | yjs-v1 | 25 | 16 × 1 | 51.88 | 58.44 | 41.87 | 60.62 | 336.00 |
| chrome | `aged-session/8-peers` | pulsify | 10 | 1 × 1 | 164350.00 | 196930.00 | 149050.00 | 196930.00 | 4415728.00 |
| chrome | `aged-session/8-peers` | json-joy | 10 | 1 × 1 | 179965.00 | 205330.00 | 175040.00 | 205330.00 | 1837175.00 |
| chrome | `aged-session/8-peers` | yjs-v2 | 10 | 1 × 1 | 102440.00 | 117205.00 | 94145.00 | 117205.00 | 934403.00 |
| chrome | `aged-session/8-peers` | loro | 10 | 1 × 1 | 372005.00 | 412160.00 | 356905.00 | 412160.00 | 958164.00 |
| chrome | `aged-session/8-peers` | yjs-v1 | 10 | 1 × 1 | 101880.00 | 137115.00 | 94545.00 | 137115.00 | 1260102.00 |
| chrome | `aged-encode/8-peers` | pulsify | 10 | 1 × 1 | 2385.00 | 2655.00 | 2350.00 | 2655.00 | 383432.00 |
| chrome | `aged-encode/8-peers` | json-joy | 10 | 1 × 1 | 540.00 | 630.00 | 505.00 | 630.00 | 24551.00 |
| chrome | `aged-encode/8-peers` | yjs-v2 | 10 | 1 × 1 | 1765.00 | 2190.00 | 1685.00 | 2190.00 | 45100.00 |
| chrome | `aged-encode/8-peers` | loro | 10 | 1 × 1 | 4330.00 | 4750.00 | 4225.00 | 4750.00 | 120980.00 |
| chrome | `aged-encode/8-peers` | yjs-v1 | 10 | 1 × 1 | 1540.00 | 1685.00 | 1475.00 | 1685.00 | 61348.00 |
| chrome | `aged-encode/8-peers` | loro-shallow | 10 | 1 × 1 | 27160.00 | 30065.00 | 26695.00 | 30065.00 | 130060.00 |
| chrome | `aged-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 15810.00 | 17605.00 | 13170.00 | 17605.00 | 383432.00 |
| chrome | `aged-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 1270.00 | 1470.00 | 1180.00 | 1470.00 | 24551.00 |
| chrome | `aged-load+materialize/8-peers` | yjs-v2 | 10 | 1 × 1 | 5500.00 | 5640.00 | 5270.00 | 5640.00 | 45100.00 |
| chrome | `aged-load+materialize/8-peers` | loro | 10 | 1 × 1 | 1790.00 | 1860.00 | 1710.00 | 1860.00 | 120980.00 |
| chrome | `aged-load+materialize/8-peers` | yjs-v1 | 10 | 1 × 1 | 5265.00 | 5935.00 | 5110.00 | 5935.00 | 61348.00 |
| chrome | `aged-load+materialize/8-peers` | loro-shallow | 10 | 1 × 1 | 2090.00 | 2220.00 | 2045.00 | 2220.00 | 130060.00 |
| chrome | `aged-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 9535.00 | 10135.00 | 9000.00 | 10135.00 | 198759.00 |
| chrome | `aged-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 5245.00 | 5870.00 | 5055.00 | 5870.00 | 36181.00 |
| chrome | `aged-catch-up/8-peers` | yjs-v2 | 10 | 1 × 1 | 5765.00 | 6215.00 | 5265.00 | 6215.00 | 27821.00 |
| chrome | `aged-catch-up/8-peers` | loro | 10 | 1 × 1 | 8570.00 | 8980.00 | 8205.00 | 8980.00 | 49144.00 |
| chrome | `aged-catch-up/8-peers` | yjs-v1 | 10 | 1 × 1 | 5460.00 | 6590.00 | 5115.00 | 6590.00 | 37641.00 |
| chrome | `proxy-overhead/read-count` | native-json-joy | 25 | 1 × 100000 | 0.02 | 0.02 | 0.01 | 0.02 | — |
| chrome | `proxy-overhead/read-count` | pulsify-direct | 25 | 1 × 100000 | 0.01 | 0.01 | 0.01 | 0.01 | — |
| chrome | `proxy-overhead/read-count` | pulsify-proxy | 25 | 1 × 100000 | 0.05 | 0.06 | 0.05 | 0.06 | — |
| chrome | `proxy-overhead/mutate-history-0` | native-json-joy | 25 | 40 × 200 | 0.46 | 0.50 | 0.44 | 0.50 | — |
| chrome | `proxy-overhead/mutate-history-0` | pulsify-direct | 25 | 40 × 200 | 0.53 | 0.57 | 0.38 | 0.62 | — |
| chrome | `proxy-overhead/mutate-history-0` | pulsify-proxy | 25 | 40 × 200 | 0.43 | 0.63 | 0.41 | 0.64 | — |
| chrome | `proxy-overhead/mutate-history-1000` | native-json-joy | 25 | 40 × 200 | 0.47 | 0.52 | 0.34 | 0.54 | — |
| chrome | `proxy-overhead/mutate-history-1000` | pulsify-direct | 25 | 40 × 200 | 0.33 | 0.37 | 0.30 | 0.40 | — |
| chrome | `proxy-overhead/mutate-history-1000` | pulsify-proxy | 25 | 40 × 200 | 0.37 | 0.42 | 0.34 | 0.44 | — |
| chrome | `proxy-overhead/mutate-history-5000` | native-json-joy | 25 | 40 × 200 | 0.45 | 0.48 | 0.44 | 0.49 | — |
| chrome | `proxy-overhead/mutate-history-5000` | pulsify-direct | 25 | 40 × 200 | 0.32 | 0.33 | 0.29 | 0.35 | — |
| chrome | `proxy-overhead/mutate-history-5000` | pulsify-proxy | 25 | 40 × 200 | 0.35 | 0.39 | 0.33 | 0.48 | — |
| node | `create/10` | pulsify | 25 | 5 × 20 | 25.25 | 30.76 | 11.23 | 36.19 | — |
| node | `create/10` | json-joy | 25 | 5 × 20 | 42.73 | 50.93 | 28.76 | 57.32 | — |
| node | `create/10` | yjs-v2 | 25 | 5 × 20 | 50.43 | 69.46 | 33.93 | 71.54 | — |
| node | `create/10` | loro | 25 | 5 × 20 | 65.93 | 79.79 | 62.64 | 81.58 | — |
| node | `create+encode/10` | pulsify | 25 | 5 × 20 | 33.90 | 43.15 | 25.42 | 47.19 | 284.00 |
| node | `create+encode/10` | json-joy | 25 | 5 × 20 | 33.43 | 43.67 | 19.48 | 61.24 | 439.00 |
| node | `create+encode/10` | yjs-v2 | 25 | 5 × 20 | 83.46 | 102.08 | 65.09 | 118.69 | 449.00 |
| node | `create+encode/10` | loro | 25 | 5 × 20 | 130.61 | 143.84 | 120.55 | 148.27 | 1030.00 |
| node | `create+encode/10` | yjs-v1 | 25 | 5 × 20 | 69.45 | 87.98 | 44.21 | 88.32 | 593.00 |
| node | `create/1000` | pulsify | 25 | 2 × 2 | 1642.01 | 1925.03 | 966.01 | 2135.29 | — |
| node | `create/1000` | json-joy | 25 | 2 × 2 | 2133.48 | 2869.80 | 963.36 | 3081.84 | — |
| node | `create/1000` | yjs-v2 | 25 | 2 × 2 | 1685.89 | 2044.01 | 541.75 | 2163.29 | — |
| node | `create/1000` | loro | 25 | 2 × 2 | 5051.49 | 5565.98 | 4761.58 | 5714.21 | — |
| node | `create+encode/1000` | pulsify | 25 | 2 × 2 | 1621.10 | 1797.48 | 1201.05 | 1948.94 | 17027.00 |
| node | `create+encode/1000` | json-joy | 25 | 2 × 2 | 2159.21 | 2382.63 | 1410.81 | 2388.93 | 36766.00 |
| node | `create+encode/1000` | yjs-v2 | 25 | 2 × 2 | 2897.18 | 4102.00 | 816.86 | 4162.85 | 30012.00 |
| node | `create+encode/1000` | loro | 25 | 2 × 2 | 7423.81 | 7888.67 | 6857.45 | 7947.48 | 49733.00 |
| node | `create+encode/1000` | yjs-v1 | 25 | 2 × 2 | 2467.56 | 3221.00 | 936.90 | 3574.09 | 47879.00 |
| node | `export-first/1000` | pulsify | 25 | 16 × 1 | 95.17 | 132.86 | 65.57 | 138.02 | 17027.00 |
| node | `export-first/1000` | json-joy | 25 | 16 × 1 | 300.47 | 347.83 | 257.43 | 355.00 | 36766.00 |
| node | `export-first/1000` | yjs-v2 | 25 | 16 × 1 | 693.41 | 1014.90 | 546.59 | 1194.13 | 30012.00 |
| node | `export-first/1000` | loro | 25 | 16 × 1 | 2541.72 | 2767.39 | 2334.96 | 2993.66 | 49733.00 |
| node | `export-first/1000` | yjs-v1 | 25 | 16 × 1 | 714.35 | 880.25 | 579.85 | 950.39 | 47879.00 |
| node | `export-repeat/1000` | pulsify | 25 | 40 × 1 | 11.25 | 13.31 | 5.89 | 14.70 | 17027.00 |
| node | `export-repeat/1000` | json-joy | 25 | 40 × 1 | 299.37 | 337.49 | 262.38 | 355.04 | 36766.00 |
| node | `export-repeat/1000` | yjs-v2 | 25 | 40 × 1 | 463.78 | 553.92 | 323.44 | 558.12 | 30012.00 |
| node | `export-repeat/1000` | loro | 25 | 40 × 1 | 98.62 | 113.40 | 81.39 | 136.47 | 49733.00 |
| node | `export-repeat/1000` | yjs-v1 | 25 | 40 × 1 | 548.73 | 620.20 | 347.38 | 662.06 | 47879.00 |
| node | `read-count/10` | pulsify | 25 | 1 × 100000 | 0.07 | 0.08 | 0.06 | 0.08 | — |
| node | `read-count/10` | json-joy | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.02 | — |
| node | `read-count/10` | yjs-v2 | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.03 | — |
| node | `read-count/10` | loro | 25 | 1 × 100000 | 0.19 | 0.20 | 0.17 | 0.20 | — |
| node | `mutate/history-0` | pulsify | 25 | 40 × 200 | 1.31 | 1.74 | 0.46 | 2.81 | — |
| node | `mutate/history-0` | json-joy | 25 | 40 × 200 | 1.04 | 1.25 | 0.33 | 1.36 | — |
| node | `mutate/history-0` | yjs-v2 | 25 | 40 × 200 | 2.42 | 2.74 | 1.99 | 3.66 | — |
| node | `mutate/history-0` | loro | 25 | 40 × 200 | 1.68 | 1.91 | 1.54 | 2.05 | — |
| node | `mutate/history-1000` | pulsify | 25 | 40 × 200 | 0.44 | 0.50 | 0.36 | 0.53 | — |
| node | `mutate/history-1000` | json-joy | 25 | 40 × 200 | 0.97 | 1.25 | 0.84 | 1.43 | — |
| node | `mutate/history-1000` | yjs-v2 | 25 | 40 × 200 | 2.15 | 2.44 | 1.97 | 2.88 | — |
| node | `mutate/history-1000` | loro | 25 | 40 × 200 | 1.52 | 1.69 | 1.35 | 1.74 | — |
| node | `mutate/history-5000` | pulsify | 25 | 40 × 200 | 0.39 | 0.44 | 0.35 | 0.48 | — |
| node | `mutate/history-5000` | json-joy | 25 | 40 × 200 | 0.92 | 1.09 | 0.82 | 1.10 | — |
| node | `mutate/history-5000` | yjs-v2 | 25 | 40 × 200 | 2.28 | 2.68 | 1.76 | 2.77 | — |
| node | `mutate/history-5000` | loro | 25 | 40 × 200 | 1.41 | 1.57 | 1.34 | 1.58 | — |
| node | `batch-mutate/100` | pulsify | 25 | 8 × 10 | 1.27 | 1.39 | 0.40 | 1.40 | — |
| node | `batch-mutate/100` | json-joy | 25 | 8 × 10 | 1.00 | 1.08 | 0.87 | 1.18 | — |
| node | `batch-mutate/100` | yjs-v2 | 25 | 8 × 10 | 0.83 | 0.98 | 0.31 | 1.14 | — |
| node | `batch-mutate/100` | loro | 25 | 8 × 10 | 0.75 | 0.80 | 0.70 | 0.81 | — |
| node | `list-append/10` | pulsify | 25 | 10 × 100 | 4.29 | 6.12 | 2.47 | 7.43 | — |
| node | `list-append/10` | json-joy | 25 | 10 × 100 | 3.72 | 6.46 | 2.38 | 7.55 | — |
| node | `list-append/10` | yjs-v2 | 25 | 10 × 100 | 4.38 | 5.68 | 2.67 | 6.30 | — |
| node | `list-append/10` | loro | 25 | 10 × 100 | 6.50 | 9.00 | 5.70 | 10.24 | — |
| node | `batch-append/100` | pulsify | 25 | 4 × 5 | 3.89 | 4.29 | 2.15 | 4.33 | — |
| node | `batch-append/100` | json-joy | 25 | 4 × 5 | 3.43 | 4.31 | 1.39 | 5.10 | — |
| node | `batch-append/100` | yjs-v2 | 25 | 4 × 5 | 2.92 | 3.90 | 1.13 | 4.57 | — |
| node | `batch-append/100` | loro | 25 | 4 × 5 | 5.17 | 5.64 | 4.76 | 5.87 | — |
| node | `edit+encode/10` | pulsify | 25 | 8 × 100 | 5.67 | 6.53 | 4.98 | 6.82 | 104.00 |
| node | `edit+encode/10` | json-joy | 25 | 8 × 100 | 5.23 | 6.69 | 4.26 | 10.81 | 58.79 |
| node | `edit+encode/10` | yjs-v2 | 25 | 8 × 100 | 13.49 | 16.84 | 9.92 | 17.92 | 33.44 |
| node | `edit+encode/10` | loro | 25 | 8 × 100 | 10.88 | 12.03 | 10.40 | 12.13 | 86.57 |
| node | `edit+encode/10` | yjs-v1 | 25 | 8 × 100 | 7.50 | 8.62 | 5.27 | 11.46 | 23.54 |
| node | `delta-roundtrip/10` | pulsify | 25 | 8 × 50 | 11.93 | 16.07 | 9.56 | 17.33 | 104.00 |
| node | `delta-roundtrip/10` | json-joy | 25 | 8 × 50 | 9.18 | 12.19 | 7.10 | 15.95 | 63.88 |
| node | `delta-roundtrip/10` | yjs-v2 | 25 | 8 × 50 | 22.00 | 36.42 | 18.88 | 44.85 | 32.94 |
| node | `delta-roundtrip/10` | loro | 25 | 8 × 50 | 21.99 | 25.07 | 20.16 | 25.26 | 86.00 |
| node | `delta-roundtrip/10` | yjs-v1 | 25 | 8 × 50 | 13.17 | 17.44 | 8.27 | 26.65 | 22.96 |
| node | `delta-roundtrip/1000` | pulsify | 25 | 16 × 5 | 19.97 | 25.26 | 14.54 | 58.27 | 104.00 |
| node | `delta-roundtrip/1000` | json-joy | 25 | 16 × 5 | 153.44 | 182.69 | 129.17 | 237.14 | 70.60 |
| node | `delta-roundtrip/1000` | yjs-v2 | 25 | 16 × 5 | 52.85 | 61.24 | 48.61 | 181.73 | 34.20 |
| node | `delta-roundtrip/1000` | loro | 25 | 16 × 5 | 43.90 | 51.26 | 39.19 | 57.61 | 88.00 |
| node | `delta-roundtrip/1000` | yjs-v1 | 25 | 16 × 5 | 43.74 | 47.26 | 39.28 | 47.35 | 25.20 |
| node | `initial-load+materialize/10` | pulsify | 25 | 8 × 10 | 33.56 | 39.23 | 18.35 | 43.49 | 284.00 |
| node | `initial-load+materialize/10` | json-joy | 25 | 8 × 10 | 18.22 | 21.24 | 12.31 | 30.47 | 439.00 |
| node | `initial-load+materialize/10` | yjs-v2 | 25 | 8 × 10 | 75.23 | 92.01 | 48.20 | 94.47 | 449.00 |
| node | `initial-load+materialize/10` | loro | 25 | 8 × 10 | 61.23 | 67.53 | 57.15 | 69.14 | 1030.00 |
| node | `initial-load+materialize/10` | yjs-v1 | 25 | 8 × 10 | 73.64 | 107.20 | 40.86 | 136.89 | 593.00 |
| node | `initial-load/1000` | pulsify | 25 | 2 × 2 | 1624.26 | 1815.41 | 1380.20 | 1915.32 | 17027.00 |
| node | `initial-load/1000` | json-joy | 25 | 2 × 2 | 584.41 | 709.64 | 364.20 | 787.06 | 36766.00 |
| node | `initial-load/1000` | yjs-v2 | 25 | 2 × 2 | 2189.34 | 3182.59 | 1568.28 | 3357.80 | 30012.00 |
| node | `initial-load/1000` | loro | 25 | 2 × 2 | 346.97 | 410.93 | 270.31 | 421.18 | 49733.00 |
| node | `initial-load/1000` | yjs-v1 | 25 | 2 × 2 | 2421.11 | 3056.81 | 870.79 | 3230.33 | 47879.00 |
| node | `initial-load+materialize/1000` | pulsify | 25 | 2 × 2 | 1623.70 | 1824.64 | 1392.72 | 1842.82 | 17027.00 |
| node | `initial-load+materialize/1000` | json-joy | 25 | 2 × 2 | 1038.24 | 1256.34 | 949.40 | 1292.30 | 36766.00 |
| node | `initial-load+materialize/1000` | yjs-v2 | 25 | 2 × 2 | 2396.17 | 3878.95 | 1558.56 | 3879.73 | 30012.00 |
| node | `initial-load+materialize/1000` | loro | 25 | 2 × 2 | 2884.74 | 3190.98 | 2582.21 | 3299.72 | 49733.00 |
| node | `initial-load+materialize/1000` | yjs-v1 | 25 | 2 × 2 | 2547.78 | 3120.71 | 1046.80 | 3170.25 | 47879.00 |
| node | `offline-merge/100-per-peer` | pulsify | 25 | 16 × 1 | 46.45 | 93.99 | 37.14 | 118.13 | 505.00 |
| node | `offline-merge/100-per-peer` | json-joy | 25 | 16 × 1 | 44.22 | 54.28 | 34.56 | 55.28 | 139.00 |
| node | `offline-merge/100-per-peer` | yjs-v2 | 25 | 16 × 1 | 68.31 | 153.44 | 57.34 | 175.57 | 97.00 |
| node | `offline-merge/100-per-peer` | loro | 25 | 16 × 1 | 241.27 | 273.49 | 214.03 | 279.47 | 1624.00 |
| node | `offline-merge/100-per-peer` | yjs-v1 | 25 | 16 × 1 | 45.50 | 53.52 | 32.70 | 97.28 | 75.00 |
| node | `upstream-map-conflict/16-peers` | pulsify | 25 | 16 × 1 | 86.05 | 94.62 | 64.92 | 95.06 | 1728.00 |
| node | `upstream-map-conflict/16-peers` | json-joy | 25 | 16 × 1 | 58.53 | 82.56 | 41.76 | 84.85 | 1024.00 |
| node | `upstream-map-conflict/16-peers` | yjs-v2 | 25 | 16 × 1 | 85.53 | 121.34 | 68.42 | 122.21 | 512.00 |
| node | `upstream-map-conflict/16-peers` | loro | 25 | 16 × 1 | 464.48 | 510.17 | 428.43 | 517.58 | 1536.00 |
| node | `upstream-map-conflict/16-peers` | yjs-v1 | 25 | 16 × 1 | 80.54 | 100.89 | 64.04 | 110.25 | 336.00 |
| node | `upstream-map-conflict-batch/16-peers` | pulsify | 25 | 16 × 1 | 82.94 | 91.90 | 55.49 | 94.51 | 1728.00 |
| node | `upstream-map-conflict-batch/16-peers` | json-joy | 25 | 16 × 1 | 59.26 | 68.77 | 42.65 | 72.25 | 1024.00 |
| node | `upstream-map-conflict-batch/16-peers` | yjs-v2 | 25 | 16 × 1 | 52.33 | 94.57 | 39.04 | 124.97 | 512.00 |
| node | `upstream-map-conflict-batch/16-peers` | loro | 25 | 16 × 1 | 283.95 | 315.85 | 249.62 | 347.05 | 1536.00 |
| node | `upstream-map-conflict-batch/16-peers` | yjs-v1 | 25 | 16 × 1 | 45.51 | 64.19 | 33.40 | 100.54 | 336.00 |
| node | `aged-session/8-peers` | pulsify | 10 | 1 × 1 | 207322.79 | 283139.87 | 190445.08 | 283139.87 | 4415728.00 |
| node | `aged-session/8-peers` | json-joy | 10 | 1 × 1 | 249339.58 | 382566.63 | 212485.08 | 382566.63 | 1837175.00 |
| node | `aged-session/8-peers` | yjs-v2 | 10 | 1 × 1 | 161282.38 | 171183.87 | 137760.17 | 171183.87 | 934403.00 |
| node | `aged-session/8-peers` | loro | 10 | 1 × 1 | 495820.25 | 528281.33 | 459372.08 | 528281.33 | 958164.00 |
| node | `aged-session/8-peers` | yjs-v1 | 10 | 1 × 1 | 156493.63 | 170910.21 | 136781.13 | 170910.21 | 1260102.00 |
| node | `aged-encode/8-peers` | pulsify | 10 | 1 × 1 | 3233.83 | 3815.17 | 2381.33 | 3815.17 | 383432.00 |
| node | `aged-encode/8-peers` | json-joy | 10 | 1 × 1 | 860.63 | 1104.67 | 584.50 | 1104.67 | 24551.00 |
| node | `aged-encode/8-peers` | yjs-v2 | 10 | 1 × 1 | 4550.96 | 5444.29 | 2337.04 | 5444.29 | 45100.00 |
| node | `aged-encode/8-peers` | loro | 10 | 1 × 1 | 5985.33 | 6216.92 | 5423.08 | 6216.92 | 120980.00 |
| node | `aged-encode/8-peers` | yjs-v1 | 10 | 1 × 1 | 3680.17 | 5084.88 | 944.00 | 5084.88 | 61348.00 |
| node | `aged-encode/8-peers` | loro-shallow | 10 | 1 × 1 | 36521.67 | 38422.63 | 34752.71 | 38422.63 | 130060.00 |
| node | `aged-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 27017.83 | 34362.21 | 24290.17 | 34362.21 | 383432.00 |
| node | `aged-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 1745.42 | 1873.46 | 1704.67 | 1873.46 | 24551.00 |
| node | `aged-load+materialize/8-peers` | yjs-v2 | 10 | 1 × 1 | 10672.12 | 14631.63 | 7977.38 | 14631.63 | 45100.00 |
| node | `aged-load+materialize/8-peers` | loro | 10 | 1 × 1 | 2368.96 | 2630.63 | 2192.25 | 2630.63 | 120980.00 |
| node | `aged-load+materialize/8-peers` | yjs-v1 | 10 | 1 × 1 | 9891.17 | 16640.33 | 6785.17 | 16640.33 | 61348.00 |
| node | `aged-load+materialize/8-peers` | loro-shallow | 10 | 1 × 1 | 2742.38 | 3105.29 | 2613.00 | 3105.29 | 130060.00 |
| node | `aged-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 13325.67 | 15940.58 | 11876.58 | 15940.58 | 198759.00 |
| node | `aged-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 7366.96 | 8003.33 | 6437.17 | 8003.33 | 36181.00 |
| node | `aged-catch-up/8-peers` | yjs-v2 | 10 | 1 × 1 | 10589.62 | 13131.79 | 9454.00 | 13131.79 | 27821.00 |
| node | `aged-catch-up/8-peers` | loro | 10 | 1 × 1 | 10791.83 | 12090.25 | 10510.46 | 12090.25 | 49144.00 |
| node | `aged-catch-up/8-peers` | yjs-v1 | 10 | 1 × 1 | 9008.75 | 13504.63 | 7593.71 | 13504.63 | 37641.00 |
| node | `proxy-overhead/read-count` | native-json-joy | 25 | 1 × 100000 | 0.02 | 0.03 | 0.02 | 0.03 | — |
| node | `proxy-overhead/read-count` | pulsify-direct | 25 | 1 × 100000 | 0.01 | 0.02 | 0.01 | 0.02 | — |
| node | `proxy-overhead/read-count` | pulsify-proxy | 25 | 1 × 100000 | 0.08 | 0.08 | 0.07 | 0.09 | — |
| node | `proxy-overhead/mutate-history-0` | native-json-joy | 25 | 40 × 200 | 1.11 | 1.30 | 0.87 | 1.32 | — |
| node | `proxy-overhead/mutate-history-0` | pulsify-direct | 25 | 40 × 200 | 1.17 | 1.68 | 0.39 | 3.62 | — |
| node | `proxy-overhead/mutate-history-0` | pulsify-proxy | 25 | 40 × 200 | 1.01 | 1.55 | 0.40 | 1.87 | — |
| node | `proxy-overhead/mutate-history-1000` | native-json-joy | 25 | 40 × 200 | 0.96 | 1.08 | 0.87 | 1.09 | — |
| node | `proxy-overhead/mutate-history-1000` | pulsify-direct | 25 | 40 × 200 | 0.39 | 0.43 | 0.35 | 0.44 | — |
| node | `proxy-overhead/mutate-history-1000` | pulsify-proxy | 25 | 40 × 200 | 0.44 | 0.47 | 0.39 | 0.47 | — |
| node | `proxy-overhead/mutate-history-5000` | native-json-joy | 25 | 40 × 200 | 0.93 | 1.13 | 0.83 | 1.13 | — |
| node | `proxy-overhead/mutate-history-5000` | pulsify-direct | 25 | 40 × 200 | 0.39 | 0.45 | 0.34 | 0.49 | — |
| node | `proxy-overhead/mutate-history-5000` | pulsify-proxy | 25 | 40 × 200 | 0.43 | 0.50 | 0.38 | 0.52 | — |
| bun | `create/10` | pulsify | 25 | 5 × 20 | 5.21 | 7.97 | 4.55 | 8.23 | — |
| bun | `create/10` | json-joy | 25 | 5 × 20 | 5.88 | 7.12 | 5.43 | 7.71 | — |
| bun | `create/10` | yjs-v2 | 25 | 5 × 20 | 7.86 | 9.99 | 7.14 | 11.43 | — |
| bun | `create/10` | loro | 25 | 5 × 20 | 40.74 | 48.44 | 38.55 | 50.54 | — |
| bun | `create+encode/10` | pulsify | 25 | 5 × 20 | 7.56 | 10.34 | 6.20 | 10.38 | 284.00 |
| bun | `create+encode/10` | json-joy | 25 | 5 × 20 | 8.63 | 10.36 | 7.93 | 12.87 | 439.00 |
| bun | `create+encode/10` | yjs-v2 | 25 | 5 × 20 | 14.83 | 16.62 | 13.52 | 17.08 | 449.00 |
| bun | `create+encode/10` | loro | 25 | 5 × 20 | 81.47 | 93.21 | 76.83 | 93.55 | 1030.00 |
| bun | `create+encode/10` | yjs-v1 | 25 | 5 × 20 | 11.63 | 12.63 | 10.69 | 12.89 | 593.00 |
| bun | `create/1000` | pulsify | 25 | 2 × 2 | 264.21 | 292.98 | 250.34 | 293.28 | — |
| bun | `create/1000` | json-joy | 25 | 2 × 2 | 457.14 | 501.78 | 436.25 | 513.21 | — |
| bun | `create/1000` | yjs-v2 | 25 | 2 × 2 | 313.11 | 339.00 | 296.56 | 351.06 | — |
| bun | `create/1000` | loro | 25 | 2 × 2 | 3179.97 | 3555.76 | 3029.21 | 4197.83 | — |
| bun | `create+encode/1000` | pulsify | 25 | 2 × 2 | 318.10 | 341.94 | 287.92 | 344.36 | 17027.00 |
| bun | `create+encode/1000` | json-joy | 25 | 2 × 2 | 714.44 | 759.62 | 672.73 | 765.00 | 36766.00 |
| bun | `create+encode/1000` | yjs-v2 | 25 | 2 × 2 | 473.49 | 553.34 | 432.46 | 563.06 | 30012.00 |
| bun | `create+encode/1000` | loro | 25 | 2 × 2 | 5283.65 | 5603.39 | 4700.85 | 5626.46 | 49733.00 |
| bun | `create+encode/1000` | yjs-v1 | 25 | 2 × 2 | 503.53 | 540.86 | 482.54 | 581.11 | 47879.00 |
| bun | `export-first/1000` | pulsify | 25 | 16 × 1 | 38.76 | 59.19 | 32.43 | 117.46 | 17027.00 |
| bun | `export-first/1000` | json-joy | 25 | 16 × 1 | 276.16 | 316.79 | 257.69 | 381.16 | 36766.00 |
| bun | `export-first/1000` | yjs-v2 | 25 | 16 × 1 | 168.46 | 206.64 | 150.70 | 319.23 | 30012.00 |
| bun | `export-first/1000` | loro | 25 | 16 × 1 | 1752.27 | 1951.91 | 1588.45 | 2036.47 | 49733.00 |
| bun | `export-first/1000` | yjs-v1 | 25 | 16 × 1 | 194.33 | 243.41 | 178.62 | 338.23 | 47879.00 |
| bun | `export-repeat/1000` | pulsify | 25 | 40 × 1 | 3.76 | 4.35 | 3.43 | 4.40 | 17027.00 |
| bun | `export-repeat/1000` | json-joy | 25 | 40 × 1 | 247.69 | 265.29 | 235.56 | 282.86 | 36766.00 |
| bun | `export-repeat/1000` | yjs-v2 | 25 | 40 × 1 | 146.41 | 176.76 | 140.05 | 187.38 | 30012.00 |
| bun | `export-repeat/1000` | loro | 25 | 40 × 1 | 39.21 | 45.64 | 37.67 | 46.56 | 49733.00 |
| bun | `export-repeat/1000` | yjs-v1 | 25 | 40 × 1 | 180.18 | 208.28 | 169.90 | 227.89 | 47879.00 |
| bun | `read-count/10` | pulsify | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.02 | — |
| bun | `read-count/10` | json-joy | 25 | 1 × 100000 | 0.01 | 0.01 | 0.01 | 0.01 | — |
| bun | `read-count/10` | yjs-v2 | 25 | 1 × 100000 | 0.01 | 0.01 | 0.01 | 0.01 | — |
| bun | `read-count/10` | loro | 25 | 1 × 100000 | 0.13 | 0.15 | 0.13 | 0.15 | — |
| bun | `mutate/history-0` | pulsify | 25 | 40 × 200 | 0.22 | 0.30 | 0.19 | 0.35 | — |
| bun | `mutate/history-0` | json-joy | 25 | 40 × 200 | 0.22 | 0.24 | 0.20 | 0.25 | — |
| bun | `mutate/history-0` | yjs-v2 | 25 | 40 × 200 | 0.79 | 0.97 | 0.75 | 0.98 | — |
| bun | `mutate/history-0` | loro | 25 | 40 × 200 | 1.22 | 1.44 | 1.14 | 1.44 | — |
| bun | `mutate/history-1000` | pulsify | 25 | 40 × 200 | 0.20 | 0.22 | 0.19 | 0.23 | — |
| bun | `mutate/history-1000` | json-joy | 25 | 40 × 200 | 0.21 | 0.25 | 0.20 | 0.29 | — |
| bun | `mutate/history-1000` | yjs-v2 | 25 | 40 × 200 | 0.78 | 0.82 | 0.75 | 0.83 | — |
| bun | `mutate/history-1000` | loro | 25 | 40 × 200 | 1.25 | 1.36 | 1.16 | 1.37 | — |
| bun | `mutate/history-5000` | pulsify | 25 | 40 × 200 | 0.19 | 0.21 | 0.19 | 0.23 | — |
| bun | `mutate/history-5000` | json-joy | 25 | 40 × 200 | 0.21 | 0.23 | 0.21 | 0.24 | — |
| bun | `mutate/history-5000` | yjs-v2 | 25 | 40 × 200 | 0.77 | 0.86 | 0.73 | 1.18 | — |
| bun | `mutate/history-5000` | loro | 25 | 40 × 200 | 1.18 | 1.28 | 1.15 | 1.30 | — |
| bun | `batch-mutate/100` | pulsify | 25 | 8 × 10 | 0.19 | 0.20 | 0.18 | 0.20 | — |
| bun | `batch-mutate/100` | json-joy | 25 | 8 × 10 | 0.19 | 0.20 | 0.19 | 0.21 | — |
| bun | `batch-mutate/100` | yjs-v2 | 25 | 8 × 10 | 0.14 | 0.15 | 0.13 | 0.16 | — |
| bun | `batch-mutate/100` | loro | 25 | 8 × 10 | 0.45 | 0.49 | 0.45 | 0.49 | — |
| bun | `list-append/10` | pulsify | 25 | 10 × 100 | 0.75 | 0.85 | 0.66 | 0.92 | — |
| bun | `list-append/10` | json-joy | 25 | 10 × 100 | 0.69 | 0.83 | 0.63 | 1.27 | — |
| bun | `list-append/10` | yjs-v2 | 25 | 10 × 100 | 1.12 | 1.22 | 1.09 | 1.27 | — |
| bun | `list-append/10` | loro | 25 | 10 × 100 | 3.93 | 4.06 | 3.88 | 4.21 | — |
| bun | `batch-append/100` | pulsify | 25 | 4 × 5 | 0.64 | 0.72 | 0.62 | 0.74 | — |
| bun | `batch-append/100` | json-joy | 25 | 4 × 5 | 0.63 | 0.65 | 0.62 | 0.66 | — |
| bun | `batch-append/100` | yjs-v2 | 25 | 4 × 5 | 0.67 | 0.69 | 0.65 | 0.80 | — |
| bun | `batch-append/100` | loro | 25 | 4 × 5 | 3.15 | 3.25 | 3.08 | 3.31 | — |
| bun | `edit+encode/10` | pulsify | 25 | 8 × 100 | 1.22 | 1.42 | 1.05 | 1.54 | 104.00 |
| bun | `edit+encode/10` | json-joy | 25 | 8 × 100 | 2.02 | 2.78 | 1.78 | 2.88 | 58.79 |
| bun | `edit+encode/10` | yjs-v2 | 25 | 8 × 100 | 4.81 | 6.47 | 4.46 | 6.96 | 33.44 |
| bun | `edit+encode/10` | loro | 25 | 8 × 100 | 7.28 | 7.96 | 6.62 | 9.13 | 86.57 |
| bun | `edit+encode/10` | yjs-v1 | 25 | 8 × 100 | 1.92 | 2.40 | 1.68 | 2.62 | 23.54 |
| bun | `delta-roundtrip/10` | pulsify | 25 | 8 × 50 | 2.91 | 3.39 | 2.55 | 3.41 | 104.00 |
| bun | `delta-roundtrip/10` | json-joy | 25 | 8 × 50 | 3.13 | 3.66 | 2.94 | 4.14 | 63.88 |
| bun | `delta-roundtrip/10` | yjs-v2 | 25 | 8 × 50 | 6.58 | 7.51 | 6.17 | 7.54 | 32.94 |
| bun | `delta-roundtrip/10` | loro | 25 | 8 × 50 | 14.50 | 15.80 | 13.41 | 16.71 | 86.00 |
| bun | `delta-roundtrip/10` | yjs-v1 | 25 | 8 × 50 | 3.23 | 3.46 | 3.01 | 3.53 | 22.96 |
| bun | `delta-roundtrip/1000` | pulsify | 25 | 16 × 5 | 4.27 | 4.99 | 3.99 | 7.37 | 104.00 |
| bun | `delta-roundtrip/1000` | json-joy | 25 | 16 × 5 | 109.33 | 118.01 | 100.15 | 122.10 | 70.60 |
| bun | `delta-roundtrip/1000` | yjs-v2 | 25 | 16 × 5 | 16.46 | 21.69 | 15.85 | 23.31 | 34.20 |
| bun | `delta-roundtrip/1000` | loro | 25 | 16 × 5 | 23.17 | 26.91 | 21.83 | 34.40 | 88.00 |
| bun | `delta-roundtrip/1000` | yjs-v1 | 25 | 16 × 5 | 12.99 | 15.10 | 12.23 | 15.83 | 25.20 |
| bun | `initial-load+materialize/10` | pulsify | 25 | 8 × 10 | 7.42 | 8.09 | 7.07 | 8.35 | 284.00 |
| bun | `initial-load+materialize/10` | json-joy | 25 | 8 × 10 | 9.20 | 9.84 | 8.96 | 13.23 | 439.00 |
| bun | `initial-load+materialize/10` | yjs-v2 | 25 | 8 × 10 | 11.12 | 11.67 | 10.69 | 11.76 | 449.00 |
| bun | `initial-load+materialize/10` | loro | 25 | 8 × 10 | 36.19 | 37.88 | 34.61 | 38.01 | 1030.00 |
| bun | `initial-load+materialize/10` | yjs-v1 | 25 | 8 × 10 | 12.22 | 12.65 | 11.46 | 12.66 | 593.00 |
| bun | `initial-load/1000` | pulsify | 25 | 2 × 2 | 330.84 | 348.97 | 318.56 | 357.59 | 17027.00 |
| bun | `initial-load/1000` | json-joy | 25 | 2 × 2 | 255.84 | 266.87 | 246.19 | 276.68 | 36766.00 |
| bun | `initial-load/1000` | yjs-v2 | 25 | 2 × 2 | 435.73 | 460.39 | 416.05 | 466.22 | 30012.00 |
| bun | `initial-load/1000` | loro | 25 | 2 × 2 | 143.69 | 148.03 | 137.72 | 154.19 | 49733.00 |
| bun | `initial-load/1000` | yjs-v1 | 25 | 2 × 2 | 525.76 | 575.72 | 510.05 | 611.96 | 47879.00 |
| bun | `initial-load+materialize/1000` | pulsify | 25 | 2 × 2 | 345.60 | 351.67 | 327.35 | 399.21 | 17027.00 |
| bun | `initial-load+materialize/1000` | json-joy | 25 | 2 × 2 | 628.51 | 651.61 | 616.06 | 654.55 | 36766.00 |
| bun | `initial-load+materialize/1000` | yjs-v2 | 25 | 2 × 2 | 504.79 | 531.95 | 482.52 | 545.73 | 30012.00 |
| bun | `initial-load+materialize/1000` | loro | 25 | 2 × 2 | 1615.84 | 1676.95 | 1587.52 | 1690.10 | 49733.00 |
| bun | `initial-load+materialize/1000` | yjs-v1 | 25 | 2 × 2 | 601.39 | 619.56 | 578.74 | 621.90 | 47879.00 |
| bun | `offline-merge/100-per-peer` | pulsify | 25 | 16 × 1 | 23.57 | 40.31 | 16.66 | 45.14 | 505.00 |
| bun | `offline-merge/100-per-peer` | json-joy | 25 | 16 × 1 | 25.61 | 46.10 | 23.24 | 67.66 | 139.00 |
| bun | `offline-merge/100-per-peer` | yjs-v2 | 25 | 16 × 1 | 23.66 | 32.04 | 20.62 | 36.47 | 97.00 |
| bun | `offline-merge/100-per-peer` | loro | 25 | 16 × 1 | 137.35 | 213.14 | 130.33 | 433.71 | 1624.00 |
| bun | `offline-merge/100-per-peer` | yjs-v1 | 25 | 16 × 1 | 17.00 | 29.99 | 14.74 | 43.73 | 75.00 |
| bun | `upstream-map-conflict/16-peers` | pulsify | 25 | 16 × 1 | 34.46 | 38.01 | 31.07 | 44.39 | 1728.00 |
| bun | `upstream-map-conflict/16-peers` | json-joy | 25 | 16 × 1 | 27.03 | 36.43 | 24.19 | 37.40 | 1024.00 |
| bun | `upstream-map-conflict/16-peers` | yjs-v2 | 25 | 16 × 1 | 52.09 | 57.85 | 49.50 | 59.98 | 512.00 |
| bun | `upstream-map-conflict/16-peers` | loro | 25 | 16 × 1 | 321.90 | 347.28 | 304.35 | 367.47 | 1536.00 |
| bun | `upstream-map-conflict/16-peers` | yjs-v1 | 25 | 16 × 1 | 40.52 | 48.04 | 37.47 | 57.41 | 336.00 |
| bun | `upstream-map-conflict-batch/16-peers` | pulsify | 25 | 16 × 1 | 33.14 | 38.72 | 29.68 | 44.11 | 1728.00 |
| bun | `upstream-map-conflict-batch/16-peers` | json-joy | 25 | 16 × 1 | 26.22 | 32.13 | 23.62 | 45.41 | 1024.00 |
| bun | `upstream-map-conflict-batch/16-peers` | yjs-v2 | 25 | 16 × 1 | 34.25 | 37.57 | 31.08 | 93.38 | 512.00 |
| bun | `upstream-map-conflict-batch/16-peers` | loro | 25 | 16 × 1 | 179.02 | 210.39 | 169.63 | 228.54 | 1536.00 |
| bun | `upstream-map-conflict-batch/16-peers` | yjs-v1 | 25 | 16 × 1 | 22.48 | 26.77 | 20.44 | 28.17 | 336.00 |
| bun | `aged-session/8-peers` | pulsify | 10 | 1 × 1 | 150444.21 | 221369.71 | 125499.83 | 221369.71 | 4415728.00 |
| bun | `aged-session/8-peers` | json-joy | 10 | 1 × 1 | 172385.54 | 274180.50 | 135445.12 | 274180.50 | 1837175.00 |
| bun | `aged-session/8-peers` | yjs-v2 | 10 | 1 × 1 | 121785.79 | 195918.21 | 104756.54 | 195918.21 | 934403.00 |
| bun | `aged-session/8-peers` | loro | 10 | 1 × 1 | 374377.75 | 391193.50 | 324671.17 | 391193.50 | 958164.00 |
| bun | `aged-session/8-peers` | yjs-v1 | 10 | 1 × 1 | 122835.29 | 171503.87 | 101914.33 | 171503.87 | 1260102.00 |
| bun | `aged-encode/8-peers` | pulsify | 10 | 1 × 1 | 2005.58 | 2359.58 | 1910.83 | 2359.58 | 383432.00 |
| bun | `aged-encode/8-peers` | json-joy | 10 | 1 × 1 | 465.96 | 629.58 | 396.67 | 629.58 | 24551.00 |
| bun | `aged-encode/8-peers` | yjs-v2 | 10 | 1 × 1 | 701.96 | 1590.50 | 601.50 | 1590.50 | 45100.00 |
| bun | `aged-encode/8-peers` | loro | 10 | 1 × 1 | 3959.12 | 4818.29 | 3818.50 | 4818.29 | 120980.00 |
| bun | `aged-encode/8-peers` | yjs-v1 | 10 | 1 × 1 | 582.92 | 774.63 | 501.42 | 774.63 | 61348.00 |
| bun | `aged-encode/8-peers` | loro-shallow | 10 | 1 × 1 | 24076.50 | 24983.25 | 23330.46 | 24983.25 | 130060.00 |
| bun | `aged-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 8182.37 | 9117.50 | 7742.21 | 9117.50 | 383432.00 |
| bun | `aged-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 959.96 | 1534.21 | 890.21 | 1534.21 | 24551.00 |
| bun | `aged-load+materialize/8-peers` | yjs-v2 | 10 | 1 × 1 | 3265.04 | 3871.08 | 3152.83 | 3871.08 | 45100.00 |
| bun | `aged-load+materialize/8-peers` | loro | 10 | 1 × 1 | 1402.87 | 1527.08 | 1347.92 | 1527.08 | 120980.00 |
| bun | `aged-load+materialize/8-peers` | yjs-v1 | 10 | 1 × 1 | 3232.38 | 5698.79 | 3041.67 | 5698.79 | 61348.00 |
| bun | `aged-load+materialize/8-peers` | loro-shallow | 10 | 1 × 1 | 1646.67 | 1760.75 | 1585.88 | 1760.75 | 130060.00 |
| bun | `aged-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 5622.92 | 7846.13 | 5284.87 | 7846.13 | 198759.00 |
| bun | `aged-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 2507.46 | 3731.04 | 2294.71 | 3731.04 | 36181.00 |
| bun | `aged-catch-up/8-peers` | yjs-v2 | 10 | 1 × 1 | 3037.00 | 3511.12 | 2807.38 | 3511.12 | 27821.00 |
| bun | `aged-catch-up/8-peers` | loro | 10 | 1 × 1 | 7243.67 | 7615.42 | 7044.50 | 7615.42 | 49144.00 |
| bun | `aged-catch-up/8-peers` | yjs-v1 | 10 | 1 × 1 | 2819.79 | 4245.33 | 2614.25 | 4245.33 | 37641.00 |
| bun | `proxy-overhead/read-count` | native-json-joy | 25 | 1 × 100000 | 0.01 | 0.01 | 0.01 | 0.01 | — |
| bun | `proxy-overhead/read-count` | pulsify-direct | 25 | 1 × 100000 | 0.01 | 0.01 | 0.00 | 0.01 | — |
| bun | `proxy-overhead/read-count` | pulsify-proxy | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.02 | — |
| bun | `proxy-overhead/mutate-history-0` | native-json-joy | 25 | 40 × 200 | 0.22 | 0.23 | 0.22 | 0.23 | — |
| bun | `proxy-overhead/mutate-history-0` | pulsify-direct | 25 | 40 × 200 | 0.21 | 0.22 | 0.20 | 0.25 | — |
| bun | `proxy-overhead/mutate-history-0` | pulsify-proxy | 25 | 40 × 200 | 0.22 | 0.23 | 0.21 | 0.24 | — |
| bun | `proxy-overhead/mutate-history-1000` | native-json-joy | 25 | 40 × 200 | 0.22 | 0.25 | 0.21 | 0.26 | — |
| bun | `proxy-overhead/mutate-history-1000` | pulsify-direct | 25 | 40 × 200 | 0.21 | 0.21 | 0.20 | 0.22 | — |
| bun | `proxy-overhead/mutate-history-1000` | pulsify-proxy | 25 | 40 × 200 | 0.21 | 0.22 | 0.21 | 0.23 | — |
| bun | `proxy-overhead/mutate-history-5000` | native-json-joy | 25 | 40 × 200 | 0.22 | 0.25 | 0.22 | 0.25 | — |
| bun | `proxy-overhead/mutate-history-5000` | pulsify-direct | 25 | 40 × 200 | 0.21 | 0.23 | 0.20 | 0.24 | — |
| bun | `proxy-overhead/mutate-history-5000` | pulsify-proxy | 25 | 40 × 200 | 0.22 | 0.22 | 0.21 | 0.24 | — |
