import { AsyncLocalStorage } from "node:async_hooks";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { AgentSession, PromptOptions } from "@earendil-works/pi-coding-agent";
import type { QueueState } from "../shared/protocol.js";
import { AppError, ERROR_CODES } from "../shared/errors.js";
import { AUTHOR_CUSTOM_TYPE, authorMetadata, type SubmissionIdentity } from "./message-attribution.js";

type Message = Parameters<AgentSession["sessionManager"]["appendMessage"]>[0];
type CoreMessage = Parameters<AgentSession["agent"]["steer"]>[0];
export type RuntimePromptOptions = PromptOptions & { readonly submission?: SubmissionIdentity };
const adapters = new WeakMap<AgentSession, PiAttribution>();
const failedWriters = new WeakSet<object>();
export function failedAttributionWriter(manager: object): boolean { return failedWriters.has(manager); }
export function attributionPersisted(session: AgentSession, message: object): boolean { return adapters.get(session)?.persisted(message) ?? false; }
export function attributedQueue(session: AgentSession): QueueState | undefined { return adapters.get(session)?.queue(); }
export function subscribeAttributedQueue(session: AgentSession, listener: (queue: QueueState) => void): (() => void) | undefined {
  return adapters.get(session)?.subscribeQueue(listener);
}
export function trackedSubmission(session: AgentSession, message: unknown): SubmissionIdentity | undefined {
  return typeof message === "object" && message !== null ? adapters.get(session)?.identity(message) : undefined;
}

/** Pinned 1.2.0 adapter. ALS spans SDK awaits, while the WeakMap travels with the
 * exact core message object through separate native queues to canonical append.
 * No authorization callback is captured here: all this work is already admitted. */
export class PiAttribution {
  readonly #context = new AsyncLocalStorage<{ readonly identity: SubmissionIdentity; message?: CoreMessage }>();
  readonly #identities = new WeakMap<object, SubmissionIdentity>();
  readonly #persisted = new WeakSet<object>();
  readonly #pending = { steering: new Map<CoreMessage, SubmissionIdentity>(), followUp: new Map<CoreMessage, SubmissionIdentity>() };
  readonly #restores: (() => void)[] = [];
  readonly #session: AgentSession;
  readonly #onFailure: (error: AppError) => void;
  readonly #accepted = new Map<string, () => void>();
  readonly #queueListeners = new Set<(queue: QueueState) => void>();
  #queueNotificationPending = false;
  #failure: AppError | undefined;
  #retired = false;
  #inflight = 0;
  #restored = false;
  constructor(session: AgentSession, onFailure: (error: AppError) => void) {
    this.#session = session;
    this.#onFailure = onFailure;
    adapters.set(session, this);
    const agent = session.agent;
    const prompt = agent.prompt.bind(agent);
    const steer = agent.steer.bind(agent);
    const followUp = agent.followUp.bind(agent);
    const append = session.sessionManager.appendMessage.bind(session.sessionManager);
    const originalPrompt = agent.prompt;
    const originalSteer = agent.steer;
    const originalFollowUp = agent.followUp;
    const originalAppend = session.sessionManager.appendMessage;
    const remember = (message: CoreMessage) => {
      this.#assertActive();
      const context = this.#context.getStore();
      if (message.role !== "user" || !context) return undefined;
      if (context.message !== undefined && context.message !== message) {
        this.#failure ??= new AppError(ERROR_CODES.SESSION_UNAVAILABLE);
        this.#onFailure(this.#failure);
        agent.abort();
        throw this.#failure;
      }
      context.message = message;
      this.#identities.set(message, context.identity);
      return context.identity;
    };
    agent.prompt = (input: string | CoreMessage | CoreMessage[], images: ImageContent[] = []) => {
      this.#assertActive();
      if (Array.isArray(input)) input.forEach(remember);
      else if (typeof input !== "string") remember(input);
      else if (this.#context.getStore()) throw new AppError(ERROR_CODES.SESSION_UNAVAILABLE);
      return typeof input === "string" ? prompt(input, images) : prompt(input);
    };
    const unknown: SubmissionIdentity = Object.freeze({ submissionId: "", author: Object.freeze({ kind: "unknown" }) });
    const enqueue = (message: CoreMessage, pending: Map<CoreMessage, SubmissionIdentity>, insert: (message: CoreMessage) => void) => {
      const identity = remember(message);
      insert(message);
      if (message.role === "user") {
        pending.set(message, identity ?? unknown);
        this.#queueChanged();
      }
    };
    agent.steer = (message) => enqueue(message, this.#pending.steering, steer);
    agent.followUp = (message) => enqueue(message, this.#pending.followUp, followUp);
    session.sessionManager.appendMessage = (message: Message) => {
      this.#assertActive();
      const identity = this.#identities.get(message);
      try {
        const id = append(message);
        if (identity) {
          session.sessionManager.appendCustomEntry(AUTHOR_CUSTOM_TYPE, authorMetadata(identity.submissionId, id, identity.author));
          this.#persisted.add(message);
          this.#accepted.get(identity.submissionId)?.();
          this.#accepted.delete(identity.submissionId);
        }
        const wasSteering = this.#pending.steering.delete(message);
        const wasFollowUp = this.#pending.followUp.delete(message);
        if (wasSteering || wasFollowUp) this.#queueChanged();
        return id;
      } catch {
        failedWriters.add(session.sessionManager);
        this.#failure ??= new AppError(ERROR_CODES.SESSION_UNAVAILABLE);
        // Native in-memory state may already be advanced. Never reuse this dirty
        // writer; crash/reopen can safely expose the message as unknown.
        this.#onFailure(this.#failure);
        agent.abort();
        throw this.#failure;
      }
    };
    this.#restores.push(() => { agent.prompt = originalPrompt; agent.steer = originalSteer; agent.followUp = originalFollowUp; session.sessionManager.appendMessage = originalAppend; });
    for (const [name, pending] of [["clearSteeringQueue", this.#pending.steering], ["clearFollowUpQueue", this.#pending.followUp]] as const) {
      const original = agent[name];
      agent[name] = () => {
        original.call(agent);
        if (pending.size > 0) {
          pending.clear();
          this.#queueChanged();
        }
      };
      this.#restores.push(() => { agent[name] = original; });
    }
  }
  subscribeQueue(listener: (queue: QueueState) => void): () => void {
    this.#queueListeners.add(listener);
    return () => { this.#queueListeners.delete(listener); };
  }
  identity(message: object): SubmissionIdentity | undefined { return this.#identities.get(message); }
  persisted(message: object): boolean { return this.#persisted.has(message) && !this.#failure; }
  queue(): QueueState {
    const project = (pending: Map<CoreMessage, SubmissionIdentity>) => [...pending].flatMap(([message, identity]) => message.role !== "user" ? [] : [{
      text: typeof message.content === "string" ? message.content : message.content.filter((b) => b.type === "text").map((b) => b.text).join(""),
      imageCount: typeof message.content === "string" ? 0 : message.content.filter((b) => b.type === "image").length,
      author: identity.author,
    }]);
    return { steering: project(this.#pending.steering), followUp: project(this.#pending.followUp) };
  }
  async prompt(text: string, options: RuntimePromptOptions): Promise<void> {
    this.#assertActive();
    const { submission, ...native } = options;
    const identity = submission === undefined ? undefined : Object.freeze({ submissionId: submission.submissionId, author: Object.freeze(structuredClone(submission.author)) });
    if (identity) {
      // Validate before any SDK input/preparation side effects (again at append).
      authorMetadata(identity.submissionId, "00000000", identity.author);
      this.#accepted.set(identity.submissionId, () => native.preflightResult?.("started"));
    }
    this.#inflight += 1;
    try {
      if (!identity) await this.#session.prompt(text, native);
      else await this.#context.run({ identity }, () => this.#session.prompt(text, {
        ...native,
        preflightResult: (disposition) => {
          if (disposition !== "started") native.preflightResult?.(disposition);
        },
      }));
      this.#assertActive();
    } finally {
      if (identity) this.#accepted.delete(identity.submissionId);
      this.#inflight -= 1;
      if (this.#retired) this.#restoreWhenIdle();
    }
  }
  dispose(): void {
    this.#retired = true;
    this.#pending.steering.clear(); this.#pending.followUp.clear(); this.#accepted.clear(); this.#queueListeners.clear();
    adapters.delete(this.#session);
    this.#context.disable();
    // Pi disposal does not await input handlers. Keep only lifecycle veto wrappers
    // until outstanding preparations settle, never originating-session guards.
    this.#restoreWhenIdle();
  }
  #queueChanged(): void {
    if (this.#queueNotificationPending) return;
    this.#queueNotificationPending = true;
    // Notify only after our exact-object map changes at successful core insertion,
    // durable append or explicit clear. Native string queue_update precedes both
    // insertion and async message-start handling; waiting on it guesses SDK timing
    // and misses image-only consumption entirely. Coalescing here is ordering, not
    // polling: no text matching, originating-session checks or elapsed-time waits.
    queueMicrotask(() => {
      this.#queueNotificationPending = false;
      if (this.#retired || this.#failure) return;
      const queue = this.queue();
      for (const listener of this.#queueListeners) listener(queue);
    });
  }
  #assertActive(): void {
    if (this.#failure) throw this.#failure;
    if (this.#retired) throw new AppError(ERROR_CODES.SESSION_UNAVAILABLE);
  }
  #restoreWhenIdle(): void {
    if (this.#inflight !== 0 || this.#restored) return;
    this.#restored = true;
    for (const restore of this.#restores.reverse()) restore();
  }
}
