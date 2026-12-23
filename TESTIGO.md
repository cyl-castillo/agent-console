# Testigo — From Intent to Proof (draft v0.3, 2026-07-15)

> Nombre elegido: **Testigo** (colisión verificada: limpio). El working name anterior era "ProofFlow", que colisiona ×4.

Capa de confianza que conecta la intención humana original con la ejecución por agentes y la
evidencia verificable del resultado. No es task manager, ni CI/CD, ni agente, ni pagos.

---

## 1. Veredicto de la investigación (2026-07)

**Espacio: parcialmente ocupado, calentándose rápido, sin estándar adoptado. Ventana: ~6-12 meses.**

| Quién | Qué cubre de la cadena | Qué NO cubre | Tipo / madurez |
|---|---|---|---|
| in-toto / SLSA / sigstore | Provenance de build, atestaciones firmadas (DSSE) | Intención humana, aprobación, acciones de agentes | Estándar abierto maduro (CNCF) |
| W3C PROV / PROV-O | Modelo genérico quién-hizo-qué post-hoc | Nada nativo de agentes IA (PROV-AGENT es research 2025) | Estándar W3C, adopción académica |
| OTel GenAI / LangSmith / Langfuse | Telemetría de ejecución del agente | Evidencia firmable, aprobación, intención upstream | Maduro en observabilidad |
| Identidad/delegación 2025-26 (AIP, Agent Passport, HDP, KYA, APS) | Delegación humano→agente verificable, receipts | Cadena completa intención→evidencia→resultado | Papers arXiv, NADA adoptado |
| AER (Agent Execution Record) | Razonamiento del agente durante ejecución | Intención del cliente, reglas de negocio, aprobación | Paper 2026 + SDK preliminar |
| EU AI Act art. 12/14, ISO 42001 | **Demanda** esta trazabilidad (reconstrucción por decisión + registro de supervisión humana), high-risk desde ago 2026 | Es ley, no implementación | Viento de cola regulatorio |
| Claude Enterprise (Audit Logs + Compliance API) | 35 tipos de evento, retención 6 años, OTel | ⚠️ **NO captura sesiones locales** (gap documentado); solo su engine | Producto, enterprise-only |
| GitHub agentic audit log / Copilot | Eventos de agentes **hosteados en GitHub** | Agentes locales, otros engines, intención/aprobación | Producto |
| ProvenanceOne, aybruhm/provenance, Cursor Origin | Middleware de governance / git forge para agentes | Capa local del developer; POCs tempranos | Productos/POCs 2026 |
| Vanta/Drata, DOORS/ALM | Controls de compliance; requisito→test clásico | Acciones de agentes, evidencia por acción | Productos maduros, otro nivel |
| **Hyperion-GPU/ProofFlow** ⚠️ | Work contract → proof packet, MCP para Claude Code/Codex | Es tool standalone (hay que trabajar DENTRO de él), no protocolo; 48★ v0.1.8 | Competidor directo (y dueño del ex working name) |

**El hueco estructural** (la tesis de éxito): las plataformas auditan *su* lado — Anthropic audita su
API/enterprise pero no la sesión local; GitHub audita sus agentes hosteados; los observability venden
telemetría sin firma ni aprobación. **Nadie está parado en la máquina del humano, en el momento de la
aprobación, con visión multi-engine.** Ahí está agent-console, y ya captura ~80% de los insumos.

## 2. Estrategia de éxito

### Posicionamiento
- **Categoría** (lo que evangelizamos): *intent-to-proof* — "toda acción importante de un agente
  puede demostrar por qué existió, quién la aprobó y qué evidencia produjo".
- **Producto** (la cuña): el **proof packet** — un artefacto portable, firmado y verificable
  *sin agent-console*, que se adjunta a un PR, un release, una factura o un deploy.
- **Protocolo** (el foso): el formato del packet + la coreografía de captura, publicado como
  predicado in-toto (interoperar > inventar).

### Loop de adopción (el packet ES el marketing)
1. El packet se comparte hacia afuera (PR, cliente, auditor) con un verificador de un click.
2. Quien lo recibe ve la cadena intención→aprobación→evidencia y pregunta "¿cómo genero yo esto?".
3. Respuesta: agent-console. El verificador standalone es la puerta de entrada gratuita.

### Dogfooding ×2 (credibilidad antes que spec)
- **agent-console self-hosted**: cada PR del propio repo lleva su proof packet + commit trailer.
  El badge en el README y los PRs verificables SON la insignia.
- **Fixy como caso de estudio**: cada deploy de Fixy lleva packet (encaja con FIXY_AGENTIC_COMPANY:
  una empresa operada por agentes que puede *demostrar* lo que sus agentes hicieron). Es la historia
  de venta: "así opera una empresa agéntica auditable".

### Interoperar, no inventar
- Packet = in-toto Statement + DSSE envelope, predicado propio `…/attestation/v0.1` → verificable
  con tooling sigstore existente, historia EU AI Act art. 12 gratis.
- Commits de agentes con trailers `Proof-Case:` / `Agent-Session:` — alineado con la práctica
  emergente de git-auditing (trailers sobreviven rebases).
- Vocabulario del spec mapeado a art. 12/14 (reconstrucción por decisión, registro de supervisión
  humana) → cada feature es un checkbox regulatorio.

### Métricas de éxito (en orden)
1. Primer packet real: un deploy de Fixy o un PR de agent-console con packet verificable.
2. Un tercero verifica un packet **sin instalar agent-console** (verificador standalone funciona).
3. Primer usuario externo genera packets con su propio trabajo.
4. El spec público recibe su primer issue/PR de alguien que no somos nosotros.

### Riesgos y mitigaciones
| Riesgo | Mitigación |
|---|---|
| Plataformas subsumen (Anthropic/GitHub shippean session records firmados) | Vivir en el gap documentado (local + multi-engine + aprobación humana); velocidad: packet demoable en semanas, no spec en meses |
| Evidencia floja (intención sin resultado = ledger débil) | PostToolUse hook + diff pre/post turno son F1-F2, no opcionales |
| Sobre-prometer integridad | Honestidad en el spec: ledger local es **tamper-evident** (hash-chain), no tamper-proof; anclaje del head hash en git refs/notes como refuerzo barato |
| Privacidad (prompts contienen secretos/datos de cliente) | Pipeline de redacción + revisión humana ANTES de exportar (reusar la UX de approvals); niveles de detalle del packet |
| Spec-first trap (enamorarse del protocolo) | Regla: nada entra al spec que no esté implementado y usado por nosotros |

### Nombre: Testigo (decidido 2026-07-15)
El protocolo es el testigo presencial de la acción; "testigo firma, testigo declara" da el
vocabulario del producto. Check de colisión limpio (no existe software/protocolo "Testigo";
certigo/Testmo no confunden). Descartados por tomados: ProofFlow (×4: Hyperion-GPU + PyPI
`proofflow-mcp`, proofflow.online, proofflow.app, Huawei), ProofTrail (×2), IntentProof, Prova.
Pendiente para F5 (publicación): dominio (testigo.dev o similar) y handle de GitHub.
"Intent-to-proof" queda como nombre de la *categoría* en todo el copy.

## 3. Arquitectura v2 (endurecida)

### Unidad de correlación: el TURNO, agrupado en CASOS
- **Turn** = prompt → stop (los hooks ya marcan ambos bordes). Todo evento PreToolUse/PostToolUse
  se ata al turno abierto de su `termId`. Correlación honesta: por termId + ventana temporal —
  el spec lo declara (binding heurístico, no criptográfico, dentro de la sesión).
- **Case** (= `chain_id`) = hilo de intención: agrupa turnos de una o más sesiones. Nace de un
  ticket Jira (requisito), una nota, o el primer prompt; el usuario puede unir/partir casos.

### ProofEvent (ledger)
```
ProofEvent {
  seq, ts, case_id, turn_id, term_id, session_id,
  kind: prompt | approval_request | approval_decision | tool_use | tool_result
      | snapshot | turn_end | job_run | case_link | export,
  actor: { type: human|agent|scheduler, engine?, model? },
  payload,            // específico del kind
  prev_hash, hash     // hash-chain sobre JSON canónico (JCS)
}
```
- **Versión del formato de línea** (`schemaVersion`, primer miembro, cubierto por el hash):
  una línea sin el campo es formato 1 (todo lo escrito hasta v0.98); desde v0.99 las líneas
  nuevas llevan `"schemaVersion":2`, que es el mismo registro con el campo presente. `hash`
  sigue siendo el último miembro. Un ledger puede mezclar formatos y verifica igual, porque el
  recómputo es sobre los bytes crudos de cada línea. Una build no agrega líneas a un ledger
  que contiene un formato más nuevo que el suyo, ni lo trunca; `verify` informa desde qué
  `seq` empieza lo que no conoce. Fixtures: `src-tauri/fixtures/ledgers/`.
- Persistencia: JSONL append-only por proyecto en `~/.local/share/agent-console/proof/`,
  calcado de `activity_service.rs` (atomic, crash-safe) pero **sin trim** (retención = valor).
- Anclaje barato: head hash publicado como `refs/agent-console/proof-head` y como trailer en
  commits del agente.
- **Digests sin sal en los payloads** (qué cubre cada uno):
  - `approval_request.input.sha256` / `bytes` (sólo cuando el input supera 4 KB y queda como
    `{truncated, preview, sha256, bytes}`): SHA-256 y largo del JSON compacto del input **ya
    redactado** — cuerpos de archivo reemplazados por su digest y secretos enmascarados, la misma
    forma que el ledger habría guardado si entraba. Quien tiene el input real aplica las mismas
    reglas y hashea el resultado. No es el hash del input tal como lo mandó el hook.
  - `tool_result.commandSha256` (sólo con `commandTruncated`) y `tool_result.outputSha256`:
    SHA-256 del texto **sin redactar** (la línea de comando completa, la salida completa),
    calculado en el hook, que no tiene reglas de redacción. **Limitación conocida:** el digest no
    revela el texto, pero quien ya conoce todos los demás bytes puede probar candidatos contra él
    cuando el secreto es de baja entropía (un password corto, un PIN); un token aleatorio largo no
    queda expuesto. Lo mismo vale para el `sha256` de un cuerpo de archivo
    (`{sha256, bytes, redacted: "file body"}`). Queda como follow-up (digest con clave o sobre la
    forma redactada).

### Cambios concretos sobre lo existente
1. `hooks_service.rs::respond()` — dejar de borrar req/res de approvals; emitir
   `approval_request` + `approval_decision` (con reason) al ledger.
2. Nuevo `posttooluse-hook.cjs` (Claude Code y Codex soportan el mismo schema de hooks) —
   captura tool, exit/resultado truncado → `tool_result`.
3. `stop-hook.cjs` enriquecido — al cerrar turno: snapshot post-turno + lista de archivos
   cambiados vs snapshot pre-turno (git diff --name-status entre refs) → `turn_end`.
4. Jira: persistir `case_id ↔ ticket` al sembrar sesión desde un issue.
5. Scheduler: `RunRecord` a disco como `job_run` (hoy vive en memoria).

### Proof packet (export)
- Selección: un case (o rango de turnos) → **pipeline de redacción** (scan de secretos +
  revisión humana con la UX de approvals) → in-toto Statement con predicado propio →
  firma DSSE con clave ed25519 en keychain (misma infra que el token de Jira) → archivo
  `.proofpack` (zip: statement + evidencias referenciadas por hash).
- **Verificador standalone**: CLI mínimo + página HTML single-file que valida hash-chain +
  firma + integridad de evidencias. Sin agent-console. Es la pieza de confianza y de adquisición.
- **Export IETF (D3, 2026-10-14)**: el mismo ledger exportado como *Agent Audit Trail*
  (`draft-sharif-agent-audit-trail-12` desde 2026-12-23; nació contra la -08): un `.jsonl` por sesión, cada registro con los campos
  obligatorios del borrador, `prev_hash` = SHA-256 sobre JCS (RFC 8785) del registro anterior,
  génesis `lifecycle/session_start`, cierre `lifecycle/session_end` con `session_hash`,
  `sequence_number` sin huecos, `trust_level` L1 (identificado y registrado de forma
  independiente, no atestado criptográficamente). `action_detail` conserva `testigo_seq`,
  `testigo_hash` y el payload: las dos cadenas se referencian. El payload sale redactado
  (secretos con forma de token en cualquier texto, y el nombre de cuenta en rutas de home);
  el registro donde pasó lleva `redacted: true` y su `testigo_hash` sigue nombrando la línea
  original, que queda en la máquina. Se escribe junto a un
  `aat-verify.mjs` sin dependencias (`node aat-verify.mjs *.jsonl`) y un README con la tabla
  de mapeo; cualquier verificador del borrador (p. ej. `last-record`) también sirve. Código:
  `src-tauri/src/services/aat_export.rs`; entrada en Proof → "audit trail".
- **Presupuesto duro como evidencia (D5, 2026-10-14)**: cuando el costo que reporta el CLI cruza el
  tope de la sesión, la consola interrumpe el turno y registra `budget_reached` (actor `console`,
  dentro del turno abierto, con `spentUsd`/`capUsd`); la respuesta del humano en el Inbox
  (stop / summary / raise) queda como `budget_decision` (actor `human`, con `newCapUsd`). En el
  export IETF: `budget_reached` → escalation/escalated, `budget_decision` → decision
  (success, o denied si fue stop). Compuerta del estudio: ninguna sesión supera el tope sin pausa
  registrada en el ledger. El tope vive por máquina (budgetStore); la evidencia, en el ledger.
- **Revisor-agente (D10, 2026-10-14)**: `reviewer_service.rs`. Una identidad distinta del productor
  (el otro motor si está instalado; si no, la otra familia de modelo) lee el diff del turno
  (snapshots pre/post) y argumenta en contra ("adversarial verification"). Dos capas: reglas
  deterministas que el modelo no puede rebajar (test editado junto al código que cubre sin que el
  prompt lo pidiera → `block`; resumen que dice "tests pass" sin `check_run` **passed** → `high`;
  desde F1a (2026-10-23) un `check_run` solo es `passed` con exit 0 conocido — `empty` (exit 0 sin
  correr tests), `unknown` (sin exit code visible) e `interrupted` no cuentan; desde 2026-11-24 el
  exit code tiene que ser el del runner: si la línea termina con el status de otro comando
  (`cargo test | tail`, `cargo test || true`, `cargo test; echo done`) o puede terminar en 0 sin
  que el runner arranque (`false && cargo test; true`), el `check_run` es `unknown` y lleva
  `exitCodeOf: "line"` (`"runner"` cuando el código habla del runner: comandos unidos por `&&`,
  el runner al final de una lista, un pipeline bajo `set -o pipefail`). `set -e` no se acredita:
  el wrapper de un engine puede hacer que el shell lo ignore; desde F1b OpenCode
  también deja `tool_result` por tool call vía su plugin testigo, con `observedVia: "plugin"`; desde
  **F1c** el reviewer lee el evento `verification` en vez de su propia lista de frases) y el
  veredicto del modelo, que solo puede endurecer. Se registra `review_verdict` (actor
  `agent:reviewer:<engine>`, pinneado al turno y al case) y la respuesta humana
  `review_decision` (`accept` | `override` con razón). Entradas: botón "Review this turn" en la
  conversación, tool MCP `request_review`. **Compuerta del estudio**: el check de proof-on-PR
  (`.github/testigo/testigo-verify.mjs`) falla si el packet contiene un `review_verdict` block sin
  un `review_decision` override posterior para ese turno — el bloqueo no se levanta solo.
- **Contrato de verificación por turno (COMPETENCIA-2026-10 F1c, 2026-10-23)**: al cerrar cada
  turno la consola escribe un evento `verification` (actor `console`, mismo `turn_id`) computado
  SOLO desde las líneas presenciadas del turno — nunca del modelo. Reglas, en orden
  (`verification_rules.rs`): sin claim → `checked` (hubo checks) / `no_claim`; con claim y
  cobertura `turn_boundary` (turno superado sin ninguna línea de tool) → `unwitnessed`; algún
  `check_run` `failed` o `empty` → `claim_contradicted`; ningún `check_run` `passed` →
  `unverified_claim`; última edición después del último check passed → `stale_check`; si no →
  `verified`. Claims = frases ES/EN/PT ("all tests pass", "todos los tests pasan", "tudo verde"…)
  con guardas de negación/condicional en la misma oración ("no pude correr", "didn't run",
  "should pass"). Payload: `status, reason, coverage, commands, checks{passed,failed,empty,
  unknown,interrupted}, lastEditSeq, lastCheckSeq, claims[{phrase,lang,negated}], gates{kind:
  {command,status|not_run}}` (los gates del proyecto salen de `gate_discovery.rs`: package.json,
  Cargo.toml, pyproject, go.mod, Makefile). **Recomputable por terceros**: el mismo algoritmo vive
  en `.github/testigo/verification-rules.mjs` (el gate de proof-on-PR recomputa cada turno del
  packet y FALLA si el veredicto declarado no coincide o si es `claim_contradicted`; avisa en
  `unverified_claim`/`stale_check`) y embebido byte-idéntico en `testigo-verifier.html`;
  `fixtures/verification/cases.json` son los vectores compartidos que Rust y JS deben cumplir.
  Export IETF: `verification` → decision / success (verified, checked, no_claim) / failure
  (claim_contradicted) / partial (resto). UI: chip en el hilo e Inspector con sección
  "Verification" (veredicto, razón, gates que corrieron o no, claims).
- **La decisión sobre el veredicto (F1d, 2026-10-23)**: un turno `unverified_claim`,
  `stale_check` o `claim_contradicted` sin respuesta aparece en el Inbox como tarjeta
  (tier medio si contradicho, bajo si no; nunca bloquea). Respuestas: **Ask for evidence** tipea en
  el agente el gate que el proyecto nombra y no corrió (`evidencePrompt`, exige exit code) y registra
  `verification_decision {decision: evidence_requested}` — el veredicto del turno siguiente
  responde; **Request review** = `request_review` (la tarjeta del reviewer toma el relevo);
  **Accept as is** registra `verification_decision {decision: accept, reason}` (razón obligatoria
  si contradicho) — el gate de proof-on-PR y el verifier HTML degradan entonces el fail de
  `claim_contradicted` a aviso "accepted by a human", como el override del reviewer. Export IETF:
  accept → decision/success, evidence_requested → decision/escalated. Tool MCP
  `verification_status(session, turn?)` para que el propio agente consulte su veredicto antes de
  declarar el trabajo hecho. Métrica de hábito en la cabecera de Proof: `verified N/M` claims de
  los últimos 7 días (+ contradichos).
- **Quién cortó el turno (2026-12-11)**: un `turn_end` con `interrupted: true` lleva `interruptedBy`
  (`user` | `session` | `system`) cuando el engine lo dice — Claude ≥ 2.1.335 por su hook `Interrupt`;
  Codex no lo dice y el campo falta. Cualquier otro valor se descarta antes de llegar al ledger.
  Es lo que dice el engine, no algo que la consola presenció: `user` cubre también un pedido de corte
  sin remitente y el Esc que la propia consola escribe en la terminal (tope de presupuesto,
  aprobación forjada), que quedan en sus propios eventos.
- **Coste y cuota por turno (COMPETENCIA-2026-10 F2, 2026-10-23)**: cada `turn_end` lleva `usage`
  con los números del propio engine, nunca estimados por la consola: Claude desde el status line
  (`costUsd` acumulado de la sesión, `costDeltaUsd` del turno, tokens, `quota{fiveHourPct,
  sevenDayPct, spendPct, *ResetsAt}` de claude.ai Pro/Max), Codex desde el rollout (tokens
  acumulados y del turno; Codex no reporta dólares), OpenCode desde el plugin (suma de `cost` y
  `tokens` de los mensajes del asistente del turno, `model`). Sin señal → sin `usage`. En el AAT
  viaja aplanado en `action_detail`. UI: chip "$x this turn" en el detalle del turno, chip
  "$X · 7d" en la cabecera de Proof (por engine al hover; turnos sin dólares contados aparte),
  `quota N%` en la status bar (ámbar ≥50 %, rojo ≥80 %), y el costo del ledger alimenta el mismo
  store que vigila el presupuesto, así el tope también pausa sesiones de OpenCode. **Pausa dura**:
  con el presupuesto cruzado el composer queda deshabilitado hasta que la tarjeta registre
  `budget_decision`.
- **Trust de workspace (COMPETENCIA-2026-10 F4, 2026-10-23)**: antes de auto-lanzar un agente en una
  carpeta, la consola lista y hashea lo que esa carpeta inyecta en los agentes — hooks (`.claude/
  settings*.json` con `hooks`, `statusLine`, `apiKeyHelper` u otro comando auxiliar, `.claude/hooks/`,
  `.codex/hooks.json`, `[hooks]` o `notify` de `.codex/config.toml`),
  comando de setup (`.claude/worktree-setup.json`), plugins (`.opencode/plugins/`), MCP (`.mcp.json`,
  `opencode.json(c)`, `mcp_servers` de Codex), rules (`.codex/rules/*.rules`, y `.claude/settings*.json`
  sin comandos: `permissions` y `env` también cambian lo confiado), skills
  (`.claude/skills/*/SKILL.md`), instrucciones (`CLAUDE.md`, `AGENTS.md`, `.claude/agents/`,
  `.claude/commands/`) — y pide la palabra del humano
  en el Inbox (tier alto si hay archivos que ejecutan, medio si sólo instrucciones). Ambas respuestas
  se registran como `trust_decision {decision, digest, surface}` (actor `human`, `unbound`); el digest
  cambia → vuelve a preguntar (`changed`). Sin "trusted" el terminal no tipea el comando del agente:
  espera la decisión (o, si fue "declined", deja el lanzamiento en manos del humano). Los lanzamientos
  sin terminal (salas, fan-out, revisor, scheduler, advisor, learning, asistente, harness lab) piden lo
  mismo desde el backend: sin "trusted" sobre la carpeta del proyecto tal como está ahora no arrancan y
  devuelven el motivo (`trust_service::launch_permit`; cada adaptador vuelve a preguntar justo antes de
  arrancar un proceso, así que un fan-out o un experimento largo se cortan si la carpeta cambia). El
  rechazo no es un evento nuevo: un job del scheduler lo deja como `job_run` con error y el asistente
  como `assistant_turn` fallido; el resto no escribe nada porque nada corrió. Export IETF:
  decision / success (trusted) / denied (declined), fase pre_execution. Código: `trust_service.rs`,
  `commands/trust.rs`, `trustStore.ts`, `TrustDecision.tsx`, sección "workspace trust" en Permissions.
- **El historial sigue al repo, no a la ruta (V1 F2b, 2026-11-19)**: `projects-index.json` guarda, por
  proyecto, el nombre de archivo de su historial, la ruta donde vive y la huella del repo (commit raíz
  + `origin` sin credenciales). Un repo que aparece en una ruta nueva mientras la anterior ya no existe
  conserva su ledger; la consola lo decide sola y lo registra como `history_adopted {mode: "moved",
  from, to, policy}` (actor `console`, `unbound`) antes del siguiente evento. Lo que no se puede probar
  (carpeta sin git, repo movido antes de existir el índice) lo decide el humano con la acción
  `project.adopt_history`: `history_adopted {mode: "manual", from, to, leftBehindEvents, decidedAt}`
  (actor `human`). La adopción y el registro que debe se guardan juntos en el índice: si el ledger no
  puede escribirlo en el momento (testigo apagado para el proyecto, archivo sin escritura), queda
  pendiente y se escribe antes del siguiente evento, una sola vez; `decidedAt` es cuándo decidió la
  persona. Una ruta que ya no existe y cuyo nombre pasó a otro proyecto (la ruta vieja de un repo
  movido) tiene un nombre de archivo estable derivado de la ruta, sin entrar al índice. Nunca se mueve ni se borra un archivo: el historial que la carpeta tenía queda en disco y
  puede volver a adoptarse. Las carpetas vinculadas no siguen al repo (son una autorización). Export
  IETF: decision / success, fase pre_execution. Código: `project_index.rs`, `commands/project.rs`,
  `AdoptHistoryDialog.tsx`.
- **Los jobs del scheduler siguen al proyecto (V1 F2c, 2026-12-11)**: `scheduler.json` guarda los jobs
  por ruta. Cuando el historial de un proyecto pasó a vivir en otra carpeta y la ruta vieja ya no
  existe (repo movido que la consola siguió, o historial que una persona adoptó), sus jobs pasan a la
  carpeta nueva con su estado; si un id ya existe allí, el que llega recibe un id nuevo y no se pierde
  ninguno. Si la ruta vieja figura en más de un proyecto, no se mueve nada. La consola lo decide sola
  y lo registra en el ledger de la carpeta nueva como `jobs_moved {from, to, jobs, count, movedAt,
  policy}` (actor `console`, `unbound`). El registro queda pendiente en `scheduler.json` (`owed_moves`,
  en la misma escritura que el movimiento) hasta estar en disco: con el testigo apagado o el ledger
  sin escritura se reintenta en cada tick. Si el proyecto volvió a moverse antes de registrarse, el
  registro se escribe en el ledger de la carpeta donde vive ahora, con el `from` y `to` originales; si
  no se sabe dónde vive, sigue pendiente (nunca va a un ledger sin proyecto). Una sola pasada de
  registro a la vez, así el tick y un listado no lo escriben dos veces. No abre ningún camino nuevo de lanzamiento: cada corrida
  sigue pidiendo `launch_permit` sobre la carpeta donde corre, y la confianza es por carpeta. Export
  IETF: decision / success, fase pre_execution. Código: `scheduler_service.rs`
  (`follow_moved`, `record_owed_moves`), `project_index::moved_to`.
- **Política de aprobaciones como código (COMPETENCIA-2026-10 F6, 2026-10-23)**: un archivo versionado
  en el repo, `.agent-console/policy.json` (`{version:1, rules:[{effect: allow|ask|block, tool: shell|
  edit|read|fetch|mcp, pattern}]}`), compilado a lo que cada engine aplica — Claude `permissions.
  {allow,ask,deny}` en `.claude/settings.json` (`Bash(prefijo:*)`, `Edit/Write/MultiEdit(glob)`,
  `Read(glob)`, `WebFetch(domain:x)`, `mcp__server`), Codex `prefix_rule(pattern=[tokens],
  decision=allow|prompt|forbidden)` en `.codex/rules/agent-console.rules` (sólo shell: execpolicy no
  tiene reglas por path), OpenCode `permission.{bash,edit,read,webfetch}.{patrón: allow|ask|deny}` en
  `opencode.json`. Al aplicar se registra `policy_set {hash, summary}` (hash = sha256 del JSON
  canónico) y desde entonces cada `approval_decision` lleva `policyHash`: el packet dice qué política
  estaba viva cuando se decidió. Lo que un engine no puede expresar queda listado como `skipped`, no se
  inventa. Export IETF: `policy_set` → decision / success / pre_execution.
- **PR ↔ ledger (COMPETENCIA-2026-10 F7, 2026-10-23)**: proof-on-PR (P2) ya publicaba el packet en el
  PR; F7 cierra el camino inverso. `pr_service.rs` lee el PR del branch con el `gh` del usuario
  (`gh pr view --json …` + `gh api pulls/{n}/comments`; sin token ni bot propios) y camina los
  commits de `origin/<base>..HEAD` contra el ledger: cada commit → su `commit` (caso, turno, sesión,
  actor) → el último `verification` de ese turno (o `accepted` si hubo `verification_decision
  {accept}`); un commit que el ledger nunca vio es `unbound`, un turno sin veredicto `unverified`.
  `allVerified` sólo si todos los commits están ligados y verdes/aceptados. Eventos: `pr_link`
  (actor `console`, la primera vez que se ve un par PR+headSha: número, url, refs, ci, commits con
  turno/sesión/veredicto), `pr_autofix` (actor `human`: ids de los comentarios tipeados al agente —
  review-first, el humano envía; nunca un bot contesta el PR) y `pr_decision` (actor `human`:
  `decision merge|merge_when_green`, `gate verified|human`, `reason` obligatoria si `human`, resumen
  de la evidencia). El merge corre `gh pr merge --merge` (con `--auto` si CI aún no está verde) sólo
  DESPUÉS de registrar la decisión. UI: tarjeta "Pull request" en el Inbox cuando CI está en rojo,
  hay comentarios no entregados para ese head, o está verde y abierto (merge es una palabra, no un
  reflejo) — chips `CI red|running|green`, `verified N/M`, qué sostiene la compuerta, Auto-fix / Merge
  o "Merge needs your word" (razón ≥ 8 chars); chip `#N · CI …` en la fila de la sesión que produjo
  el branch. Export IETF: `pr_link` → lifecycle/success, `pr_autofix` → decision/success,
  `pr_decision` → decision / success (gate verified) / escalated (gate human). Código: `pr_service.rs`,
  `commands/pr.rs`, `prStore.ts`, `lib/prInbox.ts`, `PrDecision.tsx`; fixtures reales de gh 2.46 en
  `src-tauri/fixtures/pr/`.
- **Decisiones desde un dispositivo emparejado (COMPETENCIA-2026-10 F8, 2026-10-23)**: la rama
  `feat/secure-pairing` (jun-2026, Noise XXpsk3/KK vía `snow`, QR de un solo uso, dispositivos
  fijados con scope, listener loopback) entra a main con la capa de voz **reemplazada** por un
  protocolo de decisiones (`docs/pairing-protocol.md` v2): el dispositivo pide `pending` y recibe
  `RemoteDecision` (tool, resumen acotado, sesión, tier calculado en el escritorio, `remoteAllow`,
  evidencia = último `verification` y último `check_run` de esa sesión) y responde `decide`. La
  compuerta vive en `remote_decisions::gate`: un tier alto (`rm -rf`, `git push`, `sudo`, curl|sh…)
  nunca se aprueba desde un dispositivo — `deny` siempre, `allow` sólo bajo/medio — y `readOnly`
  sólo mira; el escritorio relee el request como está AHORA, no el tier que el dispositivo muestra.
  Cada respuesta remota es un `approval_decision` normal (actor `human`) con `via.remote
  = {deviceId, label}`, contesta al hook y saca la tarjeta del Inbox (`approval://resolved`, toast con
  el nombre del dispositivo). Actos del humano al ledger (`unbound`): `remote_device {action:
  paired|scope|revoked}` y `remote_listener {action: start|stop, bind: loopback|lan, addr}` —
  loopback por defecto, LAN sólo con confirmación tipeada en Trust → Remote devices y ligando LA
  dirección LAN descubierta (nunca 0.0.0.0); cambiar de bind registra stop + start. Identidad del
  escritorio en el keystore del SO (`keyring`), cargada al primer uso (nunca al arrancar) con un
  marcador `device-identity.pub` que impide acuñar otra identidad si el keystore está bloqueado
  (la UI muestra `keystore unavailable`); archivo 0600 sólo si nunca hubo identidad en keystore.
  La respuesta `decisions` va de más nueva a más vieja con tope 40 y flag `truncated`; el puente lee
  ledger y sesiones una vez por root.
  Export IETF: `remote_device`/`remote_listener` → decision / success / pre_execution. Cliente de
  referencia `phone-sim` (pair / pending / decide sobre TCP real); test E2E sobre loopback real:
  pair → aprobar → pending → allow bajo (registrado con razón) → allow alto RECHAZADO → deny alto →
  readOnly no decide. La app del dispositivo vive en otro repo; voz diferida hasta segundo factor.
- **Revisión cruzada y fan-out (COMPETENCIA-2026-10 F9, 2026-10-24)**: (1) la regla "el revisor nunca es
  el productor" vive en un solo lugar, `reviewer_service::distinct_identity`: otro engine, o el mismo
  engine en otra familia de modelo (Claude opus/sonnet/haiku/fable; OpenCode otro id); Codex con otro
  effort es el mismo modelo y se rechaza; un modelo desconocido no es demostrablemente distinto.
  `review_with_runner` la aplica siempre — elija la consola (`pick_reviewer`) o el humano ("review by"
  en la tarjeta de verificación: `review_turn(reviewer_engine, reviewer_model)`), y
  `validate_job_config` la exige en rooms en job mode con revisión (el reviewer no puede ser ninguno
  de los implementadores, ni el organizador cuando produce solo). (2) Fan-out (`fanout_service.rs`):
  N participantes, el mismo prompt, cada uno solo en su worktree `fanout/<id>/<pid>` con AcceptEdits,
  un turno en paralelo; al terminar la consola compara sin rankear: diff contra la base (archivos,
  +/−), comandos y checks con exit code cuando el engine lo reporta (Codex/OpenCode; Claude = `?`),
  y el veredicto F1c sobre sus palabras (`facts_from_activity` → `verification_rules::verdict`,
  mismas reglas que un turno). `fanout_result` (console) al cerrar la comparación; el humano aplica
  uno (`merge_back --no-ff` a la base; worktrees fuera, ramas quedan) o descarta todo →
  `fanout_decision` (human). Export IETF: result → lifecycle, decision → decision. UI: toggle "Fan
  out" en Room (sólo con edición), tabla de comparación con apply/discard. Tests: tabla de identidades,
  config de job, facts por engine, fan-out real sobre un repo git temporal con runner scripted (dos
  gemelos → verified vs claim_contradicted → apply mergea y limpia), spec Playwright de la tabla.
- **Salas en el ledger (ORQUESTADOR paso 2, 2026-12-07)**: una sala no dejaba línea propia; ahora es
  un caso (`case_id = room:<id>`, sin turno ni terminal) escrito por `TestigoService::on_room`.
  `room_started` (human): el humano abrió la sala — equipo (id, nombre, engine, modelo, roles), modo,
  job mode, revisión, límites de turnos y tokens; el problema va recortado a 200 caracteres y pasa
  por `redact_secrets`. Un follow-up aprobado (`create_task`) deja su `room_started` con
  `originRoomId`. `agent_action` (actor `agent:<participante>`): cada llamada del conector que actúa
  (`delegate_task`, `send_message`, `create_task`, `ask_user`, `submit_review`), aceptada o rechazada
  (`ok`, `error`), con un resumen recortado y redactado; las de sólo lectura (`list_participants`,
  `task_status`) no dejan línea. `room_answer` (human): la respuesta a un `ask_user`. `room_closed`:
  `how` = stopped | discarded | closed | landed (human) o completed (console, cuando el job llega solo
  a su fin). Export IETF: started/answer → decision; closed → decision si lo cerró el humano,
  lifecycle si terminó solo; agent_action como siempre (tool_call, denied si `ok: false`). Sin cambio
  de esquema: son kinds nuevos sobre la misma línea. `roundtable_stop` deja de ser un comando
  síncrono (ahora escribe en disco). Tests: payload de apertura, resumen del conector, mapeo.
- **El organizador crea agentes (ORQUESTADOR paso 3, 2026-12-07)**: `RoundtableConfig.max_agents`
  (0 = equipo fijo, tope duro 8) es la política que fija el humano al abrir un job y viaja en
  `room_started` (`maxAgents`). El organizador llama `spawn_agent(role, name?, like?)` por el conector;
  `roundtable_service::plan_spawn` decide: sólo en job, sólo el organizador, sólo hasta el tope, rol de
  lista cerrada (nunca otro organizer), engine y modelo copiados de un participante que configuró el
  humano (`like`, por defecto el organizador — ningún string de modelo que venga del agente llega a
  un argv), nombre saneado y recortado, y el equipo resultante vuelve a pasar `validate_job_config`
  (el reviewer nunca es la identidad del productor). Aceptado → `agent_spawned` (actor `console`: la
  consola lo creó en nombre del humano) con `requestedBy`, el participante, `agents` y
  `policy: { maxAgents, setBy: "human" }`. Rechazado → `agent_action` con `ok: false` y el motivo;
  nada se reintenta: el mensaje le dice al agente que delegue o use `ask_user`. Un follow-up hereda el
  equipo pero no el tope. Export IETF: agent_spawned → decision / pre_execution.
- **Fallback por presupuesto o cuota a OpenCode (COMPETENCIA-2026-10 F10, 2026-10-25)**: la tarjeta de
  presupuesto (`budget_reached`) y una tarjeta nueva de cuota (último turno cerrado por StopFailure
  `rate_limit`, sin handoff posterior) ofrecen "Continue in OpenCode": el catálogo vivo de OpenCode
  (`opencode models`) se ordena open-weight primero (local ollama/lmstudio, luego openrouter/groq/…,
  luego nombres llama/qwen/deepseek/mistral/gemma/gpt-oss) y la elegida abre una sesión nueva de
  OpenCode en la misma carpeta (o worktree) sembrada con el handoff — por qué paró el anterior, el
  prompt del turno, los archivos tocados, sus últimas palabras y el veredicto F1c de la consola —
  tipeado sin enviar (review-first). Se registra `model_switch {reason: budget|quota, from, to,
  toEngine: opencode, toTermId, handoff:{prompt, files, verification, summary}}` (actor `human`,
  dentro del turno abierto de la sesión que paró; el export ya lee `payload.to`) y, en el caso del
  presupuesto, `budget_decision {decision: switch}` antes de interrumpir la sesión original. Sin
  OpenCode instalado o sin modelos configurados la tarjeta lo dice y no ofrece nada. Código:
  `lib/handoff.ts` (sugerencia, prompt, payload, `quotaOuts`), `HandoffAction.tsx`, `QuotaDecision.tsx`,
  `testigo_handoff`.
- **AAT al día con la -12 (2026-12-23)**: el export declara `draft-sharif-agent-audit-trail-12`
  (2026-12-11). Campos y cadena no cambian; cambian tres reglas. (1) Números, sección 6.1: un registro
  solo lleva enteros dentro de ±(2^53 − 1); un decimal del ledger (`spentUsd`, `capUsd`, `newCapUsd`,
  `costUsd`) sale como string con los mismos dígitos y el registro lleva `numbers_as_strings: true`;
  el ledger no cambia. Los dos verificadores (`verify_file` y `aat-verify.mjs`) rechazan un registro
  con otro número en vez de adivinar cómo canonicalizarlo, así que un export anterior con costos
  decimales se revisa con el `aat-verify.mjs` que vino con él. (2) Cierre, sección 8.3: el registro
  de cierre sale **sin firma ni ancla**, y el README del export ahora lo dice: `record_count` y
  `duration_ms` son un resumen, no evidencia. `aat-verify.mjs` lo imprime como nota en cada cadena
  cerrada. (3) Completitud: `verify_file` nunca leyó `record_count`; `aat-verify.mjs` sigue marcando
  un `record_count` que no coincide, pero uno que coincide no dice que la sesión esté completa.
  Pendiente, decisión del dueño: firmar el cierre con la clave de `identity_service` (la -12 pide
  `sig_alg` ES256, ML-DSA-65 o Ed25519 y `signer_kid` = huella RFC 7638). Sin leer en detalle: las
  revisiones -09 a -11 y la sección 8.5 (declaraciones de completitud), que la consola no emite.
- **AAT alineado + compliance pack (COMPETENCIA-2026-10 F11, 2026-10-25)**: verificado en el
  datatracker que `draft-sharif-agent-audit-trail-08` (2026-10-13, Standards Track intended, stream
  individual) es la revisión vigente — el "-06 Standards Track" del informe era viejo; el código ya
  estaba alineado y la tabla de mapeo cubre `verification`, `verification_decision`, `policy_set`,
  `trust_decision`, `agent_identity`, el actor `sponsor` de `approval_decision`, PR, fan-out, remoto y
  `model_switch` con razón. **Compliance pack** (`compliance.rs`, `testigo_compliance_pack`, Proof →
  "compliance pack" por caso o ledger completo): un zip reproducible bajo `<dest>/compliance/` con
  `aat/<case>/` (export AAT + `aat-verify.mjs` + `verify-report.json` — la compuerta: si una cadena no
  verifica, el pack no se escribe), `policy/policy.json` + `policy/policy.sha256` (la política vigente;
  el mismo hash que llevan las `approval_decision`), `verification-weekly.json/.csv` (último veredicto
  por turno, por semana lunes-UTC, más los aceptados por humano), `README.md` y `manifest.json`
  (formato, draft, versión, último seq/ts del ledger, policyHash, SHA-256 de cada archivo).
  Reproducible: sólo tiempos del ledger, ids de registro derivados de digests, mtime fijo y entradas
  ordenadas — mismo ledger, misma política, misma versión de la consola y misma ruta del proyecto
  → mismos bytes; versión y ruta van en el manifest para que un digest distinto se explique (test: dos
  packs idénticos; el verifier Node pasa sobre las
  cadenas extraídas).
- **Identidad y perímetro por agente (D14, 2026-10-14)**: `identity_service.rs`. Cada agente tiene
  `agent_id` propio (`urn:agent-console:agent:<uuid>` para sesiones, acuñado al crearlas y
  persistido; `…:reviewer:<engine>` y `…:mcp:<caller>` estables) con un *Agent Card* a la A2A
  (principal explícito = el humano local, `runsIn` local|worktree|microvm|cloud, `allowedHosts`,
  presupuesto). Las tarjetas de sesión se firman con la misma clave ed25519 del keychain que firma
  los packets (mismo `keyId`); todas se registran una vez por proyecto como `agent_identity` bajo
  `agent:<agent_id>`. Perímetro: la compuerta de aprobaciones (la única que la consola controla)
  marca como tier alto "Outside the session perimeter" todo request que alcance un host fuera de
  los `allowedHosts` declarados (URLs en Bash, WebFetch, ssh/scp/rsync); sin perímetro declarado
  nada cambia. El PTY recibe `AGENT_CONSOLE_AGENT_ID` y `AGENT_CONSOLE_ALLOWED_HOSTS`. Compuerta
  del estudio: sub-agentes y revisores no heredan la identidad del humano — el ledger los nombra
  siempre como `agent:…` (test de actores). microVM/nube existen en el enum pero no se asignan aún.
- **Sponsor por producto (D11, 2026-10-14)**: `sponsor_service.rs` + `sponsorStore`. Por proyecto:
  objetivo, dueño, presupuesto semanal, umbral de riesgo (low|medium|high) y el interruptor de
  auto-aprobación. Cada cambio queda como `sponsor_set`; cada decisión que toma la política queda
  como `approval_decision` con actor `sponsor` y `policy: sponsor:<owner>:<umbral>` — nunca como el
  humano. La política solo aprueba (nunca deniega) requests cuyo tier (reglas de `lib/decisions`,
  incl. el perímetro de D14) está dentro del umbral y mientras el gasto semanal (costo que reportan
  las sesiones creadas en los últimos 7 días) no alcance el presupuesto; al alcanzarlo se pausa sola.
  UI: barra Sponsor arriba del kanban de Jobs; chip "sponsor ≤ low" en el Inbox. Compuerta del
  estudio: "el humano solo decide lo que cruza el umbral" (spec en agent.spec). NO hecho: feedback de
  CI al agente responsable (no hay watcher de CI en la consola), gasto de corridas headless.
- **Automejora del harness (D12, 2026-10-15)**: `harness_lab.rs`, forma autoresearch con las
  compuertas del estudio. G1: la métrica (`heldout_pass_rate`) se declara antes y la calcula la
  consola, no el agente. G2: las tareas held-out (prompt + check de shell) viven en el data dir de la
  consola, nunca en el repo ni en el prompt; cada experimento corre una ventana rotativa de 3. G3:
  presupuesto fijo (minutos de silencio + tokens máximos; el exceso revierte y queda registrado).
  G4: cada experimento es un worktree aislado + rama `harness/<id>`; el agente edita solo la lista
  editable (CLAUDE.md, AGENTS.md, .claude/skills|agents|hooks) y un diff posterior rechaza cualquier
  otro toque (el evaluador queda fuera por construcción); la línea base se mide con el harness
  intacto; si el score sube, se commitea con trailers `Harness-Experiment`/`Harness-Parent`, se
  pushea y se ofrece el PR — la consola nunca mergea. Ledger: `experiment_started`/`experiment_result`
  (actor `console`, case `harness-lab`). Nocturno: acción `harnessExperiment` del Scheduler. UI en
  Learning → "harness lab" (editables, foco, presupuesto, tareas ocultas, experimentos con linaje y
  PR, contador "sin tocar el evaluador"). Compuerta del estudio ("30 noches sin editar el
  evaluador"): el contador `clean_runs` lo mide. NO hecho: linaje visual en Proof, métricas
  secundarias desde el ledger (tasa de denegación, bloqueos del revisor), revisor sobre el PR del
  experimento (D10 encaja natural).

### Qué NO hace (guardrails de scope)
- No orquesta trabajo (no es workflow engine), no bloquea ejecución (captura, no gatekeeping —
  el gatekeeping ya existe: son los approvals), no sube nada a ningún servidor (local-first;
  compartir = exportar packet explícitamente).

## 4. Plan por fases (reordenado para momentum)

- **F1 — Ledger + turnos** ✅ (2026-07-15): `testigo_service.rs` hash-encadenado (torn-tail
  self-healing, verify, input acotado); approvals persistidas (request en watcher, decision en
  `approval_respond`); turnos prompt→stop por termId; case_id con rebind desde el ledger;
  vínculo Jira en `startSessionForIssue` (`testigo_link_case`). Comandos: `testigo_list`,
  `testigo_verify`, `testigo_link_case`. *Demo: timeline crudo de un case en JSON.*
- **F2 — Resultado** ✅ (2026-07-15): `posttooluse-hook.cjs` (observer auto-instalado, excerpt
  acotado 1KB) → eventos `tool_result` atados al turno; turn_end enriquecido con snapshot
  post-turno + `git diff --name-status` pre→post (cap 500 archivos, `filesTruncated` explícito);
  runs del scheduler al ledger como `job_run` bajo case `job:<id>`. stop-hook ahora pasa cwd
  (fallback para worktrees si se pierde el estado del turno).
  *Demo: un turno cuenta qué cambió.*
- **F3 — Packet + verificador** ✅ (2026-07-15, la insignia): `testigo_export.rs` — in-toto
  Statement v1 (predicado `https://github.com/cyl-castillo/testigo/attestation/v0.1`) firmado como DSSE ed25519
  (clave en keychain, keyid = sha256 del pubkey); case export con poda tipo Merkle (eventos
  fuera del case = stubs seq/hashes → linkage verifica entero); redacción conservadora de
  secretos (token-shaped patterns; evento redactado conserva hashes = linkage sí, contenido no,
  declarado); rechaza exportar cadena rota. `testigo-verifier.html` standalone (WebCrypto, cero
  deps, cero red) escrito junto a cada packet. Panel "Proof" mínimo (verify badge + cases +
  export). ⚠️ Commit trailers movidos a F4 (requieren noción de "case activo" por sesión que
  el tab de F4 introduce). Incluye hardening de approvals descubierto en la prueba GUI: la cola
  del modal ahora re-sincroniza desde disco (`approvals_pending`, attach + window focus) — un
  evento perdido ya no es un approval invisible + stall de 90s, los `.req.json` son la verdad.
- **F4 — UI "Proof" timeline + trailers** ✅ (2026-07-15): timeline por case en ProofPanel
  (click en case → turnos cronológicos: prompt, aprobaciones con razón, tool calls, archivos
  cambiados; export del case desde la vista); commit trailers `Testigo-Case:` en `git_commit` —
  atribución **por evidencia del ledger** (el turn_end más reciente ≤24h cuyo filesChanged
  intersecta los staged), nunca por sesión activa; best-effort, no bloquea el commit.
- **F5 — Spec público** ✅ (2026-07-15): **https://github.com/cyl-castillo/testigo** — SPEC.md
  v0.1 (ledger, hash chain, turnos/cases, packet DSSE, algoritmo de verificación, security
  considerations honestas, mapping EU AI Act art. 12/14), JSON Schema del predicado, verificador
  standalone, ejemplo sintético auto-verificado (con redacted + stub), MIT.
  Pendientes de F5: ⏳ **dominio testigo.dev** (el predicado ya usa esa URI — no necesita
  resolver para ser identificador válido, pero conviene poseerlo antes de difundir) y
  ⏳ **caso de estudio Fixy** (primer deploy de Fixy trabajado vía console → packet real como
  ejemplo canónico).

- **F6 — Revisión de redacción pre-firma** ✅ (2026-07-15): el export pasa a dos fases —
  `testigo_export_preview` muestra TODO lo que el packet contendría (post redacción automática)
  y el humano marca eventos para redacción manual ANTES de firmar; la redacción manual reemplaza
  el payload conservando seq/prevHash/hash (linkage verificable según el protocolo). Nació del
  caso real: el packet del deploy de Fixy traía la IP de prod y la ruta de la clave SSH — cosas
  que la redacción por patrones correctamente no toca y que solo un humano puede juzgar.

## 5. Roadmap v0.2 del protocolo

- **V2-A — Anclaje git del ledger** ✅ (2026-07-16): tras cada cierre de turno (y job_run), el
  head del ledger se ancla como blob en `refs/agent-console/testigo-head` del checkout
  (`anchor_head`, best-effort, no-op fuera de git); los commits del console llevan
  `Testigo-Head: <seq>:<hash>` junto al `Testigo-Case:`. Reescribir el ledger pasa a exigir
  reescribir refs y commits pusheados. Spec §1.6 (aditivo, sin bump de predicado — a0b1eb0).
- **V2-A.1 — Policy por proyecto** ✅ (2026-07-16): `TestigoSettings { witness, repo_marks }`
  persistido en testigo-settings.json (atómico + .bak), toggles en el tab Proof. **Defaults:
  witness ON (el ledger es local, fuera del repo) y repo_marks OFF** — trailers y anchor ref
  son opt-in por proyecto: en repos compartidos la marca es decisión del dueño. El gate de
  witness vive en `record()` (un solo punto cubre todos los kinds); las lecturas de evidencia
  pasada no se tocan. Spec actualizado (anchoring = MAY + opt-in, 1956214).
- **V2-B — Timestamps RFC 3161** ✅ (2026-07-16): el export opcionalmente pide un timestamp
  token a una TSA sobre sha256 de la firma DSSE (construcción signature-time-stamp de CAdES)
  → prueba de existencia en el tiempo. **Corrección al plan original**: el token va a nivel
  packet (campo `timestamp` junto a `publicKey`), NO en el predicado — el predicado se firma
  antes de que exista la firma, así que un token sobre la firma no puede vivir dentro; y al
  ser aditivo fuera del envelope, no hay bump de predicado (v0.1 sigue; quitarlo no rompe la
  firma, solo pierde la prueba temporal). Spec §2.5. Implementación: `testigo_timestamp.rs`
  (TimeStampReq DER a mano — golden test vs openssl —, POST a la TSA en thread dedicado,
  chequeo estructural mínimo del grant: status 0/1 + digest ecoado), opt-in por proyecto
  (`timestampTsa` en TestigoSettings, default freetsa.org en el toggle del tab Proof), TSA
  caída = export falla (nunca packet silenciosamente sin lo pedido). El verificador declara
  el token (imprint ✓, genTime escaneado) y entrega el .tsr + comandos `openssl ts -verify`
  — sin fingir verificación CMS en el browser. E2E real contra freetsa en test `#[ignore]`.
- **U3c-1 — Modo vigente en el prompt (aditivo)** 2026-12-01: el evento `prompt` lleva
  `payload.permissionMode` cuando el engine lo informa en su hook `UserPromptSubmit`
  (`permission_mode`). Es lo que el engine DICE, no algo que la consola fije ni haga cumplir.
  Claude informa el modo real (`default`, `acceptEdits`, `plan`, `auto`…; fixtures reales de
  2.1.333). Codex 0.172 solo emite `default` o `bypassPermissions`: no distingue su modo Plan
  ni sus perfiles de permisos. OpenCode no lo informa y el campo queda ausente. Solo se acepta
  una palabra de letras ASCII (≤ 32); cualquier otra cosa se descarta. Sin bump de formato.
- **U6a — El PR se crea desde la consola (`pr_created`, aditivo)** 2026-12-04: cuando el
  humano crea el pull request desde Changes (título y descripción propuestos, editados y
  enviados por él con un clic), queda un evento `pr_created` (actor `human`): `number`, `url`,
  `headRef`, `baseRef`, `headSha`, `draft`, `title` (redactado) y los conteos de `evidence`
  de la rama. Se escribe DESPUÉS de que `gh pr create` confirma: si gh lo rechaza no queda
  ninguna línea diciendo que existe un PR. El `pr_link` de siempre (actor `console`) aparece
  aparte, la primera vez que `pr_status` ve el PR. La descripción no se guarda en el ledger:
  vive en GitHub. El PR se crea con el `gh` y el login del usuario; el cuerpo va por stdin.
  No depende del engine. Export AAT: `decision` / `post_execution` / `success`. Sin bump de
  formato.
- **U5a — La revisión vuelve al agente (`review_comment`, aditivo)** 2026-12-03: cuando el
  humano comenta líneas del diff en Changes y envía la revisión, queda UN evento
  `review_comment` por lote (actor `human`): `count`, `comments` (cada uno con `path`
  relativo al repo, `line`, `side` — `new`, u `old` para una línea eliminada — y `text`),
  `truncated` y `deliveredAs: "prompt"`. Los comentarios viajan al agente como un solo prompt
  tipeado por el PTY (por la cola de prompts); ese texto lo registra además el evento `prompt`
  cuando dispara el hook del engine. Esta línea es la que dice que ese prompt fue una revisión
  y de qué líneas. El texto pasa por la redacción de secretos y se acota (2000 caracteres por
  comentario, 50 comentarios por lote); la ruta es un dato, nunca un nombre de archivo que se
  abra. Se registra al enviar, antes de que el prompt salga: si el humano después quita el
  prompt de la cola, la línea queda (dice que se envió a la cola, no que el agente lo leyó).
  Los tres engines: es texto a la sesión. Export AAT: `decision` / `post_execution` /
  `success`. Sin bump de formato.
- **U4a — El plan es una decisión (`plan_decision`, aditivo)** 2026-12-03: cuando el agente
  presenta un plan, la respuesta del humano queda como evento `plan_decision` (actor `human`),
  ligado por `approvalId` al `approval_request` que trae el plan. `decision` es `approved`,
  `rejected` o `changes_requested`; `where` dice dónde se decidió. La consola puede rechazar
  un plan (`where: console`) pero NO aprobarlo: Claude 2.1.334 ignora el `allow` de un hook
  para `ExitPlanMode` y pregunta en su propio diálogo, donde además se elige el modo
  siguiente. Por eso la aprobación se registra cuando el engine la informa (`PostToolUse` de
  `ExitPlanMode`): `where: terminal`, `observed: engine_report` (la consola vio el informe
  del engine, no la tecla) y `permissionMode` con el modo en que quedó. Solo se registra para
  un plan que esta consola vio presentar en ese terminal y no rechazó. Un plan rechazado en
  el terminal no emite nada por hooks: su pedido queda cerrado como decidido fuera de la
  consola (`approval_decision` `ask`/`external`), sin `plan_decision`. Ninguna superficie
  aprueba un plan (tarjeta, modal, dispositivo emparejado, voz, política de sponsor):
  `HooksService::respond` rechaza el `allow`. Solo Claude: Codex 0.173.0 y OpenCode presentan
  el plan como mensaje, sin llamada a herramienta ni hook (fixture real del `Stop` de Codex,
  que no trae el plan). Export AAT: `decision` / `pre_execution`, `success` si `approved`,
  `denied` si no. Sin bump de formato.
- **Modelo por pedido de aprobación (`approval_request.model`, aditivo)** 2026-12-17: el
  `approval_request` suma `payload.model` (el modelo que el engine dijo que estaba pidiendo) y
  `payload.contextWindow` (tamaño de su ventana de contexto, en tokens) cuando el hook los
  trae. La decisión no los repite: se une por `approvalId`. Es lo que el engine afirma, no
  algo que la consola midió; llega por el archivo de pedido, así que se valida en el sidecar,
  en los hooks Node de respaldo y otra vez antes del ledger: un id de modelo de hasta 128
  bytes ASCII (letras, dígitos y `-._:/@[]`) y un entero entre 1 y 100.000.000; cualquier
  otra cosa deja el campo ausente, nunca recortado. Claude ≥ 2.1.345 manda `model` y
  `context_window.context_window_size` en sus hooks de herramienta y permiso (changelog; la
  referencia de hooks no documenta la forma, así que se aceptan el id plano y `{"id": …}`;
  **falta un fixture real**). Codex manda `model` plano en `PostToolUse` y `Stop` (fixtures
  0.163.0; su `PreToolUse` no tiene fixture) y no manda ventana. OpenCode no pasa por este puente de aprobaciones: sin campo. No sale
  de la máquina por el canal de dispositivos emparejados (ese arma su pedido campo por
  campo). Export AAT: sin cambio de mapeo; viajan dentro de `action_detail`. Sin bump de
  formato.
- **V2-E — Process context (spec v0.2, additive)** ✅ HECHO 2026-09-15 (working tree, sin
  commitear): `on_prompt` graba en el evento `prompt` los digests de los archivos de
  instrucciones presentes en el cwd al momento del prompt (`payload.context`, spec §1.7);
  el export deriva `provider` (harness agent-console + `languageModels` desde eventos
  `session_start`/`model_switch` de las sesiones involucradas, aunque queden fuera del
  rango), `contextArtifacts` (solo desde los prompts EMPAQUETADOS — un prompt redactado no
  aporta nada), `startTimestamp`/`endTimestamp` (ts de la primera/última entrada no-stub,
  formato `Date#toISOString` vía `rfc3339_ms`, verificable). Sin bump de URI ni de formato.
  Formas tomadas de FINOS Agentic Process Evidence (finos/ai-governance-framework#384) —
  mapeo en `testigo/docs/ape-mapping.md`. **Fix de paso:** `redactionCount` contaba hits de
  patrones; el spec (§2.3, normativo desde 2026-07-21) cuenta entradas — el packet publicado
  de Fixy (0.48.1) declara 12 sobre 8 y hoy FALLA en todos los verificadores: hay que
  re-exportarlo con este build (mismas redacciones manuales: seqs 2,4,5,7,8,10) y actualizar
  digests del README de testigo. Verificador embebido (`resources/testigo-verifier.html`)
  re-sincronizado con el del repo testigo (estaba atrasado desde jul-2026).
- **V2-C — sigstore keyless**: modo de firma alternativo vía Fulcio/Rekor (identidad OIDC +
  log de transparencia público). Pesado y con implicancias de privacidad (el log es público):
  diseño en doc antes de código.
- **V2-D — Requirements más allá de Jira + cases cross-project**: prefijos de case para otros
  trackers (github:, linear:) y agrupación de cases entre proyectos.
- **Fix §1.5 — recómputo byte-exacto del hash** (2026-09-18, en paralelo con testigo#7 de
  Fredy): `verify` recomputaba re-serializando la struct, así que un miembro agregado después
  de `hash` (p. ej. un segundo `payload`) desaparecía del recómputo mientras cambiaba lo que
  la línea parsea — hash y linkage seguían "verificando". Ahora `recompute_line_hash` exige
  `hash` como miembro final (64 hex minúsculas), vacía solo ese valor y hashea todos los demás
  bytes de la línea cruda; el test de export usa la misma función y el verificador embebido
  lleva el hunk equivalente de testigo#7 (re-sincronizar cuando #7/#9/#17 mergeen).
- **Re-sync del verificador embebido** (2026-10-05): `resources/testigo-verifier.html` vuelve a
  ser byte-idéntico al de testigo `main` tras mergear los 8 PRs de Fredy. Trae: validación de
  perfil y segmento (#17: `checkStructure`, códigos `firstFailure` nuevos, RFC 3161 inválido
  pasa de fail a warn), render por `textContent` (#9), recómputo byte-exacto (#7, ya estaba),
  resumen de checks agrupado (#24) y eventos de outcome (#26). Semántica nueva: la página se
  detiene en la primera falla de firma, keyid, perfil o contexto y no pinta la tabla. Los
  packets del productor (ej. Fixy 0.79.0) pasan el perfil sin cambios.

Cadencia estándar: plan → fase → commit → release por fase (`/phased-feature-build`).

## 6. Monorepo: protocolo puro + plugins por engine (plan 2026-09-23)

**Decisión de Carlos (2026-09-23):** el repo `testigo` queda como **protocolo** (spec, schema,
conformance, verificador) más una librería de referencia neutra; la captura por engine se
vuelve **plugins aparte** que implementan el protocolo — Claude Code y Codex primero, después
cualquiera (LangChain #3, etc.). **Monorepo** (un `marketplace.json` lista N plugins) y el
plugin de Claude **conserva el nombre `testigo`** para no romper a quien ya tiene
`testigo@testigo` instalado. agent-console sigue siendo la implementación de referencia
completa (Rust) y no cambia código en este arco.

### Estado de partida (lo que hay que desenredar)
- `SPEC.md`, `schema/`, `predicate/`, `conformance/`, `verifier/`, `docs/` ya son neutros de
  engine (Claude aparece solo como ejemplo; `session_start.engine` y `external_evidence.source`
  son strings abiertos).
- `cli/` mezcla dos cosas: el **núcleo neutro** (`ledger.mjs`, `export.mjs`, `verify.mjs`,
  `rfc3161.mjs`, `evidence.mjs`) y el **adaptador de Claude Code** (`hook.mjs` con
  `engine: "claude-code"` hardcodeado y `transcript_path` como evidencia externa,
  `hooks/hooks.json`, `commands/*.md`, `bin/testigo.mjs` con `init` que escribe
  `.claude/settings.json`). `package.json` se autodescribe como "captura desde hooks de Claude".
- Ledger compartido por diseño: `~/.local/share/testigo/ledgers/<key(root)>.jsonl`, estado de
  sesiones keyed por `session_id`. Dos engines sobre el mismo repo escriben el mismo ledger y el
  case sale multi-engine solo — es la tesis del protocolo, no un problema.
- El repo **no tiene CI** (`.github/workflows` no existe); los tests corren a mano
  (`cli/test.mjs`, `cli/test-concurrency.mjs`, `conformance/verify.mjs`).

### Restricción descubierta que fija el diseño
Claude Code instala **solo el subdirectorio `source`** del plugin, copiado a
`~/.claude/plugins/cache/<marketplace>/<plugin>/<version>/` (verificado 2026-09-23 con
`aimem-plugins`: 3 plugins de un repo, cada caché contiene únicamente su carpeta). Por lo tanto
un plugin en `plugins/claude/` **no puede importar `../../packages/core`** en runtime.
Solución: cada plugin lleva el núcleo **vendoreado** (`plugins/<engine>/vendor/core/`,
generado por `scripts/sync-vendor.mjs`, **commiteado**, y `scripts/check-vendor.mjs` en CI
falla si difiere de `packages/core`). Se mantiene cero dependencias y no se depende de npm
(la máquina no tiene login npm; `testigo` y `@testigo/core` están libres — E404 — reservarlos
cuando haya token, no antes).

### Layout objetivo
```
testigo/
  SPEC.md  schema/  predicate/  conformance/  verifier/  docs/   ← protocolo, no se mueve
  packages/core/            ledger.mjs export.mjs verify.mjs rfc3161.mjs evidence.mjs + test.mjs
  packages/hooks-adapter/   hook.mjs neutro (schema de hooks Anthropic, que Codex copió):
                            createHookHandler({ engine, events, evidence }) + test con fixtures
  plugins/claude/           .claude-plugin/plugin.json  hooks/hooks.json  commands/*.md
                            bin/testigo.mjs  README.md  vendor/{core,hooks-adapter}/
  plugins/codex/            bin/testigo-codex.mjs (init → ~/.codex/hooks.json)  README.md  vendor/…
  conformance/producer/     fixtures hook-input → ledger esperado + verify.mjs (M5)
  scripts/sync-vendor.mjs   scripts/check-vendor.mjs
  .claude-plugin/marketplace.json   testigo → ./plugins/claude · testigo-codex → ./plugins/codex
  .github/workflows/ci.yml  core + adapter + plugins + conformance + check-vendor
```

### Fases (una fase = un PR en `testigo`; commits de `git mv` separados de los de contenido)
- **M0 — Despejar la pista (antes de mover nada).** Hay 6 PRs de Fredy abiertos que tocan
  `cli/lib/*`: #7 y #9 mergeables; #14, #17, #19 y #23 ya en conflicto entre sí (#19 hasta
  agrega `cli/lib/command.mjs` e `init.mjs`). Mover archivos debajo de ellos multiplica los
  conflictos. Orden: mergear #7 y #9; que #14 → #23 → #19 → #17 se rebaseen en secuencia y se
  mergeen; abrir un issue "Monorepo: protocol + per-engine plugins" con este plan, enlazando
  #2 (Codex adapter) y #3 (LangChain), para que nadie abra PRs nuevos contra `cli/`.
  *Gate:* ningún PR abierto que toque `cli/`.
  **Avance 2026-09-24:** #9 y #7 MERGEADOS (tests verdes por separado y en árbol combinado);
  la interacción esperada entre ambos (test 2 de `hash.test.mjs` simulaba el DOM en `vm` y el
  render por DOM de #9 lo rompía) resuelta en **#24 MERGEADO** (el chequeo byte-exacto pasa al
  harness de Playwright, 14/14 con Chrome; `hash.test.mjs` 2/2; 27+7 vectores). Issue del plan:
  **cyl-castillo/testigo#25**. Pedidos de rebase secuencial posteados en #14 → #23 → #19 → #17.
  ⏳ Falta: que Fredy rebasee y se mergeen los 4. Pendiente en agent-console: re-sincronizar
  `resources/testigo-verifier.html` con el del repo (ya tiene el hunk de #7; falta el de #9).
- **M1 — Extraer el núcleo sin cambiar comportamiento.** `git mv` de los 5 módulos a
  `packages/core/`; `cli/` importa temporalmente de `../packages/core`; las secciones 2-4 de
  `cli/test.mjs` (link/chain/heal, export/redact, conformance como oráculo) pasan a
  `packages/core/test.mjs` sin tocar asserts. Agregar `ci.yml` acá (hoy no existe).
  *Gate:* `cli/test.mjs` + `test-concurrency.mjs` + conformance 20+7 verdes; un export con la
  misma seed de test produce el mismo packet que antes salvo `exportedAtMs`.
  **M1 MERGEADO 2026-10-07 (testigo PR #29, dos commits: `git mv` puro + recableado).**
  Corrección al plan: el vendoring NO puede esperar a M3 — con el núcleo fuera de `cli/`, toda
  instalación del plugin desde el marketplace en main HEAD se rompería (Claude Code copia solo el
  subdir). Así que ya en M1: `packages/core` es la fuente de verdad, `cli/vendor/core/` es la
  copia byte-idéntica que viaja con el plugin (`scripts/vendor.mjs sync|check`, gate en
  `cli npm test` y en CI); lo que se testea es lo que se instala; conformance importa
  `packages/core` directo. `export.mjs` resolvía el verificador relativo a su propio archivo →
  `defaultVerifierCandidates()` (dos y tres niveles arriba) + opción `verifierCandidates`.
  **Primer CI del repo** (`.github/workflows/ci.yml`): ubuntu+windows × node 20/22 + job
  Playwright con Chrome real; acciones pinneadas por SHA. Hallazgo: `test-portability.mjs` de
  Fredy falla en los runners de GitHub también en main sin M1 (baseline verificado con un PR
  borrador, run 37621736545; sospecha: temp en forma 8.3 `RUNNER~1` + code page) → issue
  testigo#31; el job de Windows corre el resto de la suite. Suite al mergear: CLI 10+8 + e2e +
  review + concurrencia, 69+47 vectores, 68 negativos, browser-script 116, Playwright 15/15.
- **M2 — Adaptador de hooks neutro.** `hook.mjs` → `packages/hooks-adapter/` con
  `createHookHandler({ engine, events, evidence })`: `engine` deja de ser constante; la
  evidencia externa es estrategia inyectada (Claude: `transcript_path`; Codex: el rollout
  `~/.codex/sessions/**/rollout-*-<id>.jsonl` si se puede localizar por session id, y si no,
  nada — declarado); `hooksConfig(command, events)` parametrizado por los eventos que cada
  engine soporta. *Gate:* tests actuales + test unitario del handler con fixtures por engine.
- **M3 — Plugin `testigo` (Claude) en `plugins/claude/`.** Mover `cli/bin`, `cli/hooks`,
  `cli/commands`, `cli/README.md`; `marketplace.json` → `source: "./plugins/claude"` con el
  **mismo** `name: "testigo"` (las instalaciones existentes actualizan sin reinstalar);
  `vendor/` generado + `check-vendor` en CI; `cli/` desaparece (queda un `cli/README.md` stub
  de redirección durante un release). Actualizar rutas en `README.md` y en
  `docs/demo-inversor-2026-09.md` (apunta a `cli/bin` con rutas absolutas del disco de Carlos).
  *Gate:* e2e verde **y** prueba humana: `/plugin marketplace add` desde el branch, sesión
  completa, `/testigo:status`, export, packet verificado con `conformance/verify.mjs` — el
  plugin corriendo desde la caché, no desde el clone.
- **M4 — Plugin `testigo-codex` en `plugins/codex/`.** `init` escribe/mergea
  `~/.codex/hooks.json` con los 4 eventos que Codex tiene (UserPromptSubmit, PreToolUse,
  PostToolUse, Stop; sin SessionStart ni PostModelSwitch → `session_start` con
  `engine: "codex"` se emite en el primer prompt de cada sesión, modelo solo si llega).
  Investigar `SessionEnd` (Codex 0.145) e `Interrupt` (0.150) para cerrar turnos sin Stop
  (hoy en agent-console quedan abiertos: M3/M7 del CLI watch). README con la declaración
  honesta de alcance (approvals fuera; qué campos manda Codex de verdad). Codex **no tiene
  marketplace**: distribución = `node plugins/codex/bin/testigo-codex.mjs init` desde el clone
  o desde la copia del marketplace de Claude (`~/.claude/plugins/marketplaces/testigo/`),
  documentado. Cierra el issue #2. *Gate:* sesión real de Codex → ledger → export → verifica;
  Claude y Codex sobre el mismo repo producen un case multi-engine (esa es la demo).
- **M5 — Conformance de productores.** Hoy los vectores solo prueban verificadores. Nuevo
  `conformance/producer/`: fixtures de secuencias de hook-input (Claude y Codex) → ledger
  esperado (kinds, actores, bindings turno/case, payload normalizado sin ts ni hashes) y un
  runner que alimenta cualquier adaptador por stdin y compara. Los dos plugins lo pasan; los
  tests de `testigo_service.rs` en agent-console consumen las mismas fixtures. SPEC §6
  "Producer conformance" (aditivo, sin bump). Esto es lo que vuelve real "todos los que
  quieran después": un adaptador nuevo (#3 LangChain) trae su fixture y pasa el runner.
- **M6 — Versionado y release.** Versiones por paquete: core 0.3.0, `testigo` (Claude) 0.3.0,
  `testigo-codex` 0.1.0; tags `core-v*` / `claude-v*` / `codex-v*`; CHANGELOG por paquete.
  README raíz: "reference implementation: agent-console; lightweight reference producers:
  plugins/". M1-M3 salen juntos como plugin 0.3.0 (un salto visible); M4 es su propio release.

### Riesgos
| Riesgo | Mitigación |
|---|---|
| Rebases de Fredy contra archivos movidos | M0 primero; `git mv` en commits propios para que `--follow` y los rebases resuelvan |
| Deriva entre `packages/core` y `vendor/` | `check-vendor` bloqueante en CI; `sync-vendor` idempotente |
| Doble testimonio (plugin + `testigo init` viejo, o dos plugins) | Ya advertido en el README; entre engines no hay doble: session ids distintos, mismo ledger por diseño |
| Codex cambia hooks (async 0.148, SessionEnd, Interrupt) | El adapter recibe la lista de eventos por engine; la declaración de alcance vive en el README del plugin, no en el spec |
| Nombre `testigo-codex` o scopes npm tomados | npm libre hoy (E404 en `testigo` y `@testigo/core`); reservar solo cuando haya token, el plan no depende de npm |

Regla de oro intacta: nada entra al spec (M5) sin estar implementado y usado por nosotros.
