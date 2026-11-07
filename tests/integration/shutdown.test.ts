import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  installShutdownSignalHandlers,
  type ShutdownSignalTarget,
} from "../../src/server/index.js";
import {
  WEBSOCKET_RESTART_CLOSE_CODE,
  WEBSOCKET_RESTART_CLOSE_REASON,
} from "../../src/server/shutdown.js";
import { authenticatedTransport, barrier, type Cleanup } from "../fixtures/authenticated-transport.js";

const cleanups: Cleanup[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); vi.restoreAllMocks(); });

describe("server graceful shutdown", () => {
  it.each(["SIGINT", "SIGTERM"] as const)(
    "coalesces %s signal handling through bounded server shutdown",
    async (signal) => {
      const listeners = new Map<string, Set<() => void>>();
      const target: ShutdownSignalTarget = {
        on: (name, listener) => {
          const registered = listeners.get(name) ?? new Set();
          registered.add(listener); listeners.set(name, registered);
        },
        off: (name, listener) => listeners.get(name)?.delete(listener),
      };
      const shutdown = vi.fn(async () => undefined); const exit = vi.fn();
      const remove = installShutdownSignalHandlers({ shutdown }, target, exit);
      for (const listener of listeners.get(signal) ?? []) listener();
      for (const listener of listeners.get("SIGTERM") ?? []) listener();
      await Promise.resolve();
      expect(shutdown).toHaveBeenCalledOnce(); expect(exit).toHaveBeenCalledOnce(); expect(exit).toHaveBeenCalledWith(0);
      remove(); expect(listeners.get("SIGINT")?.size ?? 0).toBe(0); expect(listeners.get("SIGTERM")?.size ?? 0).toBe(0);
    },
  );

  it("notifies authenticated clients, aborts native work, disposes subscriptions/storage and stops HTTP idempotently", async () => {
    const calls: string[] = []; const unsubscribe = vi.fn();
    const f = await authenticatedTransport(cleanups, { onRegistry: (registry) => {
      const subscribe = registry.subscribe.bind(registry);
      vi.spyOn(registry, "subscribe").mockImplementation((listener) => {
        const detach = subscribe(listener);
        return () => { calls.push("unsubscribe"); unsubscribe(); detach(); };
      });
    } });
    const client = await f.connect(); const conversation = await f.createConversation(client, f.createWorkspace().id);
    const entered = barrier(); const release = barrier(); cleanups.push(() => release.resolve());
    f.faux.setResponses([async (_context, options) => {
      entered.resolve(); const signal = options?.signal;
      signal?.addEventListener("abort", release.resolve, { once: true });
      if (signal?.aborted) release.resolve();
      await release.promise; signal?.removeEventListener("abort", release.resolve);
      return fauxAssistantMessage("native shutdown cancellation");
    }]);
    expect(await f.command(client, { type: "prompt.submit", conversationId: conversation.id, text: "Work at shutdown", images: [] })).toMatchObject({ type: "ack" });
    await entered.promise;
    const begin = f.registry.beginShutdown.bind(f.registry); const abort = f.registry.abortActive.bind(f.registry); const dispose = f.registry.dispose.bind(f.registry); const close = f.database.close.bind(f.database);
    vi.spyOn(f.registry, "beginShutdown").mockImplementation(() => { calls.push("begin"); begin(); });
    vi.spyOn(f.registry, "abortActive").mockImplementation(async () => { calls.push("abort"); await abort(); });
    vi.spyOn(f.registry, "dispose").mockImplementation(async () => { calls.push("dispose"); await dispose(); });
    const closeStorage = vi.spyOn(f.database, "close").mockImplementation(() => { calls.push("close-storage"); close(); });
    const closed = new Promise<{ code: number; reason: string }>((resolve) => {
      client.socket.once("close", (code, reason) => resolve({ code, reason: reason.toString() }));
    });
    const first = f.server.shutdown(); const second = f.server.shutdown();
    expect(first).toBe(second); expect(f.server.isShuttingDown).toBe(true); expect(calls[0]).toBe("begin");
    expect(await closed).toEqual({ code: WEBSOCKET_RESTART_CLOSE_CODE, reason: WEBSOCKET_RESTART_CLOSE_REASON });
    await first;
    expect(client.messages).toContainEqual({ type: "server.shutdown", gracePeriodMs: 500 });
    expect(calls.indexOf("unsubscribe")).toBeLessThan(calls.indexOf("abort"));
    expect(calls.indexOf("abort")).toBeLessThan(calls.indexOf("dispose"));
    expect(calls.indexOf("dispose")).toBeLessThan(calls.indexOf("close-storage"));
    expect(unsubscribe).toHaveBeenCalledOnce(); expect(closeStorage).toHaveBeenCalledOnce();
    expect(f.sessions.lookup(f.headers.Cookie?.split("=")[1])).toBeNull();
    expect(f.registry.get(conversation.id)).toBeUndefined(); expect(f.database.connection.open).toBe(false);
    expect(f.server.httpServer.listening).toBe(false); expect(f.server.webSocketServer.clients.size).toBe(0);
  });

  it("retains the shutdown deadline even when a real runtime abort continuation stalls", async () => {
    const f = await authenticatedTransport(cleanups, { env: { CHATWCA_SHUTDOWN_GRACE_MS: "80" } });
    const client = await f.connect(); await f.createConversation(client, f.createWorkspace().id);
    const release = barrier(); cleanups.push(() => release.resolve());
    const abort = f.registry.abortActive.bind(f.registry);
    vi.spyOn(f.registry, "abortActive").mockImplementation(async () => { await abort(); await release.promise; });
    const dispose = vi.spyOn(f.registry, "dispose");
    const started = Date.now(); await f.server.shutdown();
    expect(Date.now() - started).toBeLessThan(1000);
    expect(dispose).toHaveBeenCalledOnce(); expect(f.database.connection.open).toBe(false);
    expect(f.server.httpServer.listening).toBe(false);
    release.resolve();
  });
});
