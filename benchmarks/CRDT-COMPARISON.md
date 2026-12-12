# Pulsify, json-joy, Yjs et Loro : comparaison dans Chrome, Node et Bun

Ce fichier est généré par `bun run bench:crdt`. Les données brutes sont dans le JSON indiqué par `--output` (par défaut `benchmarks/results/crdt-comparison.json`). La référence complète conservée est [baselines/crdt-runtimes-20261212.json](baselines/crdt-runtimes-20261212.json).

Les tableaux principaux viennent de **Chrome Headless (V8)**, le runtime par défaut : une application collaborative tourne d'abord dans un navigateur. La même suite est mesurée sous Node (V8) et Bun (JavaScriptCore) ; le moteur JavaScript, la frontière WASM et le GC changent d'un runtime à l'autre, et les classements aussi.

## Environnement et protocole

- Apple M4, arm64, darwin 27.2.0, 10 cœurs.
- Chrome Headless (V8) : Chrome Headless 156.0.8078.4, Loro wasm-browser.
- Node (V8) : Node 22.23.4, Loro wasm-nodejs.
- Bun (JavaScriptCore) : Bun 1.4.4, Loro wasm-nodejs.
- codec 3.0.0, json-joy 18.28.0, Yjs 13.6.33, loro-crdt 1.17.1.
- Le même code de suite (`crdt-suite.ts`) est empaqueté par Bun pour Node et Bun d'une part, pour le navigateur d'autre part. Chaque runtime charge la version publiée de Loro qui lui est destinée. Les runtimes passent l'un après l'autre, jamais en parallèle.
- Chrome Headless est piloté par Playwright. La page est isolée (COOP/COEP) : `performance.now()` y a une résolution de 5 µs au lieu de 100 µs. Pour que cette résolution reste négligeable, chaque échantillon chronomètre plusieurs états indépendants préparés à l'avance (colonne « États » des résultats détaillés) et dure environ une milliseconde ou plus.
- 5 échantillons d'échauffement puis 25 mesurés ; le document vieilli, dont chaque échantillon rejoue une session complète, en utilise 1 puis 10. 450 résultats. Mode court : false. Filtre : `aucun`.
- Ordre des participants mélangé à chaque bloc avec une graine fixe (5370206). GC complet forcé avant et après la préparation de chaque échantillon, hors chronométrage (`Bun.gc(true)`, ou `gc()` exposé par `--expose-gc` dans Node et Chrome). Chaque échantillon utilise des états neufs.
- Les durées sont des **médianes de moyennes par échantillon**, en µs/op. Le p95 final porte lui aussi sur ces moyennes et ne représente pas la latence p95 de chaque événement individuel.
- Mesure UTC : 2026-12-12T15:43:44.343Z. Commit de base : `e4af625b44eba2f4bd2e87e59cb721a3a82cfad0`. Copie de travail modifiée : true.
- Moteur Pulsify : native-core-v4-hybrid-compact. Schéma fourni explicitement : codec object: title string, nested count float64, items editable array of { value float64, label string }. Sa compilation et la définition sont préparées hors chronométrage.
- Les schémas applicatifs compilent leurs codecs, copies et contrôles de valeurs. Pulsify exécute les contrôles des champs affectés avant leur commit ou application.

## Temps comparés : Chrome Headless (V8)

Les mêmes champs et valeurs sont utilisés : métadonnées de document, chaîne atomique, map imbriquée modifiable et liste de maps à deux champs. Les conteneurs imbriqués sont des CRDT dans les quatre implémentations, pas des objets JSON opaques. Les références du champ imbriqué sont mises en cache pour les lectures et mutations scalaires.

| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `create/10` | 16.30 | 21.90 | 29.80 | 49.00 | — |
| `create+encode/10` | 21.20 | 19.25 | 50.80 | 95.90 | 45.10 |
| `create/1000` | 742.50 | 1081.25 | 610.00 | 3372.50 | — |
| `create+encode/1000` | 811.25 | 1403.75 | 1233.75 | 5200.00 | 1378.75 |
| `export-first/1000` | 43.75 | 304.38 | 496.25 | 1771.25 | 670.94 |
| `export-repeat/1000` | 6.00 | 299.00 | 398.63 | 54.50 | 606.13 |
| `read-count/10` | 0.05 | 0.01 | 0.01 | 0.15 | — |
| `mutate/history-0` | 0.54 | 0.36 | 1.21 | 1.16 | — |
| `mutate/history-1000` | 0.29 | 0.43 | 1.17 | 1.14 | — |
| `mutate/history-5000` | 0.29 | 0.43 | 1.17 | 1.13 | — |
| `batch-mutate/100` | 0.64 | 0.40 | 0.31 | 0.47 | — |
| `list-append/10` | 2.60 | 1.96 | 2.34 | 4.31 | — |
| `batch-append/100` | 1.89 | 1.59 | 1.21 | 3.35 | — |
| `edit+encode/10` | 2.48 | 3.67 | 9.63 | 7.82 | 4.46 |
| `delta-roundtrip/10` | 6.62 | 6.66 | 15.61 | 16.15 | 8.55 |
| `delta-roundtrip/1000` | 12.19 | 141.50 | 33.44 | 30.06 | 24.87 |
| `initial-load+materialize/10` | 22.94 | 11.69 | 46.19 | 44.81 | 45.94 |
| `initial-load/1000` | 758.75 | 320.00 | 1031.25 | 180.00 | 1196.25 |
| `initial-load+materialize/1000` | 782.50 | 686.25 | 1090.00 | 2065.00 | 1277.50 |
| `offline-merge/100-per-peer` | 29.06 | 33.44 | 61.25 | 171.25 | 39.38 |
| `upstream-map-conflict/16-peers` | 63.13 | 44.37 | 98.75 | 356.56 | 73.13 |
| `upstream-map-conflict-batch/16-peers` | 60.62 | 44.37 | 69.69 | 215.31 | 46.88 |
| `aged-session/8-peers` | 72145.00 | 175350.00 | 95615.00 | 344620.00 | 95495.00 |
| `aged-encode/8-peers` | 620.00 | 540.00 | 1715.00 | 4390.00 | 1480.00 |
| `aged-load+materialize/8-peers` | 755.00 | 1265.00 | 5525.00 | 1775.00 | 5275.00 |
| `aged-catch-up/8-peers` | 1040.00 | 5120.00 | 5655.00 | 8510.00 | 5300.00 |
| `aged-versioned-session/8-peers` | 203440.00 | 244135.00 | — | 343655.00 | — |
| `aged-versioned-encode/8-peers` | 7590.00 | 2745.00 | — | 4380.00 | — |
| `aged-versioned-load+materialize/8-peers` | 5985.00 | 7750.00 | — | 1775.00 | — |
| `aged-versioned-catch-up/8-peers` | 18385.00 | 6030.00 | — | 8585.00 | — |
| `aged-versioned-checkout/8-peers` | 16565.00 | 4185.00 | — | 18750.00 | — |

## Temps comparés : Node (V8)

| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `create/10` | 25.55 | 42.40 | 48.67 | 64.68 | — |
| `create+encode/10` | 31.50 | 32.39 | 77.65 | 119.60 | 64.29 |
| `create/1000` | 1386.40 | 1761.37 | 1577.22 | 4211.40 | — |
| `create+encode/1000` | 1474.84 | 2085.74 | 2573.28 | 6543.95 | 2161.73 |
| `export-first/1000` | 83.20 | 282.88 | 685.39 | 2342.91 | 666.12 |
| `export-repeat/1000` | 9.93 | 271.57 | 410.77 | 96.46 | 484.76 |
| `read-count/10` | 0.06 | 0.02 | 0.02 | 0.17 | — |
| `mutate/history-0` | 1.14 | 0.89 | 2.09 | 1.45 | — |
| `mutate/history-1000` | 0.37 | 0.90 | 2.13 | 1.38 | — |
| `mutate/history-5000` | 0.36 | 0.86 | 2.00 | 1.38 | — |
| `batch-mutate/100` | 1.16 | 0.92 | 0.79 | 0.68 | — |
| `list-append/10` | 4.13 | 3.34 | 4.37 | 5.96 | — |
| `batch-append/100` | 3.61 | 2.96 | 2.46 | 4.52 | — |
| `edit+encode/10` | 3.82 | 4.78 | 12.26 | 10.06 | 6.82 |
| `delta-roundtrip/10` | 10.34 | 8.93 | 21.53 | 21.53 | 12.43 |
| `delta-roundtrip/1000` | 16.96 | 139.96 | 52.68 | 40.16 | 44.29 |
| `initial-load+materialize/10` | 34.41 | 17.18 | 68.92 | 56.70 | 69.36 |
| `initial-load/1000` | 1341.60 | 528.19 | 2126.39 | 313.54 | 2199.66 |
| `initial-load+materialize/1000` | 1393.68 | 1042.73 | 2276.94 | 2708.27 | 2650.33 |
| `offline-merge/100-per-peer` | 38.40 | 43.34 | 70.14 | 228.49 | 41.95 |
| `upstream-map-conflict/16-peers` | 95.54 | 57.27 | 84.50 | 435.40 | 79.89 |
| `upstream-map-conflict-batch/16-peers` | 97.90 | 57.92 | 53.62 | 276.60 | 46.35 |
| `aged-session/8-peers` | 103611.46 | 234295.58 | 145330.25 | 462785.37 | 146969.67 |
| `aged-encode/8-peers` | 596.58 | 830.04 | 4391.00 | 5718.37 | 4871.67 |
| `aged-load+materialize/8-peers` | 1046.46 | 1834.67 | 10088.87 | 2396.62 | 10476.79 |
| `aged-catch-up/8-peers` | 1236.83 | 7317.25 | 9942.62 | 10675.75 | 8567.33 |
| `aged-versioned-session/8-peers` | 266741.58 | 314445.71 | — | 462754.38 | — |
| `aged-versioned-encode/8-peers` | 15965.25 | 4198.21 | — | 5826.71 | — |
| `aged-versioned-load+materialize/8-peers` | 13558.75 | 14448.46 | — | 2402.04 | — |
| `aged-versioned-catch-up/8-peers` | 39734.58 | 9188.17 | — | 11862.08 | — |
| `aged-versioned-checkout/8-peers` | 31045.67 | 4982.33 | — | 23785.29 | — |

## Temps comparés : Bun (JavaScriptCore)

| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `create/10` | 5.19 | 6.03 | 8.00 | 42.69 | — |
| `create+encode/10` | 7.69 | 9.29 | 15.52 | 83.85 | 12.20 |
| `create/1000` | 246.42 | 449.42 | 313.55 | 3090.48 | — |
| `create+encode/1000` | 284.54 | 690.89 | 462.63 | 4685.22 | 486.98 |
| `export-first/1000` | 34.03 | 266.52 | 167.00 | 1617.69 | 186.95 |
| `export-repeat/1000` | 3.46 | 242.88 | 146.23 | 39.28 | 182.48 |
| `read-count/10` | 0.02 | 0.01 | 0.01 | 0.13 | — |
| `mutate/history-0` | 0.22 | 0.21 | 0.77 | 1.16 | — |
| `mutate/history-1000` | 0.19 | 0.22 | 0.78 | 1.20 | — |
| `mutate/history-5000` | 0.19 | 0.22 | 0.76 | 1.19 | — |
| `batch-mutate/100` | 0.18 | 0.20 | 0.14 | 0.46 | — |
| `list-append/10` | 0.72 | 0.70 | 1.15 | 3.99 | — |
| `batch-append/100` | 0.64 | 0.64 | 0.68 | 3.17 | — |
| `edit+encode/10` | 0.80 | 1.97 | 4.38 | 6.74 | 1.80 |
| `delta-roundtrip/10` | 2.03 | 3.00 | 6.31 | 13.49 | 3.13 |
| `delta-roundtrip/1000` | 3.16 | 107.82 | 16.01 | 23.11 | 12.42 |
| `initial-load+materialize/10` | 7.08 | 9.40 | 11.18 | 36.14 | 12.47 |
| `initial-load/1000` | 310.87 | 256.22 | 443.22 | 146.24 | 540.17 |
| `initial-load+materialize/1000` | 327.70 | 635.80 | 526.81 | 1652.21 | 619.96 |
| `offline-merge/100-per-peer` | 17.95 | 24.73 | 23.72 | 138.06 | 16.32 |
| `upstream-map-conflict/16-peers` | 34.96 | 26.45 | 51.79 | 302.61 | 40.35 |
| `upstream-map-conflict-batch/16-peers` | 31.52 | 25.87 | 33.36 | 176.31 | 22.68 |
| `aged-session/8-peers` | 56708.08 | 137364.46 | 105107.00 | 327733.71 | 109443.33 |
| `aged-encode/8-peers` | 487.17 | 438.50 | 673.67 | 3933.83 | 601.63 |
| `aged-load+materialize/8-peers` | 600.67 | 959.88 | 3313.96 | 1389.33 | 3164.13 |
| `aged-catch-up/8-peers` | 903.21 | 2404.62 | 2896.12 | 7263.29 | 2729.00 |
| `aged-versioned-session/8-peers` | 160693.08 | 119824.08 | — | 309468.92 | — |
| `aged-versioned-encode/8-peers` | 4849.75 | 2520.29 | — | 4079.33 | — |
| `aged-versioned-load+materialize/8-peers` | 5089.83 | 6749.79 | — | 1393.92 | — |
| `aged-versioned-catch-up/8-peers` | 9911.08 | 5445.42 | — | 7252.46 | — |
| `aged-versioned-checkout/8-peers` | 6811.87 | 2574.83 | — | 16367.63 | — |

## Taille des représentations transférées

Octets moyens par opération mesurée. Pour `offline-merge`, la valeur est la somme des deux deltas ; pour le conflit à 16 pairs, la somme des deltas importés par un seul récepteur. Ces octets sont des charges utiles, hors TCP/WebSocket/TLS. Ils sont identiques dans tous les runtimes mesurés.

| Scénario | Pulsify | json-joy natif | Yjs V2 | Loro WASM | Yjs V1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| `create+encode/10` | 284.00 | 439.00 | 449.00 | 1030.00 | 593.00 |
| `create+encode/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `export-first/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `export-repeat/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `edit+encode/10` | 24.00 | 58.79 | 33.44 | 86.57 | 23.54 |
| `delta-roundtrip/10` | 24.00 | 63.88 | 32.94 | 86.00 | 22.96 |
| `delta-roundtrip/1000` | 24.00 | 70.60 | 34.20 | 88.00 | 25.20 |
| `initial-load+materialize/10` | 284.00 | 439.00 | 449.00 | 1030.00 | 593.00 |
| `initial-load/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `initial-load+materialize/1000` | 17027.00 | 36766.00 | 30012.00 | 49733.00 | 47879.00 |
| `offline-merge/100-per-peer` | 66.00 | 139.00 | 97.00 | 1624.00 | 75.00 |
| `upstream-map-conflict/16-peers` | 464.00 | 1024.00 | 512.00 | 1536.00 | 336.00 |
| `upstream-map-conflict-batch/16-peers` | 464.00 | 1024.00 | 512.00 | 1536.00 | 336.00 |
| `aged-session/8-peers` | 615855.00 | 1837175.00 | 934403.00 | 958164.00 | 1260102.00 |
| `aged-encode/8-peers` | 18591.00 | 24551.00 | 45100.00 | 120980.00 | 61348.00 |
| `aged-load+materialize/8-peers` | 18591.00 | 24551.00 | 45100.00 | 120980.00 | 61348.00 |
| `aged-catch-up/8-peers` | 15627.00 | 36181.00 | 27821.00 | 49144.00 | 37641.00 |
| `aged-versioned-session/8-peers` | 853038.00 | 1571362.00 | — | 958164.00 | — |
| `aged-versioned-encode/8-peers` | 119432.00 | 248394.00 | — | 120980.00 | — |
| `aged-versioned-load+materialize/8-peers` | 119432.00 | 248394.00 | — | 120980.00 | — |
| `aged-versioned-catch-up/8-peers` | 49113.00 | 98062.00 | — | 49144.00 | — |

Les représentations ne retiennent pas toutes le même historique : Pulsify conserve le journal exact au producteur et peut transmettre un état scalaire condensé. Le schéma de la suite n'utilise pas `versioned()` : ses champs gardent leur dernière valeur seulement, et leurs écritures voyagent en lignes exactes ; la trame compacte d'une écriture scalaire isolée ne s'applique qu'aux champs `versioned()`. json-joy natif utilise ses snapshots structurels et deltas ; Yjs utilise son état avec le GC activé par défaut ; Loro utilise un snapshot avec historique, puis des updates. Seul le document vieilli mesure aussi le snapshot superficiel de Loro.

## Document vieilli

8 répliques d'un document de 100 items éditent hors ligne en 20 tours de 50 éditions chacune, puis fusionnent après chaque tour par une neuvième réplique toujours en ligne (topologie en étoile). Les éditions suivent un même script à graine fixe pour tous les moteurs : 40 % de champs d'items, 25 % de compteur, 10 % de titre, 15 % d'ajouts et 10 % de suppressions. La dernière réplique part à la moitié de la session et ne revient qu'à la fin. Les octets et les temps viennent de Chrome Headless (V8).

| Variante | Items finaux | Octets échangés pendant la session | Export complet (octets) | Rattrapage (octets) | Session (µs) | Export (µs) | Chargement + vue (µs) | Rattrapage (µs) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pulsify | 505 | 615 855 | 18 591 | 15 627 | 72 145 | 620 | 755 | 1 040 |
| json-joy | 505 | 1 837 175 | 24 551 | 36 181 | 175 350 | 540 | 1 265 | 5 120 |
| yjs-v2 | 505 | 934 403 | 45 100 | 27 821 | 95 615 | 1 715 | 5 525 | 5 655 |
| loro | 505 | 958 164 | 120 980 | 49 144 | 344 620 | 4 390 | 1 775 | 8 510 |
| yjs-v1 | 505 | 1 260 102 | 61 348 | 37 641 | 95 495 | 1 480 | 5 275 | 5 300 |
| loro-shallow | 505 | — | 130 060 | — | — | 27 565 | 2 080 | — |

- **Export complet** : premier export de la réplique toujours en ligne, après la session. C'est ce que reçoit un nouveau client, et ce que stocke un serveur qui conserve un snapshot.
- **Rattrapage** : la réplique partie à la moitié capture son vecteur, reçoit un seul delta des 3500 éditions manquées, l'importe et matérialise sa vue.
- Ce que chaque export garde : Pulsify, son journal compacté : une seule ligne par champ non versionné (la dernière écriture gagnante), mais chaque insertion et suppression de liste, avec leurs métadonnées ; json-joy, la structure courante avec ses tombstones ; Yjs, la structure après GC des valeurs écrasées et des contenus supprimés ; Loro, tout l'historique compressé, ou seulement l'état pour `loro-shallow`, qui ne peut plus servir d'anciennes versions.

### Avec tout l'historique

La même session, sur un document dont chaque moteur garde tout l'historique et peut rendre n'importe quelle version passée : le document Pulsify est `versioned()`, json-joy tient un journal de patches (`Log`) et se synchronise par patches, Loro garde son historique comme toujours. Yjs ne sait pas reconstruire une version passée arbitraire et n'y figure pas, pas plus que `loro-shallow`. La réplique chargée depuis l'export doit reconstruire le document tel qu'il était à la moitié de la session ; **Version passée** mesure cette reconstruction depuis le document chargé.

| Variante | Items finaux | Octets échangés pendant la session | Export complet (octets) | Rattrapage (octets) | Session (µs) | Export (µs) | Chargement + vue (µs) | Rattrapage (µs) | Version passée (µs) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| pulsify | 505 | 853 038 | 119 432 | 49 113 | 203 440 | 7 590 | 5 985 | 18 385 | 16 565 |
| json-joy | 505 | 1 571 362 | 248 394 | 98 062 | 244 135 | 2 745 | 7 750 | 6 030 | 4 185 |
| loro | 505 | 958 164 | 120 980 | 49 144 | 343 655 | 4 380 | 1 775 | 8 585 | 18 750 |

## Petits appels ou lot

Ces tableaux séparent le coût d'un appel, en particulier la traversée de la frontière JavaScript ↔ WASM de Loro, du travail du moteur. Les temps des lots sont rapportés à une écriture ou à un ajout ; l'import de 16 deltas est mesuré en entier. Pulsify n'a pas d'API de transaction : chaque écriture d'un « lot » y reste un commit. json-joy n'a pas d'import par lot. Chrome Headless (V8).

| Opération | Moteur | Une par une (µs) | En lot (µs) | Gain du lot |
| --- | --- | ---: | ---: | ---: |
| Écriture scalaire | pulsify | 0.54 | 0.64 | 0.84× |
| Écriture scalaire | json-joy | 0.36 | 0.40 | 0.91× |
| Écriture scalaire | yjs-v2 | 1.21 | 0.31 | 3.96× |
| Écriture scalaire | loro | 1.16 | 0.47 | 2.46× |
| Ajout d'objet | pulsify | 2.60 | 1.89 | 1.37× |
| Ajout d'objet | json-joy | 1.96 | 1.59 | 1.23× |
| Ajout d'objet | yjs-v2 | 2.34 | 1.21 | 1.93× |
| Ajout d'objet | loro | 4.31 | 3.35 | 1.29× |
| Import de 16 deltas | pulsify | 63.13 | 60.62 | 1.04× |
| Import de 16 deltas | json-joy | 44.37 | 44.37 | 1.00× |
| Import de 16 deltas | yjs-v2 | 98.75 | 69.69 | 1.42× |
| Import de 16 deltas | loro | 356.56 | 215.31 | 1.66× |

L'import seul et l'import suivi d'une vue JSON détachée de 1 000 items séparent le travail du moteur de la conversion du document en objets JavaScript, qui traverse la frontière WASM pour Loro.

| Moteur | Import seul (µs) | Import + vue JSON (µs) | Part de la vue JSON |
| --- | ---: | ---: | ---: |
| pulsify | 758.75 | 782.50 | 3 % |
| json-joy | 320.00 | 686.25 | 53 % |
| yjs-v2 | 1031.25 | 1090.00 | 5 % |
| loro | 180.00 | 2065.00 | 91 % |

## Isolation du coût des proxies

Le pipeline « sans proxy » utilise la même instance Pulsify et le même chemin de commit et de journal que le proxy public, mais appelle directement `CoreModel.set` pour le champ scalaire. Aucun encodage n'est effectué dans ces écritures locales. Un test exporte ensuite les deux historiques et vérifie **exactement les mêmes octets**. Chrome Headless (V8).

| Scénario | json-joy natif | Pipeline Pulsify sans proxy | Pulsify avec proxy | Écart proxy − pipeline |
| --- | ---: | ---: | ---: | ---: |
| `proxy-overhead/read-count` | 0.02 | 0.01 | 0.05 | 0.04 |
| `proxy-overhead/mutate-history-0` | 0.50 | 0.54 | 0.43 | -0.10 |
| `proxy-overhead/mutate-history-1000` | 0.37 | 0.28 | 0.32 | 0.04 |
| `proxy-overhead/mutate-history-5000` | 0.42 | 0.28 | 0.32 | 0.04 |

Les écarts sont des différences de médianes observées, pas un profil instruction par instruction. Un petit écart ou un écart négatif peut être du bruit ou une différence d'optimisation JIT. L'écart public − direct inclut aussi les contrôles et conversions du setter public.

Sur la mutation scalaire sans historique préparé, l’API publique Pulsify prend 0.86 fois le temps de json-joy natif. L'écart proxy − pipeline est de -0.10 µs, soit -19.40 % du pipeline sans proxy. Le moteur Pulsify sans proxy prend 1.07 fois le temps natif : ce scénario distingue le coût du chemin public et celui de la mutation interne. Cette décomposition concerne le champ scalaire mis en cache, pas toutes les opérations de listes ou la création des vues.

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
- `aged-versioned-session/8-peers` : 8 replicas of a 100-item document edit offline in 20 rounds of 50 edits each (40% item field, 25% count, 10% title, 15% append, 10% delete, from one seeded script), then merge through a ninth always-online replica after every round; the last replica leaves after round 10. Times the whole session, 7500 edits and their merges; bytes are every delta exchanged. The whole history is kept: Pulsify's document is `versioned()`, json-joy keeps a patch log and syncs by patches, Loro as always; a replica loaded from the export must rebuild the document as it was halfway.
- `aged-versioned-encode/8-peers` : The aged document's first full export from its always-online replica, history included where the engine keeps it. The session is outside timing. The whole history is kept: Pulsify's document is `versioned()`, json-joy keeps a patch log and syncs by patches, Loro as always; a replica loaded from the export must rebuild the document as it was halfway.
- `aged-versioned-load+materialize/8-peers` : A new replica imports the aged document's full export and materializes a detached JSON view. The session and the export are outside timing. The whole history is kept: Pulsify's document is `versioned()`, json-joy keeps a patch log and syncs by patches, Loro as always; a replica loaded from the export must rebuild the document as it was halfway.
- `aged-versioned-catch-up/8-peers` : The replica that left halfway catches up: vector capture, one delta of the 3500 edits it missed, import and materialization. The session is outside timing. The whole history is kept: Pulsify's document is `versioned()`, json-joy keeps a patch log and syncs by patches, Loro as always; a replica loaded from the export must rebuild the document as it was halfway.
- `aged-versioned-checkout/8-peers` : A replica loaded from the full export of the aged document, whose whole history is kept, rebuilds the document as it was halfway through the session and materializes it. The session, the export and the load are outside timing.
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
| chrome | `create/10` | pulsify | 25 | 5 × 20 | 16.30 | 16.75 | 13.95 | 16.90 | — |
| chrome | `create/10` | json-joy | 25 | 5 × 20 | 21.90 | 24.00 | 16.45 | 28.30 | — |
| chrome | `create/10` | yjs-v2 | 25 | 5 × 20 | 29.80 | 31.55 | 27.30 | 31.55 | — |
| chrome | `create/10` | loro | 25 | 5 × 20 | 49.00 | 54.45 | 45.90 | 57.55 | — |
| chrome | `create+encode/10` | pulsify | 25 | 5 × 20 | 21.20 | 22.15 | 20.20 | 22.15 | 284.00 |
| chrome | `create+encode/10` | json-joy | 25 | 5 × 20 | 19.25 | 21.00 | 18.00 | 26.95 | 439.00 |
| chrome | `create+encode/10` | yjs-v2 | 25 | 5 × 20 | 50.80 | 54.85 | 44.15 | 56.45 | 449.00 |
| chrome | `create+encode/10` | loro | 25 | 5 × 20 | 95.90 | 99.90 | 92.45 | 101.25 | 1030.00 |
| chrome | `create+encode/10` | yjs-v1 | 25 | 5 × 20 | 45.10 | 49.05 | 39.10 | 50.75 | 593.00 |
| chrome | `create/1000` | pulsify | 25 | 2 × 2 | 742.50 | 768.75 | 685.00 | 785.00 | — |
| chrome | `create/1000` | json-joy | 25 | 2 × 2 | 1081.25 | 1126.25 | 1055.00 | 1146.25 | — |
| chrome | `create/1000` | yjs-v2 | 25 | 2 × 2 | 610.00 | 768.75 | 476.25 | 861.25 | — |
| chrome | `create/1000` | loro | 25 | 2 × 2 | 3372.50 | 3411.25 | 3320.00 | 3482.50 | — |
| chrome | `create+encode/1000` | pulsify | 25 | 2 × 2 | 811.25 | 841.25 | 790.00 | 930.00 | 17027.00 |
| chrome | `create+encode/1000` | json-joy | 25 | 2 × 2 | 1403.75 | 1461.25 | 1360.00 | 1468.75 | 36766.00 |
| chrome | `create+encode/1000` | yjs-v2 | 25 | 2 × 2 | 1233.75 | 1500.00 | 905.00 | 1506.25 | 30012.00 |
| chrome | `create+encode/1000` | loro | 25 | 2 × 2 | 5200.00 | 5300.00 | 5041.25 | 5332.50 | 49733.00 |
| chrome | `create+encode/1000` | yjs-v1 | 25 | 2 × 2 | 1378.75 | 1541.25 | 1048.75 | 1616.25 | 47879.00 |
| chrome | `export-first/1000` | pulsify | 25 | 16 × 1 | 43.75 | 46.25 | 42.50 | 46.56 | 17027.00 |
| chrome | `export-first/1000` | json-joy | 25 | 16 × 1 | 304.38 | 323.13 | 293.44 | 323.13 | 36766.00 |
| chrome | `export-first/1000` | yjs-v2 | 25 | 16 × 1 | 496.25 | 542.50 | 475.31 | 560.31 | 30012.00 |
| chrome | `export-first/1000` | loro | 25 | 16 × 1 | 1771.25 | 1789.37 | 1723.75 | 1822.81 | 49733.00 |
| chrome | `export-first/1000` | yjs-v1 | 25 | 16 × 1 | 670.94 | 709.06 | 626.88 | 714.69 | 47879.00 |
| chrome | `export-repeat/1000` | pulsify | 25 | 40 × 1 | 6.00 | 6.25 | 5.12 | 8.38 | 17027.00 |
| chrome | `export-repeat/1000` | json-joy | 25 | 40 × 1 | 299.00 | 309.38 | 289.13 | 312.63 | 36766.00 |
| chrome | `export-repeat/1000` | yjs-v2 | 25 | 40 × 1 | 398.63 | 461.37 | 371.88 | 508.62 | 30012.00 |
| chrome | `export-repeat/1000` | loro | 25 | 40 × 1 | 54.50 | 58.50 | 52.87 | 59.25 | 49733.00 |
| chrome | `export-repeat/1000` | yjs-v1 | 25 | 40 × 1 | 606.13 | 650.62 | 568.75 | 657.00 | 47879.00 |
| chrome | `read-count/10` | pulsify | 25 | 1 × 100000 | 0.05 | 0.05 | 0.04 | 0.05 | — |
| chrome | `read-count/10` | json-joy | 25 | 1 × 100000 | 0.01 | 0.02 | 0.01 | 0.02 | — |
| chrome | `read-count/10` | yjs-v2 | 25 | 1 × 100000 | 0.01 | 0.02 | 0.01 | 0.02 | — |
| chrome | `read-count/10` | loro | 25 | 1 × 100000 | 0.15 | 0.15 | 0.14 | 0.15 | — |
| chrome | `mutate/history-0` | pulsify | 25 | 40 × 200 | 0.54 | 0.55 | 0.39 | 0.56 | — |
| chrome | `mutate/history-0` | json-joy | 25 | 40 × 200 | 0.36 | 0.38 | 0.35 | 0.58 | — |
| chrome | `mutate/history-0` | yjs-v2 | 25 | 40 × 200 | 1.21 | 1.23 | 1.13 | 1.24 | — |
| chrome | `mutate/history-0` | loro | 25 | 40 × 200 | 1.16 | 1.18 | 1.15 | 1.19 | — |
| chrome | `mutate/history-1000` | pulsify | 25 | 40 × 200 | 0.29 | 0.30 | 0.28 | 0.30 | — |
| chrome | `mutate/history-1000` | json-joy | 25 | 40 × 200 | 0.43 | 0.44 | 0.29 | 0.45 | — |
| chrome | `mutate/history-1000` | yjs-v2 | 25 | 40 × 200 | 1.17 | 1.23 | 1.14 | 1.25 | — |
| chrome | `mutate/history-1000` | loro | 25 | 40 × 200 | 1.14 | 1.16 | 1.11 | 1.16 | — |
| chrome | `mutate/history-5000` | pulsify | 25 | 40 × 200 | 0.29 | 0.30 | 0.29 | 0.31 | — |
| chrome | `mutate/history-5000` | json-joy | 25 | 40 × 200 | 0.43 | 0.44 | 0.42 | 0.44 | — |
| chrome | `mutate/history-5000` | yjs-v2 | 25 | 40 × 200 | 1.17 | 1.19 | 1.15 | 1.22 | — |
| chrome | `mutate/history-5000` | loro | 25 | 40 × 200 | 1.13 | 1.17 | 1.11 | 1.19 | — |
| chrome | `batch-mutate/100` | pulsify | 25 | 8 × 10 | 0.64 | 0.66 | 0.35 | 0.66 | — |
| chrome | `batch-mutate/100` | json-joy | 25 | 8 × 10 | 0.40 | 0.40 | 0.36 | 0.41 | — |
| chrome | `batch-mutate/100` | yjs-v2 | 25 | 8 × 10 | 0.31 | 0.31 | 0.26 | 0.32 | — |
| chrome | `batch-mutate/100` | loro | 25 | 8 × 10 | 0.47 | 0.48 | 0.47 | 0.48 | — |
| chrome | `list-append/10` | pulsify | 25 | 10 × 100 | 2.60 | 2.69 | 1.12 | 2.72 | — |
| chrome | `list-append/10` | json-joy | 25 | 10 × 100 | 1.96 | 2.08 | 1.73 | 2.09 | — |
| chrome | `list-append/10` | yjs-v2 | 25 | 10 × 100 | 2.34 | 2.40 | 1.91 | 2.44 | — |
| chrome | `list-append/10` | loro | 25 | 10 × 100 | 4.31 | 4.38 | 4.24 | 4.42 | — |
| chrome | `batch-append/100` | pulsify | 25 | 4 × 5 | 1.89 | 1.92 | 1.27 | 1.93 | — |
| chrome | `batch-append/100` | json-joy | 25 | 4 × 5 | 1.59 | 1.63 | 1.38 | 1.63 | — |
| chrome | `batch-append/100` | yjs-v2 | 25 | 4 × 5 | 1.21 | 1.25 | 1.01 | 1.27 | — |
| chrome | `batch-append/100` | loro | 25 | 4 × 5 | 3.35 | 3.42 | 3.32 | 3.43 | — |
| chrome | `edit+encode/10` | pulsify | 25 | 8 × 100 | 2.48 | 2.54 | 2.36 | 2.55 | 24.00 |
| chrome | `edit+encode/10` | json-joy | 25 | 8 × 100 | 3.67 | 3.77 | 2.94 | 3.83 | 58.79 |
| chrome | `edit+encode/10` | yjs-v2 | 25 | 8 × 100 | 9.63 | 10.26 | 9.09 | 10.40 | 33.44 |
| chrome | `edit+encode/10` | loro | 25 | 8 × 100 | 7.82 | 8.09 | 7.49 | 8.31 | 86.57 |
| chrome | `edit+encode/10` | yjs-v1 | 25 | 8 × 100 | 4.46 | 4.62 | 3.73 | 4.63 | 23.54 |
| chrome | `delta-roundtrip/10` | pulsify | 25 | 8 × 50 | 6.62 | 7.06 | 6.40 | 7.09 | 24.00 |
| chrome | `delta-roundtrip/10` | json-joy | 25 | 8 × 50 | 6.66 | 6.96 | 5.96 | 7.10 | 63.88 |
| chrome | `delta-roundtrip/10` | yjs-v2 | 25 | 8 × 50 | 15.61 | 16.46 | 14.01 | 16.68 | 32.94 |
| chrome | `delta-roundtrip/10` | loro | 25 | 8 × 50 | 16.15 | 16.99 | 15.61 | 17.50 | 86.00 |
| chrome | `delta-roundtrip/10` | yjs-v1 | 25 | 8 × 50 | 8.55 | 8.95 | 6.85 | 8.96 | 22.96 |
| chrome | `delta-roundtrip/1000` | pulsify | 25 | 16 × 5 | 12.19 | 13.56 | 11.25 | 13.69 | 24.00 |
| chrome | `delta-roundtrip/1000` | json-joy | 25 | 16 × 5 | 141.50 | 145.44 | 135.75 | 147.25 | 70.60 |
| chrome | `delta-roundtrip/1000` | yjs-v2 | 25 | 16 × 5 | 33.44 | 37.75 | 29.44 | 39.12 | 34.20 |
| chrome | `delta-roundtrip/1000` | loro | 25 | 16 × 5 | 30.06 | 33.44 | 28.06 | 34.69 | 88.00 |
| chrome | `delta-roundtrip/1000` | yjs-v1 | 25 | 16 × 5 | 24.87 | 26.69 | 19.37 | 28.69 | 25.20 |
| chrome | `initial-load+materialize/10` | pulsify | 25 | 8 × 10 | 22.94 | 23.56 | 22.12 | 23.75 | 284.00 |
| chrome | `initial-load+materialize/10` | json-joy | 25 | 8 × 10 | 11.69 | 12.12 | 11.19 | 12.37 | 439.00 |
| chrome | `initial-load+materialize/10` | yjs-v2 | 25 | 8 × 10 | 46.19 | 47.69 | 39.31 | 48.19 | 449.00 |
| chrome | `initial-load+materialize/10` | loro | 25 | 8 × 10 | 44.81 | 45.81 | 43.75 | 47.00 | 1030.00 |
| chrome | `initial-load+materialize/10` | yjs-v1 | 25 | 8 × 10 | 45.94 | 47.19 | 37.12 | 47.56 | 593.00 |
| chrome | `initial-load/1000` | pulsify | 25 | 2 × 2 | 758.75 | 787.50 | 747.50 | 790.00 | 17027.00 |
| chrome | `initial-load/1000` | json-joy | 25 | 2 × 2 | 320.00 | 327.50 | 307.50 | 412.50 | 36766.00 |
| chrome | `initial-load/1000` | yjs-v2 | 25 | 2 × 2 | 1031.25 | 1073.75 | 892.50 | 1106.25 | 30012.00 |
| chrome | `initial-load/1000` | loro | 25 | 2 × 2 | 180.00 | 186.25 | 171.25 | 190.00 | 49733.00 |
| chrome | `initial-load/1000` | yjs-v1 | 25 | 2 × 2 | 1196.25 | 1220.00 | 1015.00 | 1230.00 | 47879.00 |
| chrome | `initial-load+materialize/1000` | pulsify | 25 | 2 × 2 | 782.50 | 806.25 | 760.00 | 818.75 | 17027.00 |
| chrome | `initial-load+materialize/1000` | json-joy | 25 | 2 × 2 | 686.25 | 715.00 | 661.25 | 716.25 | 36766.00 |
| chrome | `initial-load+materialize/1000` | yjs-v2 | 25 | 2 × 2 | 1090.00 | 1170.00 | 937.50 | 1172.50 | 30012.00 |
| chrome | `initial-load+materialize/1000` | loro | 25 | 2 × 2 | 2065.00 | 2151.25 | 1993.75 | 2250.00 | 49733.00 |
| chrome | `initial-load+materialize/1000` | yjs-v1 | 25 | 2 × 2 | 1277.50 | 1312.50 | 1071.25 | 1313.75 | 47879.00 |
| chrome | `offline-merge/100-per-peer` | pulsify | 25 | 16 × 1 | 29.06 | 35.00 | 26.56 | 37.81 | 66.00 |
| chrome | `offline-merge/100-per-peer` | json-joy | 25 | 16 × 1 | 33.44 | 39.37 | 30.62 | 41.56 | 139.00 |
| chrome | `offline-merge/100-per-peer` | yjs-v2 | 25 | 16 × 1 | 61.25 | 71.25 | 53.44 | 75.00 | 97.00 |
| chrome | `offline-merge/100-per-peer` | loro | 25 | 16 × 1 | 171.25 | 192.50 | 164.69 | 202.50 | 1624.00 |
| chrome | `offline-merge/100-per-peer` | yjs-v1 | 25 | 16 × 1 | 39.38 | 52.19 | 34.06 | 55.00 | 75.00 |
| chrome | `upstream-map-conflict/16-peers` | pulsify | 25 | 16 × 1 | 63.13 | 72.19 | 59.06 | 75.00 | 464.00 |
| chrome | `upstream-map-conflict/16-peers` | json-joy | 25 | 16 × 1 | 44.37 | 49.06 | 40.31 | 52.81 | 1024.00 |
| chrome | `upstream-map-conflict/16-peers` | yjs-v2 | 25 | 16 × 1 | 98.75 | 106.87 | 74.69 | 112.81 | 512.00 |
| chrome | `upstream-map-conflict/16-peers` | loro | 25 | 16 × 1 | 356.56 | 380.94 | 345.31 | 389.06 | 1536.00 |
| chrome | `upstream-map-conflict/16-peers` | yjs-v1 | 25 | 16 × 1 | 73.13 | 82.19 | 62.50 | 83.75 | 336.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | pulsify | 25 | 16 × 1 | 60.62 | 62.50 | 57.19 | 63.12 | 464.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | json-joy | 25 | 16 × 1 | 44.37 | 46.56 | 38.75 | 46.56 | 1024.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | yjs-v2 | 25 | 16 × 1 | 69.69 | 72.19 | 60.31 | 72.81 | 512.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | loro | 25 | 16 × 1 | 215.31 | 220.00 | 210.00 | 220.00 | 1536.00 |
| chrome | `upstream-map-conflict-batch/16-peers` | yjs-v1 | 25 | 16 × 1 | 46.88 | 49.06 | 38.44 | 49.69 | 336.00 |
| chrome | `aged-session/8-peers` | pulsify | 10 | 1 × 1 | 72145.00 | 77780.00 | 70220.00 | 77780.00 | 615855.00 |
| chrome | `aged-session/8-peers` | json-joy | 10 | 1 × 1 | 175350.00 | 180515.00 | 169510.00 | 180515.00 | 1837175.00 |
| chrome | `aged-session/8-peers` | yjs-v2 | 10 | 1 × 1 | 95615.00 | 99935.00 | 91970.00 | 99935.00 | 934403.00 |
| chrome | `aged-session/8-peers` | loro | 10 | 1 × 1 | 344620.00 | 349080.00 | 337785.00 | 349080.00 | 958164.00 |
| chrome | `aged-session/8-peers` | yjs-v1 | 10 | 1 × 1 | 95495.00 | 100130.00 | 91265.00 | 100130.00 | 1260102.00 |
| chrome | `aged-encode/8-peers` | pulsify | 10 | 1 × 1 | 620.00 | 695.00 | 460.00 | 695.00 | 18591.00 |
| chrome | `aged-encode/8-peers` | json-joy | 10 | 1 × 1 | 540.00 | 615.00 | 500.00 | 615.00 | 24551.00 |
| chrome | `aged-encode/8-peers` | yjs-v2 | 10 | 1 × 1 | 1715.00 | 1740.00 | 1670.00 | 1740.00 | 45100.00 |
| chrome | `aged-encode/8-peers` | loro | 10 | 1 × 1 | 4390.00 | 4530.00 | 4275.00 | 4530.00 | 120980.00 |
| chrome | `aged-encode/8-peers` | yjs-v1 | 10 | 1 × 1 | 1480.00 | 1515.00 | 1425.00 | 1515.00 | 61348.00 |
| chrome | `aged-encode/8-peers` | loro-shallow | 10 | 1 × 1 | 27565.00 | 31700.00 | 26560.00 | 31700.00 | 130060.00 |
| chrome | `aged-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 755.00 | 790.00 | 555.00 | 790.00 | 18591.00 |
| chrome | `aged-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 1265.00 | 1515.00 | 1185.00 | 1515.00 | 24551.00 |
| chrome | `aged-load+materialize/8-peers` | yjs-v2 | 10 | 1 × 1 | 5525.00 | 5725.00 | 5345.00 | 5725.00 | 45100.00 |
| chrome | `aged-load+materialize/8-peers` | loro | 10 | 1 × 1 | 1775.00 | 1930.00 | 1725.00 | 1930.00 | 120980.00 |
| chrome | `aged-load+materialize/8-peers` | yjs-v1 | 10 | 1 × 1 | 5275.00 | 5600.00 | 5040.00 | 5600.00 | 61348.00 |
| chrome | `aged-load+materialize/8-peers` | loro-shallow | 10 | 1 × 1 | 2080.00 | 2290.00 | 2020.00 | 2290.00 | 130060.00 |
| chrome | `aged-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 1040.00 | 1275.00 | 985.00 | 1275.00 | 15627.00 |
| chrome | `aged-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 5120.00 | 5395.00 | 5050.00 | 5395.00 | 36181.00 |
| chrome | `aged-catch-up/8-peers` | yjs-v2 | 10 | 1 × 1 | 5655.00 | 6020.00 | 5345.00 | 6020.00 | 27821.00 |
| chrome | `aged-catch-up/8-peers` | loro | 10 | 1 × 1 | 8510.00 | 9425.00 | 8265.00 | 9425.00 | 49144.00 |
| chrome | `aged-catch-up/8-peers` | yjs-v1 | 10 | 1 × 1 | 5300.00 | 5430.00 | 4980.00 | 5430.00 | 37641.00 |
| chrome | `aged-versioned-session/8-peers` | pulsify | 10 | 1 × 1 | 203440.00 | 207750.00 | 199895.00 | 207750.00 | 853038.00 |
| chrome | `aged-versioned-session/8-peers` | json-joy | 10 | 1 × 1 | 244135.00 | 257205.00 | 224815.00 | 257205.00 | 1571362.00 |
| chrome | `aged-versioned-session/8-peers` | loro | 10 | 1 × 1 | 343655.00 | 385135.00 | 337980.00 | 385135.00 | 958164.00 |
| chrome | `aged-versioned-encode/8-peers` | pulsify | 10 | 1 × 1 | 7590.00 | 8290.00 | 6955.00 | 8290.00 | 119432.00 |
| chrome | `aged-versioned-encode/8-peers` | json-joy | 10 | 1 × 1 | 2745.00 | 2920.00 | 2605.00 | 2920.00 | 248394.00 |
| chrome | `aged-versioned-encode/8-peers` | loro | 10 | 1 × 1 | 4380.00 | 4455.00 | 4285.00 | 4455.00 | 120980.00 |
| chrome | `aged-versioned-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 5985.00 | 6075.00 | 5460.00 | 6075.00 | 119432.00 |
| chrome | `aged-versioned-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 7750.00 | 7855.00 | 7435.00 | 7855.00 | 248394.00 |
| chrome | `aged-versioned-load+materialize/8-peers` | loro | 10 | 1 × 1 | 1775.00 | 1810.00 | 1735.00 | 1810.00 | 120980.00 |
| chrome | `aged-versioned-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 18385.00 | 20790.00 | 17980.00 | 20790.00 | 49113.00 |
| chrome | `aged-versioned-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 6030.00 | 6470.00 | 5710.00 | 6470.00 | 98062.00 |
| chrome | `aged-versioned-catch-up/8-peers` | loro | 10 | 1 × 1 | 8585.00 | 9835.00 | 8425.00 | 9835.00 | 49144.00 |
| chrome | `aged-versioned-checkout/8-peers` | pulsify | 10 | 1 × 1 | 16565.00 | 16905.00 | 13820.00 | 16905.00 | — |
| chrome | `aged-versioned-checkout/8-peers` | json-joy | 10 | 1 × 1 | 4185.00 | 4235.00 | 3300.00 | 4235.00 | — |
| chrome | `aged-versioned-checkout/8-peers` | loro | 10 | 1 × 1 | 18750.00 | 19550.00 | 18565.00 | 19550.00 | — |
| chrome | `proxy-overhead/read-count` | native-json-joy | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.02 | — |
| chrome | `proxy-overhead/read-count` | pulsify-direct | 25 | 1 × 100000 | 0.01 | 0.01 | 0.01 | 0.01 | — |
| chrome | `proxy-overhead/read-count` | pulsify-proxy | 25 | 1 × 100000 | 0.05 | 0.05 | 0.04 | 0.05 | — |
| chrome | `proxy-overhead/mutate-history-0` | native-json-joy | 25 | 40 × 200 | 0.50 | 0.53 | 0.48 | 0.55 | — |
| chrome | `proxy-overhead/mutate-history-0` | pulsify-direct | 25 | 40 × 200 | 0.54 | 0.56 | 0.37 | 0.57 | — |
| chrome | `proxy-overhead/mutate-history-0` | pulsify-proxy | 25 | 40 × 200 | 0.43 | 0.59 | 0.42 | 0.59 | — |
| chrome | `proxy-overhead/mutate-history-1000` | native-json-joy | 25 | 40 × 200 | 0.37 | 0.38 | 0.29 | 0.43 | — |
| chrome | `proxy-overhead/mutate-history-1000` | pulsify-direct | 25 | 40 × 200 | 0.28 | 0.29 | 0.28 | 0.29 | — |
| chrome | `proxy-overhead/mutate-history-1000` | pulsify-proxy | 25 | 40 × 200 | 0.32 | 0.33 | 0.31 | 0.33 | — |
| chrome | `proxy-overhead/mutate-history-5000` | native-json-joy | 25 | 40 × 200 | 0.42 | 0.43 | 0.41 | 0.44 | — |
| chrome | `proxy-overhead/mutate-history-5000` | pulsify-direct | 25 | 40 × 200 | 0.28 | 0.29 | 0.28 | 0.29 | — |
| chrome | `proxy-overhead/mutate-history-5000` | pulsify-proxy | 25 | 40 × 200 | 0.32 | 0.33 | 0.30 | 0.33 | — |
| node | `create/10` | pulsify | 25 | 5 × 20 | 25.55 | 27.53 | 16.52 | 32.77 | — |
| node | `create/10` | json-joy | 25 | 5 × 20 | 42.40 | 56.84 | 29.00 | 67.49 | — |
| node | `create/10` | yjs-v2 | 25 | 5 × 20 | 48.67 | 66.91 | 43.33 | 74.12 | — |
| node | `create/10` | loro | 25 | 5 × 20 | 64.68 | 67.11 | 60.47 | 68.46 | — |
| node | `create+encode/10` | pulsify | 25 | 5 × 20 | 31.50 | 41.90 | 22.61 | 47.56 | 284.00 |
| node | `create+encode/10` | json-joy | 25 | 5 × 20 | 32.39 | 46.15 | 17.04 | 56.96 | 439.00 |
| node | `create+encode/10` | yjs-v2 | 25 | 5 × 20 | 77.65 | 107.96 | 60.24 | 112.72 | 449.00 |
| node | `create+encode/10` | loro | 25 | 5 × 20 | 119.60 | 123.54 | 115.74 | 124.66 | 1030.00 |
| node | `create+encode/10` | yjs-v1 | 25 | 5 × 20 | 64.29 | 77.15 | 39.86 | 86.23 | 593.00 |
| node | `create/1000` | pulsify | 25 | 2 × 2 | 1386.40 | 1479.70 | 854.29 | 1569.75 | — |
| node | `create/1000` | json-joy | 25 | 2 × 2 | 1761.37 | 1889.95 | 877.23 | 1893.96 | — |
| node | `create/1000` | yjs-v2 | 25 | 2 × 2 | 1577.22 | 1870.97 | 537.69 | 1973.87 | — |
| node | `create/1000` | loro | 25 | 2 × 2 | 4211.40 | 4337.85 | 4143.25 | 4429.86 | — |
| node | `create+encode/1000` | pulsify | 25 | 2 × 2 | 1474.84 | 1576.17 | 1090.31 | 1581.84 | 17027.00 |
| node | `create+encode/1000` | json-joy | 25 | 2 × 2 | 2085.74 | 2274.06 | 1137.61 | 2299.14 | 36766.00 |
| node | `create+encode/1000` | yjs-v2 | 25 | 2 × 2 | 2573.28 | 3818.22 | 786.71 | 4267.82 | 30012.00 |
| node | `create+encode/1000` | loro | 25 | 2 × 2 | 6543.95 | 7130.73 | 6345.22 | 7165.63 | 49733.00 |
| node | `create+encode/1000` | yjs-v1 | 25 | 2 × 2 | 2161.73 | 2861.93 | 894.05 | 2950.82 | 47879.00 |
| node | `export-first/1000` | pulsify | 25 | 16 × 1 | 83.20 | 96.85 | 69.32 | 101.99 | 17027.00 |
| node | `export-first/1000` | json-joy | 25 | 16 × 1 | 282.88 | 313.58 | 257.63 | 320.85 | 36766.00 |
| node | `export-first/1000` | yjs-v2 | 25 | 16 × 1 | 685.39 | 818.67 | 556.85 | 870.84 | 30012.00 |
| node | `export-first/1000` | loro | 25 | 16 × 1 | 2342.91 | 2479.90 | 2223.39 | 2508.49 | 49733.00 |
| node | `export-first/1000` | yjs-v1 | 25 | 16 × 1 | 666.12 | 714.78 | 561.54 | 749.59 | 47879.00 |
| node | `export-repeat/1000` | pulsify | 25 | 40 × 1 | 9.93 | 11.71 | 5.02 | 18.97 | 17027.00 |
| node | `export-repeat/1000` | json-joy | 25 | 40 × 1 | 271.57 | 313.09 | 244.94 | 319.91 | 36766.00 |
| node | `export-repeat/1000` | yjs-v2 | 25 | 40 × 1 | 410.77 | 471.68 | 317.83 | 484.89 | 30012.00 |
| node | `export-repeat/1000` | loro | 25 | 40 × 1 | 96.46 | 142.62 | 82.97 | 150.51 | 49733.00 |
| node | `export-repeat/1000` | yjs-v1 | 25 | 40 × 1 | 484.76 | 532.34 | 441.74 | 552.04 | 47879.00 |
| node | `read-count/10` | pulsify | 25 | 1 × 100000 | 0.06 | 0.07 | 0.06 | 0.07 | — |
| node | `read-count/10` | json-joy | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.02 | — |
| node | `read-count/10` | yjs-v2 | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.02 | — |
| node | `read-count/10` | loro | 25 | 1 × 100000 | 0.17 | 0.18 | 0.16 | 0.18 | — |
| node | `mutate/history-0` | pulsify | 25 | 40 × 200 | 1.14 | 1.32 | 0.33 | 1.40 | — |
| node | `mutate/history-0` | json-joy | 25 | 40 × 200 | 0.89 | 1.00 | 0.34 | 1.02 | — |
| node | `mutate/history-0` | yjs-v2 | 25 | 40 × 200 | 2.09 | 2.44 | 1.80 | 2.72 | — |
| node | `mutate/history-0` | loro | 25 | 40 × 200 | 1.45 | 1.63 | 1.39 | 1.71 | — |
| node | `mutate/history-1000` | pulsify | 25 | 40 × 200 | 0.37 | 0.41 | 0.34 | 0.41 | — |
| node | `mutate/history-1000` | json-joy | 25 | 40 × 200 | 0.90 | 1.02 | 0.36 | 1.33 | — |
| node | `mutate/history-1000` | yjs-v2 | 25 | 40 × 200 | 2.13 | 2.70 | 1.87 | 3.20 | — |
| node | `mutate/history-1000` | loro | 25 | 40 × 200 | 1.38 | 1.51 | 1.33 | 1.52 | — |
| node | `mutate/history-5000` | pulsify | 25 | 40 × 200 | 0.36 | 0.38 | 0.32 | 0.45 | — |
| node | `mutate/history-5000` | json-joy | 25 | 40 × 200 | 0.86 | 0.97 | 0.81 | 0.99 | — |
| node | `mutate/history-5000` | yjs-v2 | 25 | 40 × 200 | 2.00 | 2.35 | 1.70 | 2.67 | — |
| node | `mutate/history-5000` | loro | 25 | 40 × 200 | 1.38 | 1.42 | 1.33 | 1.50 | — |
| node | `batch-mutate/100` | pulsify | 25 | 8 × 10 | 1.16 | 1.30 | 0.32 | 1.42 | — |
| node | `batch-mutate/100` | json-joy | 25 | 8 × 10 | 0.92 | 1.07 | 0.76 | 1.17 | — |
| node | `batch-mutate/100` | yjs-v2 | 25 | 8 × 10 | 0.79 | 1.07 | 0.30 | 1.17 | — |
| node | `batch-mutate/100` | loro | 25 | 8 × 10 | 0.68 | 0.83 | 0.65 | 0.89 | — |
| node | `list-append/10` | pulsify | 25 | 10 × 100 | 4.13 | 4.77 | 2.52 | 5.07 | — |
| node | `list-append/10` | json-joy | 25 | 10 × 100 | 3.34 | 3.96 | 1.93 | 5.99 | — |
| node | `list-append/10` | yjs-v2 | 25 | 10 × 100 | 4.37 | 5.65 | 2.49 | 10.15 | — |
| node | `list-append/10` | loro | 25 | 10 × 100 | 5.96 | 6.36 | 5.62 | 6.88 | — |
| node | `batch-append/100` | pulsify | 25 | 4 × 5 | 3.61 | 3.81 | 2.05 | 3.88 | — |
| node | `batch-append/100` | json-joy | 25 | 4 × 5 | 2.96 | 4.19 | 1.97 | 4.93 | — |
| node | `batch-append/100` | yjs-v2 | 25 | 4 × 5 | 2.46 | 3.32 | 1.06 | 3.65 | — |
| node | `batch-append/100` | loro | 25 | 4 × 5 | 4.52 | 5.27 | 4.30 | 5.42 | — |
| node | `edit+encode/10` | pulsify | 25 | 8 × 100 | 3.82 | 4.35 | 3.54 | 4.47 | 24.00 |
| node | `edit+encode/10` | json-joy | 25 | 8 × 100 | 4.78 | 7.07 | 3.57 | 7.16 | 58.79 |
| node | `edit+encode/10` | yjs-v2 | 25 | 8 × 100 | 12.26 | 14.70 | 9.20 | 16.58 | 33.44 |
| node | `edit+encode/10` | loro | 25 | 8 × 100 | 10.06 | 11.46 | 9.48 | 14.40 | 86.57 |
| node | `edit+encode/10` | yjs-v1 | 25 | 8 × 100 | 6.82 | 10.56 | 4.77 | 12.22 | 23.54 |
| node | `delta-roundtrip/10` | pulsify | 25 | 8 × 50 | 10.34 | 16.86 | 8.12 | 17.84 | 24.00 |
| node | `delta-roundtrip/10` | json-joy | 25 | 8 × 50 | 8.93 | 13.81 | 6.86 | 15.15 | 63.88 |
| node | `delta-roundtrip/10` | yjs-v2 | 25 | 8 × 50 | 21.53 | 29.87 | 14.78 | 31.53 | 32.94 |
| node | `delta-roundtrip/10` | loro | 25 | 8 × 50 | 21.53 | 22.44 | 19.67 | 22.45 | 86.00 |
| node | `delta-roundtrip/10` | yjs-v1 | 25 | 8 × 50 | 12.43 | 14.84 | 8.47 | 15.04 | 22.96 |
| node | `delta-roundtrip/1000` | pulsify | 25 | 16 × 5 | 16.96 | 20.33 | 14.36 | 20.58 | 24.00 |
| node | `delta-roundtrip/1000` | json-joy | 25 | 16 × 5 | 139.96 | 149.72 | 123.82 | 149.87 | 70.60 |
| node | `delta-roundtrip/1000` | yjs-v2 | 25 | 16 × 5 | 52.68 | 61.84 | 48.62 | 62.31 | 34.20 |
| node | `delta-roundtrip/1000` | loro | 25 | 16 × 5 | 40.16 | 43.90 | 37.50 | 47.08 | 88.00 |
| node | `delta-roundtrip/1000` | yjs-v1 | 25 | 16 × 5 | 44.29 | 55.18 | 39.97 | 55.84 | 25.20 |
| node | `initial-load+materialize/10` | pulsify | 25 | 8 × 10 | 34.41 | 36.88 | 21.58 | 50.89 | 284.00 |
| node | `initial-load+materialize/10` | json-joy | 25 | 8 × 10 | 17.18 | 19.05 | 12.65 | 19.14 | 439.00 |
| node | `initial-load+materialize/10` | yjs-v2 | 25 | 8 × 10 | 68.92 | 88.28 | 42.23 | 128.29 | 449.00 |
| node | `initial-load+materialize/10` | loro | 25 | 8 × 10 | 56.70 | 60.34 | 54.91 | 61.16 | 1030.00 |
| node | `initial-load+materialize/10` | yjs-v1 | 25 | 8 × 10 | 69.36 | 90.86 | 42.61 | 94.05 | 593.00 |
| node | `initial-load/1000` | pulsify | 25 | 2 × 2 | 1341.60 | 1455.52 | 1264.62 | 1656.98 | 17027.00 |
| node | `initial-load/1000` | json-joy | 25 | 2 × 2 | 528.19 | 603.78 | 311.62 | 608.53 | 36766.00 |
| node | `initial-load/1000` | yjs-v2 | 25 | 2 × 2 | 2126.39 | 2692.40 | 1338.53 | 2695.33 | 30012.00 |
| node | `initial-load/1000` | loro | 25 | 2 × 2 | 313.54 | 352.30 | 255.82 | 371.87 | 49733.00 |
| node | `initial-load/1000` | yjs-v1 | 25 | 2 × 2 | 2199.66 | 3225.78 | 836.47 | 3231.78 | 47879.00 |
| node | `initial-load+materialize/1000` | pulsify | 25 | 2 × 2 | 1393.68 | 1576.32 | 1304.43 | 1823.40 | 17027.00 |
| node | `initial-load+materialize/1000` | json-joy | 25 | 2 × 2 | 1042.73 | 1287.19 | 902.45 | 1625.90 | 36766.00 |
| node | `initial-load+materialize/1000` | yjs-v2 | 25 | 2 × 2 | 2276.94 | 3091.60 | 1431.37 | 3226.11 | 30012.00 |
| node | `initial-load+materialize/1000` | loro | 25 | 2 × 2 | 2708.27 | 2909.01 | 2441.83 | 3033.52 | 49733.00 |
| node | `initial-load+materialize/1000` | yjs-v1 | 25 | 2 × 2 | 2650.33 | 3115.31 | 1024.15 | 3488.29 | 47879.00 |
| node | `offline-merge/100-per-peer` | pulsify | 25 | 16 × 1 | 38.40 | 71.11 | 30.15 | 79.17 | 66.00 |
| node | `offline-merge/100-per-peer` | json-joy | 25 | 16 × 1 | 43.34 | 50.44 | 38.07 | 85.06 | 139.00 |
| node | `offline-merge/100-per-peer` | yjs-v2 | 25 | 16 × 1 | 70.14 | 94.51 | 54.43 | 135.79 | 97.00 |
| node | `offline-merge/100-per-peer` | loro | 25 | 16 × 1 | 228.49 | 252.44 | 208.30 | 268.02 | 1624.00 |
| node | `offline-merge/100-per-peer` | yjs-v1 | 25 | 16 × 1 | 41.95 | 48.71 | 31.31 | 51.76 | 75.00 |
| node | `upstream-map-conflict/16-peers` | pulsify | 25 | 16 × 1 | 95.54 | 110.73 | 66.91 | 110.74 | 464.00 |
| node | `upstream-map-conflict/16-peers` | json-joy | 25 | 16 × 1 | 57.27 | 63.75 | 41.30 | 65.22 | 1024.00 |
| node | `upstream-map-conflict/16-peers` | yjs-v2 | 25 | 16 × 1 | 84.50 | 127.94 | 67.93 | 138.24 | 512.00 |
| node | `upstream-map-conflict/16-peers` | loro | 25 | 16 × 1 | 435.40 | 455.66 | 419.14 | 476.74 | 1536.00 |
| node | `upstream-map-conflict/16-peers` | yjs-v1 | 25 | 16 × 1 | 79.89 | 100.84 | 58.33 | 197.08 | 336.00 |
| node | `upstream-map-conflict-batch/16-peers` | pulsify | 25 | 16 × 1 | 97.90 | 165.21 | 80.52 | 305.31 | 464.00 |
| node | `upstream-map-conflict-batch/16-peers` | json-joy | 25 | 16 × 1 | 57.92 | 100.63 | 39.57 | 122.63 | 1024.00 |
| node | `upstream-map-conflict-batch/16-peers` | yjs-v2 | 25 | 16 × 1 | 53.62 | 68.85 | 36.88 | 123.71 | 512.00 |
| node | `upstream-map-conflict-batch/16-peers` | loro | 25 | 16 × 1 | 276.60 | 329.84 | 250.97 | 342.55 | 1536.00 |
| node | `upstream-map-conflict-batch/16-peers` | yjs-v1 | 25 | 16 × 1 | 46.35 | 62.45 | 32.79 | 65.38 | 336.00 |
| node | `aged-session/8-peers` | pulsify | 10 | 1 × 1 | 103611.46 | 106906.63 | 95237.25 | 106906.63 | 615855.00 |
| node | `aged-session/8-peers` | json-joy | 10 | 1 × 1 | 234295.58 | 253252.12 | 212609.00 | 253252.12 | 1837175.00 |
| node | `aged-session/8-peers` | yjs-v2 | 10 | 1 × 1 | 145330.25 | 160459.79 | 137815.46 | 160459.79 | 934403.00 |
| node | `aged-session/8-peers` | loro | 10 | 1 × 1 | 462785.37 | 541587.21 | 453108.71 | 541587.21 | 958164.00 |
| node | `aged-session/8-peers` | yjs-v1 | 10 | 1 × 1 | 146969.67 | 157894.33 | 132352.58 | 157894.33 | 1260102.00 |
| node | `aged-encode/8-peers` | pulsify | 10 | 1 × 1 | 596.58 | 1335.92 | 510.92 | 1335.92 | 18591.00 |
| node | `aged-encode/8-peers` | json-joy | 10 | 1 × 1 | 830.04 | 1119.46 | 551.79 | 1119.46 | 24551.00 |
| node | `aged-encode/8-peers` | yjs-v2 | 10 | 1 × 1 | 4391.00 | 6211.08 | 2728.13 | 6211.08 | 45100.00 |
| node | `aged-encode/8-peers` | loro | 10 | 1 × 1 | 5718.37 | 5913.04 | 5379.29 | 5913.04 | 120980.00 |
| node | `aged-encode/8-peers` | yjs-v1 | 10 | 1 × 1 | 4871.67 | 5440.17 | 3321.92 | 5440.17 | 61348.00 |
| node | `aged-encode/8-peers` | loro-shallow | 10 | 1 × 1 | 34543.25 | 35950.79 | 33965.12 | 35950.79 | 130060.00 |
| node | `aged-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 1046.46 | 1723.92 | 766.88 | 1723.92 | 18591.00 |
| node | `aged-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 1834.67 | 1960.08 | 1537.83 | 1960.08 | 24551.00 |
| node | `aged-load+materialize/8-peers` | yjs-v2 | 10 | 1 × 1 | 10088.87 | 11243.87 | 8344.04 | 11243.87 | 45100.00 |
| node | `aged-load+materialize/8-peers` | loro | 10 | 1 × 1 | 2396.62 | 2977.25 | 2311.54 | 2977.25 | 120980.00 |
| node | `aged-load+materialize/8-peers` | yjs-v1 | 10 | 1 × 1 | 10476.79 | 13091.58 | 8113.25 | 13091.58 | 61348.00 |
| node | `aged-load+materialize/8-peers` | loro-shallow | 10 | 1 × 1 | 2749.33 | 2833.62 | 2535.33 | 2833.62 | 130060.00 |
| node | `aged-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 1236.83 | 2049.17 | 1070.96 | 2049.17 | 15627.00 |
| node | `aged-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 7317.25 | 7768.54 | 6651.79 | 7768.54 | 36181.00 |
| node | `aged-catch-up/8-peers` | yjs-v2 | 10 | 1 × 1 | 9942.62 | 13818.71 | 9107.54 | 13818.71 | 27821.00 |
| node | `aged-catch-up/8-peers` | loro | 10 | 1 × 1 | 10675.75 | 11123.71 | 10367.54 | 11123.71 | 49144.00 |
| node | `aged-catch-up/8-peers` | yjs-v1 | 10 | 1 × 1 | 8567.33 | 13675.88 | 7483.17 | 13675.88 | 37641.00 |
| node | `aged-versioned-session/8-peers` | pulsify | 10 | 1 × 1 | 266741.58 | 287553.46 | 257937.75 | 287553.46 | 853038.00 |
| node | `aged-versioned-session/8-peers` | json-joy | 10 | 1 × 1 | 314445.71 | 343577.25 | 302124.79 | 343577.25 | 1571362.00 |
| node | `aged-versioned-session/8-peers` | loro | 10 | 1 × 1 | 462754.38 | 471980.67 | 446061.83 | 471980.67 | 958164.00 |
| node | `aged-versioned-encode/8-peers` | pulsify | 10 | 1 × 1 | 15965.25 | 21974.12 | 12619.42 | 21974.12 | 119432.00 |
| node | `aged-versioned-encode/8-peers` | json-joy | 10 | 1 × 1 | 4198.21 | 6638.29 | 3791.29 | 6638.29 | 248394.00 |
| node | `aged-versioned-encode/8-peers` | loro | 10 | 1 × 1 | 5826.71 | 7197.79 | 5255.21 | 7197.79 | 120980.00 |
| node | `aged-versioned-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 13558.75 | 16515.88 | 12398.13 | 16515.88 | 119432.00 |
| node | `aged-versioned-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 14448.46 | 17733.33 | 9756.54 | 17733.33 | 248394.00 |
| node | `aged-versioned-load+materialize/8-peers` | loro | 10 | 1 × 1 | 2402.04 | 2573.96 | 2144.00 | 2573.96 | 120980.00 |
| node | `aged-versioned-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 39734.58 | 55503.08 | 34192.54 | 55503.08 | 49113.00 |
| node | `aged-versioned-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 9188.17 | 11258.25 | 7604.21 | 11258.25 | 98062.00 |
| node | `aged-versioned-catch-up/8-peers` | loro | 10 | 1 × 1 | 11862.08 | 12282.33 | 11292.25 | 12282.33 | 49144.00 |
| node | `aged-versioned-checkout/8-peers` | pulsify | 10 | 1 × 1 | 31045.67 | 34008.54 | 24389.63 | 34008.54 | — |
| node | `aged-versioned-checkout/8-peers` | json-joy | 10 | 1 × 1 | 4982.33 | 5369.79 | 4343.04 | 5369.79 | — |
| node | `aged-versioned-checkout/8-peers` | loro | 10 | 1 × 1 | 23785.29 | 26867.42 | 23297.71 | 26867.42 | — |
| node | `proxy-overhead/read-count` | native-json-joy | 25 | 1 × 100000 | 0.02 | 0.03 | 0.02 | 0.03 | — |
| node | `proxy-overhead/read-count` | pulsify-direct | 25 | 1 × 100000 | 0.01 | 0.02 | 0.01 | 0.02 | — |
| node | `proxy-overhead/read-count` | pulsify-proxy | 25 | 1 × 100000 | 0.07 | 0.08 | 0.07 | 0.08 | — |
| node | `proxy-overhead/mutate-history-0` | native-json-joy | 25 | 40 × 200 | 1.17 | 1.56 | 0.80 | 1.57 | — |
| node | `proxy-overhead/mutate-history-0` | pulsify-direct | 25 | 40 × 200 | 1.28 | 1.62 | 0.40 | 1.91 | — |
| node | `proxy-overhead/mutate-history-0` | pulsify-proxy | 25 | 40 × 200 | 1.26 | 1.51 | 0.43 | 1.59 | — |
| node | `proxy-overhead/mutate-history-1000` | native-json-joy | 25 | 40 × 200 | 0.73 | 0.81 | 0.33 | 0.82 | — |
| node | `proxy-overhead/mutate-history-1000` | pulsify-direct | 25 | 40 × 200 | 0.41 | 0.45 | 0.38 | 0.45 | — |
| node | `proxy-overhead/mutate-history-1000` | pulsify-proxy | 25 | 40 × 200 | 0.43 | 0.48 | 0.39 | 0.49 | — |
| node | `proxy-overhead/mutate-history-5000` | native-json-joy | 25 | 40 × 200 | 0.82 | 0.90 | 0.69 | 0.99 | — |
| node | `proxy-overhead/mutate-history-5000` | pulsify-direct | 25 | 40 × 200 | 0.41 | 0.46 | 0.38 | 0.48 | — |
| node | `proxy-overhead/mutate-history-5000` | pulsify-proxy | 25 | 40 × 200 | 0.46 | 0.51 | 0.39 | 0.53 | — |
| bun | `create/10` | pulsify | 25 | 5 × 20 | 5.19 | 9.43 | 4.58 | 14.10 | — |
| bun | `create/10` | json-joy | 25 | 5 × 20 | 6.03 | 7.90 | 5.59 | 8.74 | — |
| bun | `create/10` | yjs-v2 | 25 | 5 × 20 | 8.00 | 10.74 | 7.41 | 12.21 | — |
| bun | `create/10` | loro | 25 | 5 × 20 | 42.69 | 52.38 | 40.39 | 56.70 | — |
| bun | `create+encode/10` | pulsify | 25 | 5 × 20 | 7.69 | 9.84 | 6.88 | 10.50 | 284.00 |
| bun | `create+encode/10` | json-joy | 25 | 5 × 20 | 9.29 | 10.27 | 8.27 | 10.95 | 439.00 |
| bun | `create+encode/10` | yjs-v2 | 25 | 5 × 20 | 15.52 | 17.98 | 14.07 | 18.16 | 449.00 |
| bun | `create+encode/10` | loro | 25 | 5 × 20 | 83.85 | 91.06 | 79.94 | 91.79 | 1030.00 |
| bun | `create+encode/10` | yjs-v1 | 25 | 5 × 20 | 12.20 | 13.18 | 10.95 | 13.55 | 593.00 |
| bun | `create/1000` | pulsify | 25 | 2 × 2 | 246.42 | 262.10 | 238.44 | 264.71 | — |
| bun | `create/1000` | json-joy | 25 | 2 × 2 | 449.42 | 466.56 | 427.50 | 467.93 | — |
| bun | `create/1000` | yjs-v2 | 25 | 2 × 2 | 313.55 | 324.95 | 308.31 | 327.26 | — |
| bun | `create/1000` | loro | 25 | 2 × 2 | 3090.48 | 3232.57 | 3008.65 | 3251.72 | — |
| bun | `create+encode/1000` | pulsify | 25 | 2 × 2 | 284.54 | 294.26 | 264.99 | 300.28 | 17027.00 |
| bun | `create+encode/1000` | json-joy | 25 | 2 × 2 | 690.89 | 725.51 | 667.24 | 735.65 | 36766.00 |
| bun | `create+encode/1000` | yjs-v2 | 25 | 2 × 2 | 462.63 | 509.61 | 452.55 | 521.61 | 30012.00 |
| bun | `create+encode/1000` | loro | 25 | 2 × 2 | 4685.22 | 4915.16 | 4611.77 | 4932.37 | 49733.00 |
| bun | `create+encode/1000` | yjs-v1 | 25 | 2 × 2 | 486.98 | 524.81 | 475.95 | 563.16 | 47879.00 |
| bun | `export-first/1000` | pulsify | 25 | 16 × 1 | 34.03 | 40.83 | 30.26 | 44.83 | 17027.00 |
| bun | `export-first/1000` | json-joy | 25 | 16 × 1 | 266.52 | 284.18 | 252.84 | 288.19 | 36766.00 |
| bun | `export-first/1000` | yjs-v2 | 25 | 16 × 1 | 167.00 | 175.40 | 150.77 | 175.53 | 30012.00 |
| bun | `export-first/1000` | loro | 25 | 16 × 1 | 1617.69 | 1730.53 | 1595.47 | 1803.25 | 49733.00 |
| bun | `export-first/1000` | yjs-v1 | 25 | 16 × 1 | 186.95 | 200.40 | 179.22 | 202.53 | 47879.00 |
| bun | `export-repeat/1000` | pulsify | 25 | 40 × 1 | 3.46 | 4.33 | 3.16 | 6.36 | 17027.00 |
| bun | `export-repeat/1000` | json-joy | 25 | 40 × 1 | 242.88 | 267.42 | 230.96 | 282.48 | 36766.00 |
| bun | `export-repeat/1000` | yjs-v2 | 25 | 40 × 1 | 146.23 | 177.53 | 140.19 | 202.99 | 30012.00 |
| bun | `export-repeat/1000` | loro | 25 | 40 × 1 | 39.28 | 53.54 | 37.82 | 69.04 | 49733.00 |
| bun | `export-repeat/1000` | yjs-v1 | 25 | 40 × 1 | 182.48 | 195.39 | 168.57 | 208.04 | 47879.00 |
| bun | `read-count/10` | pulsify | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.02 | — |
| bun | `read-count/10` | json-joy | 25 | 1 × 100000 | 0.01 | 0.01 | 0.00 | 0.01 | — |
| bun | `read-count/10` | yjs-v2 | 25 | 1 × 100000 | 0.01 | 0.01 | 0.01 | 0.01 | — |
| bun | `read-count/10` | loro | 25 | 1 × 100000 | 0.13 | 0.13 | 0.12 | 0.13 | — |
| bun | `mutate/history-0` | pulsify | 25 | 40 × 200 | 0.22 | 0.23 | 0.19 | 0.31 | — |
| bun | `mutate/history-0` | json-joy | 25 | 40 × 200 | 0.21 | 0.22 | 0.21 | 0.22 | — |
| bun | `mutate/history-0` | yjs-v2 | 25 | 40 × 200 | 0.77 | 0.79 | 0.76 | 0.80 | — |
| bun | `mutate/history-0` | loro | 25 | 40 × 200 | 1.16 | 1.19 | 1.15 | 1.23 | — |
| bun | `mutate/history-1000` | pulsify | 25 | 40 × 200 | 0.19 | 0.21 | 0.18 | 0.22 | — |
| bun | `mutate/history-1000` | json-joy | 25 | 40 × 200 | 0.22 | 0.23 | 0.21 | 0.24 | — |
| bun | `mutate/history-1000` | yjs-v2 | 25 | 40 × 200 | 0.78 | 0.86 | 0.76 | 1.65 | — |
| bun | `mutate/history-1000` | loro | 25 | 40 × 200 | 1.20 | 1.29 | 1.16 | 1.33 | — |
| bun | `mutate/history-5000` | pulsify | 25 | 40 × 200 | 0.19 | 0.20 | 0.19 | 0.20 | — |
| bun | `mutate/history-5000` | json-joy | 25 | 40 × 200 | 0.22 | 0.22 | 0.21 | 0.23 | — |
| bun | `mutate/history-5000` | yjs-v2 | 25 | 40 × 200 | 0.76 | 0.79 | 0.75 | 0.85 | — |
| bun | `mutate/history-5000` | loro | 25 | 40 × 200 | 1.19 | 1.23 | 1.16 | 1.24 | — |
| bun | `batch-mutate/100` | pulsify | 25 | 8 × 10 | 0.18 | 0.22 | 0.18 | 0.22 | — |
| bun | `batch-mutate/100` | json-joy | 25 | 8 × 10 | 0.20 | 0.20 | 0.19 | 0.21 | — |
| bun | `batch-mutate/100` | yjs-v2 | 25 | 8 × 10 | 0.14 | 0.15 | 0.14 | 0.16 | — |
| bun | `batch-mutate/100` | loro | 25 | 8 × 10 | 0.46 | 0.49 | 0.45 | 0.52 | — |
| bun | `list-append/10` | pulsify | 25 | 10 × 100 | 0.72 | 1.03 | 0.66 | 2.79 | — |
| bun | `list-append/10` | json-joy | 25 | 10 × 100 | 0.70 | 0.83 | 0.64 | 0.86 | — |
| bun | `list-append/10` | yjs-v2 | 25 | 10 × 100 | 1.15 | 1.24 | 1.08 | 1.25 | — |
| bun | `list-append/10` | loro | 25 | 10 × 100 | 3.99 | 4.14 | 3.91 | 5.09 | — |
| bun | `batch-append/100` | pulsify | 25 | 4 × 5 | 0.64 | 0.66 | 0.61 | 0.66 | — |
| bun | `batch-append/100` | json-joy | 25 | 4 × 5 | 0.64 | 0.66 | 0.63 | 0.67 | — |
| bun | `batch-append/100` | yjs-v2 | 25 | 4 × 5 | 0.68 | 0.73 | 0.66 | 0.73 | — |
| bun | `batch-append/100` | loro | 25 | 4 × 5 | 3.17 | 3.26 | 3.09 | 3.26 | — |
| bun | `edit+encode/10` | pulsify | 25 | 8 × 100 | 0.80 | 0.91 | 0.73 | 1.16 | 24.00 |
| bun | `edit+encode/10` | json-joy | 25 | 8 × 100 | 1.97 | 2.12 | 1.79 | 2.34 | 58.79 |
| bun | `edit+encode/10` | yjs-v2 | 25 | 8 × 100 | 4.38 | 5.83 | 4.17 | 7.02 | 33.44 |
| bun | `edit+encode/10` | loro | 25 | 8 × 100 | 6.74 | 7.49 | 6.35 | 8.06 | 86.57 |
| bun | `edit+encode/10` | yjs-v1 | 25 | 8 × 100 | 1.80 | 2.23 | 1.64 | 2.26 | 23.54 |
| bun | `delta-roundtrip/10` | pulsify | 25 | 8 × 50 | 2.03 | 2.14 | 1.81 | 2.26 | 24.00 |
| bun | `delta-roundtrip/10` | json-joy | 25 | 8 × 50 | 3.00 | 3.60 | 2.83 | 3.68 | 63.88 |
| bun | `delta-roundtrip/10` | yjs-v2 | 25 | 8 × 50 | 6.31 | 6.60 | 6.14 | 6.74 | 32.94 |
| bun | `delta-roundtrip/10` | loro | 25 | 8 × 50 | 13.49 | 13.86 | 13.23 | 14.03 | 86.00 |
| bun | `delta-roundtrip/10` | yjs-v1 | 25 | 8 × 50 | 3.13 | 3.42 | 3.04 | 3.90 | 22.96 |
| bun | `delta-roundtrip/1000` | pulsify | 25 | 16 × 5 | 3.16 | 3.50 | 2.84 | 5.33 | 24.00 |
| bun | `delta-roundtrip/1000` | json-joy | 25 | 16 × 5 | 107.82 | 116.74 | 98.10 | 116.85 | 70.60 |
| bun | `delta-roundtrip/1000` | yjs-v2 | 25 | 16 × 5 | 16.01 | 16.68 | 15.63 | 18.09 | 34.20 |
| bun | `delta-roundtrip/1000` | loro | 25 | 16 × 5 | 23.11 | 24.81 | 21.97 | 25.11 | 88.00 |
| bun | `delta-roundtrip/1000` | yjs-v1 | 25 | 16 × 5 | 12.42 | 13.55 | 12.04 | 17.46 | 25.20 |
| bun | `initial-load+materialize/10` | pulsify | 25 | 8 × 10 | 7.08 | 7.69 | 6.69 | 7.95 | 284.00 |
| bun | `initial-load+materialize/10` | json-joy | 25 | 8 × 10 | 9.40 | 9.93 | 8.90 | 10.29 | 439.00 |
| bun | `initial-load+materialize/10` | yjs-v2 | 25 | 8 × 10 | 11.18 | 12.80 | 10.60 | 18.93 | 449.00 |
| bun | `initial-load+materialize/10` | loro | 25 | 8 × 10 | 36.14 | 40.79 | 34.88 | 42.00 | 1030.00 |
| bun | `initial-load+materialize/10` | yjs-v1 | 25 | 8 × 10 | 12.47 | 13.18 | 11.89 | 13.22 | 593.00 |
| bun | `initial-load/1000` | pulsify | 25 | 2 × 2 | 310.87 | 445.25 | 297.92 | 463.33 | 17027.00 |
| bun | `initial-load/1000` | json-joy | 25 | 2 × 2 | 256.22 | 291.93 | 242.94 | 303.98 | 36766.00 |
| bun | `initial-load/1000` | yjs-v2 | 25 | 2 × 2 | 443.22 | 565.88 | 420.72 | 589.77 | 30012.00 |
| bun | `initial-load/1000` | loro | 25 | 2 × 2 | 146.24 | 200.02 | 138.84 | 216.32 | 49733.00 |
| bun | `initial-load/1000` | yjs-v1 | 25 | 2 × 2 | 540.17 | 677.14 | 511.69 | 738.50 | 47879.00 |
| bun | `initial-load+materialize/1000` | pulsify | 25 | 2 × 2 | 327.70 | 455.11 | 315.69 | 574.56 | 17027.00 |
| bun | `initial-load+materialize/1000` | json-joy | 25 | 2 × 2 | 635.80 | 721.80 | 619.27 | 873.71 | 36766.00 |
| bun | `initial-load+materialize/1000` | yjs-v2 | 25 | 2 × 2 | 526.81 | 574.20 | 508.64 | 581.26 | 30012.00 |
| bun | `initial-load+materialize/1000` | loro | 25 | 2 × 2 | 1652.21 | 1815.48 | 1626.96 | 1831.49 | 49733.00 |
| bun | `initial-load+materialize/1000` | yjs-v1 | 25 | 2 × 2 | 619.96 | 650.64 | 600.66 | 692.39 | 47879.00 |
| bun | `offline-merge/100-per-peer` | pulsify | 25 | 16 × 1 | 17.95 | 24.90 | 14.26 | 49.44 | 66.00 |
| bun | `offline-merge/100-per-peer` | json-joy | 25 | 16 × 1 | 24.73 | 28.60 | 22.29 | 29.36 | 139.00 |
| bun | `offline-merge/100-per-peer` | yjs-v2 | 25 | 16 × 1 | 23.72 | 26.06 | 22.10 | 28.36 | 97.00 |
| bun | `offline-merge/100-per-peer` | loro | 25 | 16 × 1 | 138.06 | 143.65 | 133.67 | 144.92 | 1624.00 |
| bun | `offline-merge/100-per-peer` | yjs-v1 | 25 | 16 × 1 | 16.32 | 20.69 | 15.29 | 22.57 | 75.00 |
| bun | `upstream-map-conflict/16-peers` | pulsify | 25 | 16 × 1 | 34.96 | 42.08 | 31.41 | 45.36 | 464.00 |
| bun | `upstream-map-conflict/16-peers` | json-joy | 25 | 16 × 1 | 26.45 | 28.62 | 24.28 | 28.99 | 1024.00 |
| bun | `upstream-map-conflict/16-peers` | yjs-v2 | 25 | 16 × 1 | 51.79 | 59.26 | 47.66 | 61.07 | 512.00 |
| bun | `upstream-map-conflict/16-peers` | loro | 25 | 16 × 1 | 302.61 | 309.11 | 295.80 | 312.64 | 1536.00 |
| bun | `upstream-map-conflict/16-peers` | yjs-v1 | 25 | 16 × 1 | 40.35 | 45.15 | 37.87 | 49.90 | 336.00 |
| bun | `upstream-map-conflict-batch/16-peers` | pulsify | 25 | 16 × 1 | 31.52 | 35.10 | 28.57 | 36.15 | 464.00 |
| bun | `upstream-map-conflict-batch/16-peers` | json-joy | 25 | 16 × 1 | 25.87 | 28.49 | 24.11 | 30.67 | 1024.00 |
| bun | `upstream-map-conflict-batch/16-peers` | yjs-v2 | 25 | 16 × 1 | 33.36 | 38.54 | 31.43 | 38.95 | 512.00 |
| bun | `upstream-map-conflict-batch/16-peers` | loro | 25 | 16 × 1 | 176.31 | 187.71 | 170.08 | 187.86 | 1536.00 |
| bun | `upstream-map-conflict-batch/16-peers` | yjs-v1 | 25 | 16 × 1 | 22.68 | 25.24 | 21.12 | 25.80 | 336.00 |
| bun | `aged-session/8-peers` | pulsify | 10 | 1 × 1 | 56708.08 | 88101.29 | 51057.08 | 88101.29 | 615855.00 |
| bun | `aged-session/8-peers` | json-joy | 10 | 1 × 1 | 137364.46 | 159571.42 | 128256.83 | 159571.42 | 1837175.00 |
| bun | `aged-session/8-peers` | yjs-v2 | 10 | 1 × 1 | 105107.00 | 173446.04 | 102024.08 | 173446.04 | 934403.00 |
| bun | `aged-session/8-peers` | loro | 10 | 1 × 1 | 327733.71 | 390624.25 | 308488.62 | 390624.25 | 958164.00 |
| bun | `aged-session/8-peers` | yjs-v1 | 10 | 1 × 1 | 109443.33 | 114849.67 | 99239.00 | 114849.67 | 1260102.00 |
| bun | `aged-encode/8-peers` | pulsify | 10 | 1 × 1 | 487.17 | 768.92 | 416.83 | 768.92 | 18591.00 |
| bun | `aged-encode/8-peers` | json-joy | 10 | 1 × 1 | 438.50 | 661.04 | 386.71 | 661.04 | 24551.00 |
| bun | `aged-encode/8-peers` | yjs-v2 | 10 | 1 × 1 | 673.67 | 1206.79 | 593.62 | 1206.79 | 45100.00 |
| bun | `aged-encode/8-peers` | loro | 10 | 1 × 1 | 3933.83 | 4060.92 | 3853.17 | 4060.92 | 120980.00 |
| bun | `aged-encode/8-peers` | yjs-v1 | 10 | 1 × 1 | 601.63 | 844.25 | 530.62 | 844.25 | 61348.00 |
| bun | `aged-encode/8-peers` | loro-shallow | 10 | 1 × 1 | 24048.83 | 28704.21 | 23394.33 | 28704.21 | 130060.00 |
| bun | `aged-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 600.67 | 785.50 | 554.75 | 785.50 | 18591.00 |
| bun | `aged-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 959.88 | 1112.83 | 897.75 | 1112.83 | 24551.00 |
| bun | `aged-load+materialize/8-peers` | yjs-v2 | 10 | 1 × 1 | 3313.96 | 3630.00 | 3213.29 | 3630.00 | 45100.00 |
| bun | `aged-load+materialize/8-peers` | loro | 10 | 1 × 1 | 1389.33 | 1601.96 | 1343.33 | 1601.96 | 120980.00 |
| bun | `aged-load+materialize/8-peers` | yjs-v1 | 10 | 1 × 1 | 3164.13 | 3416.21 | 3058.37 | 3416.21 | 61348.00 |
| bun | `aged-load+materialize/8-peers` | loro-shallow | 10 | 1 × 1 | 1620.21 | 1685.46 | 1573.25 | 1685.46 | 130060.00 |
| bun | `aged-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 903.21 | 946.25 | 836.17 | 946.25 | 15627.00 |
| bun | `aged-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 2404.62 | 3299.29 | 2278.88 | 3299.29 | 36181.00 |
| bun | `aged-catch-up/8-peers` | yjs-v2 | 10 | 1 × 1 | 2896.12 | 3754.33 | 2725.50 | 3754.33 | 27821.00 |
| bun | `aged-catch-up/8-peers` | loro | 10 | 1 × 1 | 7263.29 | 7759.71 | 7041.46 | 7759.71 | 49144.00 |
| bun | `aged-catch-up/8-peers` | yjs-v1 | 10 | 1 × 1 | 2729.00 | 2784.25 | 2626.42 | 2784.25 | 37641.00 |
| bun | `aged-versioned-session/8-peers` | pulsify | 10 | 1 × 1 | 160693.08 | 204458.46 | 151643.67 | 204458.46 | 853038.00 |
| bun | `aged-versioned-session/8-peers` | json-joy | 10 | 1 × 1 | 119824.08 | 126287.54 | 115286.46 | 126287.54 | 1571362.00 |
| bun | `aged-versioned-session/8-peers` | loro | 10 | 1 × 1 | 309468.92 | 317021.71 | 306594.13 | 317021.71 | 958164.00 |
| bun | `aged-versioned-encode/8-peers` | pulsify | 10 | 1 × 1 | 4849.75 | 7213.33 | 4602.42 | 7213.33 | 119432.00 |
| bun | `aged-versioned-encode/8-peers` | json-joy | 10 | 1 × 1 | 2520.29 | 2618.42 | 2326.13 | 2618.42 | 248394.00 |
| bun | `aged-versioned-encode/8-peers` | loro | 10 | 1 × 1 | 4079.33 | 7481.71 | 3818.17 | 7481.71 | 120980.00 |
| bun | `aged-versioned-load+materialize/8-peers` | pulsify | 10 | 1 × 1 | 5089.83 | 5149.62 | 4835.79 | 5149.62 | 119432.00 |
| bun | `aged-versioned-load+materialize/8-peers` | json-joy | 10 | 1 × 1 | 6749.79 | 7096.17 | 6326.29 | 7096.17 | 248394.00 |
| bun | `aged-versioned-load+materialize/8-peers` | loro | 10 | 1 × 1 | 1393.92 | 1475.12 | 1333.42 | 1475.12 | 120980.00 |
| bun | `aged-versioned-catch-up/8-peers` | pulsify | 10 | 1 × 1 | 9911.08 | 13075.33 | 9485.38 | 13075.33 | 49113.00 |
| bun | `aged-versioned-catch-up/8-peers` | json-joy | 10 | 1 × 1 | 5445.42 | 6965.04 | 5040.54 | 6965.04 | 98062.00 |
| bun | `aged-versioned-catch-up/8-peers` | loro | 10 | 1 × 1 | 7252.46 | 8423.87 | 7055.92 | 8423.87 | 49144.00 |
| bun | `aged-versioned-checkout/8-peers` | pulsify | 10 | 1 × 1 | 6811.87 | 6909.29 | 6510.54 | 6909.29 | — |
| bun | `aged-versioned-checkout/8-peers` | json-joy | 10 | 1 × 1 | 2574.83 | 2729.50 | 2363.87 | 2729.50 | — |
| bun | `aged-versioned-checkout/8-peers` | loro | 10 | 1 × 1 | 16367.63 | 17112.13 | 15852.42 | 17112.13 | — |
| bun | `proxy-overhead/read-count` | native-json-joy | 25 | 1 × 100000 | 0.01 | 0.01 | 0.01 | 0.01 | — |
| bun | `proxy-overhead/read-count` | pulsify-direct | 25 | 1 × 100000 | 0.01 | 0.01 | 0.01 | 0.01 | — |
| bun | `proxy-overhead/read-count` | pulsify-proxy | 25 | 1 × 100000 | 0.02 | 0.02 | 0.02 | 0.02 | — |
| bun | `proxy-overhead/mutate-history-0` | native-json-joy | 25 | 40 × 200 | 0.22 | 0.23 | 0.22 | 0.33 | — |
| bun | `proxy-overhead/mutate-history-0` | pulsify-direct | 25 | 40 × 200 | 0.29 | 0.31 | 0.27 | 0.38 | — |
| bun | `proxy-overhead/mutate-history-0` | pulsify-proxy | 25 | 40 × 200 | 0.30 | 0.31 | 0.27 | 0.32 | — |
| bun | `proxy-overhead/mutate-history-1000` | native-json-joy | 25 | 40 × 200 | 0.22 | 0.24 | 0.22 | 0.24 | — |
| bun | `proxy-overhead/mutate-history-1000` | pulsify-direct | 25 | 40 × 200 | 0.23 | 0.24 | 0.22 | 0.24 | — |
| bun | `proxy-overhead/mutate-history-1000` | pulsify-proxy | 25 | 40 × 200 | 0.23 | 0.25 | 0.22 | 0.25 | — |
| bun | `proxy-overhead/mutate-history-5000` | native-json-joy | 25 | 40 × 200 | 0.23 | 0.32 | 0.22 | 0.36 | — |
| bun | `proxy-overhead/mutate-history-5000` | pulsify-direct | 25 | 40 × 200 | 0.23 | 0.27 | 0.22 | 0.28 | — |
| bun | `proxy-overhead/mutate-history-5000` | pulsify-proxy | 25 | 40 × 200 | 0.24 | 0.28 | 0.23 | 0.34 | — |
