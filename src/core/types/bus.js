'use strict';
// Bus event contracts, checked by `npm run typecheck` (tsc --checkJs). Types only: nothing here runs.
// Written from the emit() calls in src/ as they are now. BusEventMap is the one place that says which event
// types exist and what each carries. Every delivered event is BusEnvelope & { type } & its payload (see BusEvent).
// Producer per channel (blueprint S5): turn.phase = orchestrator, voice.mode = voice controller, mic.status = mic,
// and the legacy 'state' is written ONLY by src/core/presence.js.

/**
 * Fields the bus adds or lets any producer set (ADR A-005). type and t are always present on a delivered event.
 * id, source, trust are optional and no producer sets trust yet. A payload may carry its own `source` (turn.phase,
 * net, level): the envelope one is the same loose string.
 * @typedef {object} BusEnvelope
 * @property {string} type
 * @property {number} t           Date.now() when emitted
 * @property {string} [id]        event id, when a producer wants one
 * @property {string} [source]
 * @property {string} [trust]     reserved
 * @property {string} [corr]      correlation id: the turnId, set by bus.withCorr() for events a turn causes
 */

/** @typedef {'text' | 'voice' | 'remote'} TurnSource  turn.phase source: a remote (Discord) turn never moves the legacy 'state' */
/** @typedef {'idle' | 'listening' | 'thinking' | 'speaking' | 'error'} LegacyState */
/** @typedef {'debug' | 'info' | 'warn' | 'error'} LogLevel */

// ---- per-producer channels ----

/** @typedef {{ turnId: string, source: TurnSource | string, phase: 'thinking' | 'idle' | 'error', detail?: string }} TurnPhaseEvent  orchestrator only */
/** @typedef {{ mode: 'idle' | 'listening' | 'speaking', detail?: string }} VoiceModeEvent  voice controller only */
/** @typedef {{ ok: boolean, reason?: string }} MicStatusEvent  the mic (main.js) */
/** @typedef {{ state: LegacyState, detail?: string }} StateEvent  legacy; written only by src/core/presence.js */
/** @typedef {{ ok: boolean, reason?: string }} MicEvent  legacy 'mic' (main.js still emits it); mic.status is the channel presence reads */

// ---- the turn ----

/** @typedef {{ text: string }} TokenEvent  the whole reply, once, from the reply gate (src/core/turn/gate.js) */
/** @typedef {{ turnId: string, kind: 'answer' | 'question' | 'decline' | 'confirm', chars: number }} ReplyEvent  the reply was released; no text */
/** @typedef {{ prob?: number, alts?: Array<{ prob?: number }> }} DraftEvent  a token while composing: weights only, never text */
/** @typedef {{ chars: number }} ReasoningEvent */
/** @typedef {{ turnId: string, trace: Array<{ state: string, ms: number, next?: string, why?: string }>, stages: Array<{ name: string, status: 'ok' | 'degraded' | 'skipped', ms: number, reason?: string }>, provider: string, source: string, via?: 'phone' | 'discord' | 'household' | null, firstTextMs?: number | null, model: string | null, tier: string | null, think: boolean, promptTokens: number, completionTokens: number, ms: number, tps: number | null, toolRounds: number }} TurnEvent  end of a turn */
/** @typedef {{ id: string, name: string, label?: string, phase: 'start' | 'end', ok?: boolean, soft?: boolean, badArgs?: boolean, skipped?: boolean }} ToolEvent  start has no ok (a task step sends ok: true) */
/** @typedef {{ tier: string | null, think: boolean, reason: string | null, model: string | null, decision?: unknown }} RouteEvent */
/** @typedef {{ used: number, max: number | null }} ContextEvent */
/** @typedef {{ items: number, dropped: number, errors: number, ms: number }} CtxPkgEvent */
/** @typedef {{ kind: string }} FollowupEvent */
/** @typedef {{ kind: string, reason: string }} ClarifyEvent */
/** @typedef {{ model: string }} ModelFailEvent */
/** @typedef {{ id: string, label: string, ready: boolean }} ProviderEvent */
/** @typedef {{ level: LogLevel, text: string }} LogEvent */

// ---- tasks ----

/** @typedef {{ id: string, step: string | null, status: import('./tasks').TaskStatus | import('./tasks').StepStatus }} TaskEvent  runner emits; step null = the whole task */

// ---- voice ----

/** @typedef {{ source: 'mic' | 'tts', rms: number }} LevelEvent */
/** @typedef {{ text?: string }} WakeEvent */
/** @typedef {{ ok: boolean, score: number, verdict: 'owner' | 'unsure' | 'resident' | 'family' | 'guest' }} SpeakerEvent */

// ---- world ----

/** @typedef {{ source: string, host?: string, ok: boolean, ms: number, cached: boolean, ageMs?: number, stale?: boolean, refused?: boolean, offline?: boolean, error?: string, library?: string }} NetEvent  one outside fetch (net/fetcher.js, offline wiki) */
/** @typedef {{ at: string, [k: string]: unknown }} WebEvent  one web-audit entry (web/audit.js) */
/** @typedef {{ id: string, label: string, kind: string, due: number, missed: boolean }} TimerEvent */
/** @typedef {{ level: 'ok' | 'warn' | 'critical', rssMB: number, heapMB: number, externalMB: number, peakMB: number, warnMB: number, criticalMB: number, components: unknown }} MemoryEvent */
/** @typedef {{ level: 'none' | 'watch' | 'warning' | 'severe' | 'extreme', kind?: string, etaHours?: number, polys: unknown }} WeatherEvent */
/** @typedef {{ op: 'focus' | 'zoom' | 'home' | 'time', target?: string, lat?: number, lon?: number, span?: number, dir?: number, mode?: 'jump' | 'run' | 'pause' | 'now', ts?: number, rate?: number }} GlobeEvent  where the wallpaper globe looks */
/** @typedef {{ op: 'recall' | 'write' | 'use', seeds?: number[], items?: number[], trail?: number[][], ids?: number[], count?: number, links?: number }} BrainEvent  memory graph activity */
/** @typedef {{ level: LogLevel, message: string }} CortexEvent */
/** @typedef {{ stage: string, ok: boolean, detail?: string, ms: number }} BootEvent */
/** @typedef {{ kind: string, confirmed: boolean, label?: string, reason?: string }} YtPromptEvent */
/** @typedef {{ topic: string, [k: string]: unknown }} StockmanEvent  StockMan to jarvis (stockman/jarvis/link.js) */
/** @typedef {{ op: 'plan' | 'update' | 'clear' | 'show' | 'fly', rev: number }} TripEvent  trip service (trips/service.js); the envelope id is the plan id; never a place or an address */
/** @typedef {{ rev: number }} CommuteEvent  trip service: the commute changed, GET /ai/commute has it */
/** @typedef {{ kind: 'correction' | 'repeat' | 'stop' | 'guard-rewrite' | 'ask-back' }} SignalEvent  a count-only failure signal (metrics/signals.js); never text */

/**
 * Event type to payload (without the envelope). A type missing here is not on the bus today.
 * @typedef {{
 *   'turn.phase': TurnPhaseEvent,
 *   'voice.mode': VoiceModeEvent,
 *   'mic.status': MicStatusEvent,
 *   'state': StateEvent,
 *   'mic': MicEvent,
 *   'token': TokenEvent,
 *   'reply': ReplyEvent,
 *   'draft': DraftEvent,
 *   'reasoning': ReasoningEvent,
 *   'turn': TurnEvent,
 *   'tool': ToolEvent,
 *   'route': RouteEvent,
 *   'context': ContextEvent,
 *   'ctxpkg': CtxPkgEvent,
 *   'followup': FollowupEvent,
 *   'clarify': ClarifyEvent,
 *   'modelfail': ModelFailEvent,
 *   'provider': ProviderEvent,
 *   'log': LogEvent,
 *   'task': TaskEvent,
 *   'level': LevelEvent,
 *   'wake': WakeEvent,
 *   'speaker': SpeakerEvent,
 *   'net': NetEvent,
 *   'web': WebEvent,
 *   'timer': TimerEvent,
 *   'memory': MemoryEvent,
 *   'weather': WeatherEvent,
 *   'globe': GlobeEvent,
 *   'brain': BrainEvent,
 *   'cortex': CortexEvent,
 *   'boot': BootEvent,
 *   'ytprompt': YtPromptEvent,
 *   'stockman': StockmanEvent,
 *   'trip': TripEvent,
 *   'commute': CommuteEvent,
 *   'signal': SignalEvent,
 * }} BusEventMap
 */

/** @typedef {keyof BusEventMap} BusEventType */

/**
 * A delivered event of type K (its payload plus the envelope).
 * @template {BusEventType} K
 * @typedef {BusEnvelope & { type: K } & BusEventMap[K]} BusEvent
 */

/** @typedef {BusEnvelope & { type: string, [k: string]: any }} AnyBusEvent  what an on('*') listener sees */

/**
 * What a producer may pass to emit(): the payload, plus the optional envelope fields (type and t are always set by the bus).
 * @template {BusEventType} K
 * @typedef {BusEventMap[K] & { id?: string, source?: string, trust?: string, corr?: string }} BusPayload
 */

/**
 * The bus from createBus() (src/core/bus.js): synchronous delivery, a throwing listener goes to onError and never reaches the emitter.
 * on(type) returns the unsubscribe function. withCorr runs fn and everything it awaits with that correlation id.
 * @typedef {object} Bus
 * @property {<K extends BusEventType>(type: K, payload?: BusPayload<K>) => void} emit
 * @property {{ <K extends BusEventType>(type: K, fn: (ev: BusEvent<K>) => void): () => void, (type: '*', fn: (ev: AnyBusEvent) => void): () => void }} on
 * @property {<T>(corr: string, fn: () => T) => T} withCorr
 */

/**
 * What presence() answers (src/core/presence.js), derived from turn.phase, voice.mode and mic.status.
 * @typedef {object} PresenceSnapshot
 * @property {boolean} busy        any turn is thinking, or the voice is not idle (a memory job yields to this)
 * @property {boolean} localBusy   the same without remote turns (speech held for the user waits on this)
 * @property {TurnPhaseEvent | null} turn   the latest turn.phase (detail only when set)
 * @property {'idle' | 'listening' | 'speaking'} voiceMode
 * @property {{ ok: boolean, reason?: string } | null} mic
 */

/**
 * @typedef {object} Presence
 * @property {() => PresenceSnapshot} presence
 * @property {(fn: (p: PresenceSnapshot, ev: AnyBusEvent) => void) => () => void} onChange  fn runs after every input event; returns off
 * @property {() => void} stop
 */

module.exports = {};
