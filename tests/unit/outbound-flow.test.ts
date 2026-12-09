import { Buffer } from "node:buffer";

import { afterEach, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";

import {
  OutboundFlowController,
  SLOW_CLIENT_CLOSE_CODE,
  SLOW_CLIENT_CLOSE_REASON,
  type OutboundSocket,
} from "../../src/server/outbound-flow.js";
import type { ServerMessage } from "../../src/shared/protocol.js";

class FakeSocket implements OutboundSocket {
  readyState: number = WebSocket.OPEN;
  bufferedAmount = 0;
  readonly sent: ServerMessage[] = [];
  readonly closes: Array<{ code: number | undefined; reason: string | undefined }> = [];
  readonly #callbacks: Array<(error?: Error) => void> = [];

  send(data: string, callback: (error?: Error) => void): void {
    this.sent.push(JSON.parse(data) as ServerMessage);
    this.bufferedAmount += Buffer.byteLength(data);
    this.#callbacks.push(callback);
  }

  close(code?: number, reason?: string): void {
    this.readyState = WebSocket.CLOSING;
    this.closes.push({ code, reason });
  }

  flush(error?: Error | null): void {
    this.bufferedAmount = 0;
    const callbacks = this.#callbacks.splice(0);
    for (const callback of callbacks) callback(error as Error | undefined);
  }
}

function toolUpdate(
  revision: number,
  content: string,
  workspaceId = "workspace-1",
): ServerMessage {
  return {
    type: "tool.updated",
    workspaceId,
    conversationId: "conversation-1",
    revision,
    payload: {
      toolCallId: "tool-1",
      content,
      truncated: false,
    },
  };
}

function textDelta(revision: number): ServerMessage {
  return {
    type: "message.delta",
    workspaceId: "workspace-1",
    conversationId: "conversation-1",
    revision,
    payload: {
      entryId: "assistant-1",
      blockIndex: 0,
      blockType: "text",
      delta: "important text",
    },
  };
}

function status(revision: number): ServerMessage {
  return {
    type: "conversation.status",
    workspaceId: "workspace-1",
    conversationId: "conversation-1",
    revision,
    payload: { status: "idle" },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("outbound WebSocket flow control", () => {
  it("checks admission before serialization and fails closed on false, throws, and Promise values", async () => {
    const socket = new FakeSocket();
    const onError = vi.fn();
    const flow = new OutboundFlowController(socket, { onError });
    const toJSON = vi.fn(() => status(1));
    const message = { ...status(1), toJSON };
    flow.send(message, () => false);
    flow.send(message, () => { throw new Error("private authorization detail"); });
    flow.send(message, (() => Promise.resolve(true)) as unknown as () => boolean);
    flow.send(message, (async () => { throw new Error("async denial"); }) as unknown as () => boolean);
    await Promise.resolve();
    expect(toJSON).not.toHaveBeenCalled();
    expect(socket.sent).toEqual([]);
    expect(onError).not.toHaveBeenCalled();
    flow.dispose();
  });

  it("rechecks after serialization immediately before a direct socket write", () => {
    const socket = new FakeSocket();
    const flow = new OutboundFlowController(socket);
    let allowed = true;
    const message = { ...status(1), toJSON: () => { allowed = false; return status(1); } };
    flow.send(message, () => allowed);
    expect(socket.sent).toEqual([]);
    expect(flow.queuedBytes).toBe(0);
    flow.dispose();
  });

  it("discards unauthorized frames while blocked without waiting for drain", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, { highWaterBytes: 100, pollIntervalMs: 10 });
    let allowed = true;
    flow.send(status(1), () => allowed);
    expect(flow.queuedBytes).toBeGreaterThan(0);
    allowed = false;
    vi.advanceTimersByTime(10);
    expect(flow.queuedBytes).toBe(0);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([]);
    flow.dispose();
  });

  it("does not let revoked data consume the next frame's queue budget", () => {
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const maxQueueBytes = Buffer.byteLength(JSON.stringify(status(1)));
    const flow = new OutboundFlowController(socket, { highWaterBytes: 100, maxQueueBytes });
    let allowed = true;
    flow.send(status(1), () => allowed);
    allowed = false;
    flow.send(status(2), () => true);
    expect(flow.queuedBytes).toBe(maxQueueBytes);
    expect(socket.closes).toEqual([]);
    flow.dispose();
  });

  it("coalescing retains the latest frame's check rather than inheriting an older grant", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, { highWaterBytes: 100, pollIntervalMs: 10 });
    let latestAllowed = true;
    flow.send(toolUpdate(1, "first"), () => true);
    flow.send(toolUpdate(2, "new"), () => latestAllowed);
    latestAllowed = false;
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([]);
    expect(flow.queuedBytes).toBe(0);
    flow.dispose();
  });

  it("handles synchronous disposal during queue pruning without negative accounting", () => {
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, { highWaterBytes: 100 });
    let disposeOnCheck = false;
    flow.send(status(1), () => {
      if (disposeOnCheck) { flow.dispose(); return false; }
      return true;
    });
    disposeOnCheck = true;
    flow.discardUnauthorized();
    expect(flow.queuedBytes).toBe(0);
    expect(socket.sent).toEqual([]);
  });

  it("tracks ws and application-buffered bytes and drains in order", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: 4_096,
      slowClientTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });

    flow.send(toolUpdate(1, "first"));
    expect(flow.queuedBytes).toBeGreaterThan(0);
    expect(flow.bufferedBytes).toBe(socket.bufferedAmount + flow.queuedBytes);
    expect(socket.sent).toEqual([]);

    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([toolUpdate(1, "first")]);
    expect(flow.queuedBytes).toBe(0);

    socket.flush();
    expect(flow.bufferedBytes).toBe(0);
    flow.dispose();
  });

  it("treats ws null and undefined send callback values as success", () => {
    const socket = new FakeSocket();
    const onError = vi.fn();
    const flow = new OutboundFlowController(socket, { onError });

    flow.send(status(1));
    socket.flush(null);
    flow.send(status(2));
    socket.flush();

    expect(onError).not.toHaveBeenCalled();
    flow.dispose();
  });

  it("coalesces only adjacent cumulative tool updates and preserves status", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: 4_096,
      slowClientTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });

    flow.send(toolUpdate(1, "partial"));
    flow.send(toolUpdate(2, "complete partial output"));
    flow.send(textDelta(3));
    flow.send(status(4));

    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    expect(socket.sent).toEqual([toolUpdate(2, "complete partial output")]);

    socket.flush();
    socket.flush();
    expect(socket.sent).toEqual([
      toolUpdate(2, "complete partial output"),
      textDelta(3),
      status(4),
    ]);
    // The retained authoritative revision exposes the dropped revision as a
    // gap, causing the existing browser reducer to request a full snapshot.
    expect(socket.sent.map((message) => "revision" in message && message.revision)).toEqual([
      2,
      3,
      4,
    ]);
    expect(socket.closes).toEqual([]);
    flow.dispose();
  });

  it("keeps identical conversation/tool flow keys isolated by workspace ownership", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: 4_096,
      slowClientTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });
    const first = toolUpdate(1, "workspace one", "workspace-1");
    const second = toolUpdate(1, "workspace two", "workspace-2");

    flow.send(first);
    flow.send(second);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    socket.flush();

    expect(socket.sent).toEqual([first, second]);
    flow.dispose();
  });

  it("coalesces adjacent uncorrelated job snapshots but never run updates", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: 4_096,
      slowClientTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });
    const first: ServerMessage = { type: "jobs", jobs: [] };
    const latest: ServerMessage = { type: "jobs", jobs: [] };
    const summary = {
      id: "run-1", jobId: "job-1", trigger: "manual" as const, scheduledFor: 1,
      startedAt: 1, finishedAt: 2, status: "succeeded" as const, phase: "prompt" as const,
      errorCode: null, errorMessage: null, conversationId: "conversation-1", revision: 2,
      createdAt: 1, updatedAt: 2,
    };
    const terminal: ServerMessage = {
      type: "job.run.updated", jobId: "job-1", runId: "run-1", revision: 2, run: summary,
    };

    flow.send(first);
    flow.send(latest);
    flow.send(terminal);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    socket.flush();

    expect(socket.sent).toEqual([latest, terminal]);
    flow.dispose();
  });

  it("keeps queued history coalescing isolated by workspace", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: 4_096,
      slowClientTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });
    const first: ServerMessage = {
      type: "history",
      workspaceId: "workspace-1",
      conversations: [],
    };
    const second: ServerMessage = {
      type: "history",
      workspaceId: "workspace-2",
      conversations: [],
    };

    flow.send(first);
    flow.send(second);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    socket.flush();

    expect(socket.sent).toEqual([first, second]);
    flow.dispose();
  });

  it("coalesces adjacent uncorrelated recent pushes but never correlated recent responses", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: 4_096,
      slowClientTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });
    const counts = (conversations: number) => [{ workspaceId: "workspace-1", conversations }];
    const correlatedFirst: ServerMessage = { type: "user.history.recent", requestId: "r1", conversations: [], counts: counts(1) };
    const correlatedSecond: ServerMessage = { type: "user.history.recent", requestId: "r2", conversations: [], counts: counts(2) };
    const pushFirst: ServerMessage = { type: "user.history.recent", conversations: [], counts: counts(3) };
    const pushSecond: ServerMessage = { type: "user.history.recent", conversations: [], counts: counts(4) };
    const pushLatest: ServerMessage = { type: "user.history.recent", conversations: [], counts: counts(5) };

    flow.send(correlatedFirst);
    flow.send(correlatedSecond);
    flow.send(pushFirst);
    flow.send(pushSecond);
    flow.send(pushLatest);
    socket.bufferedAmount = 0;
    for (let round = 0; round < 5; round += 1) {
      vi.advanceTimersByTime(10);
      socket.flush();
    }

    expect(socket.sent).toEqual([correlatedFirst, correlatedSecond, pushLatest]);
    flow.dispose();
  });

  it("coalesces admin recent pushes only when adjacent", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: 4_096,
      slowClientTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });
    const push = (conversations: number): ServerMessage => ({
      type: "history.recent", conversations: [], counts: [{ workspaceId: "workspace-1", conversations }],
    });
    const first = push(1);
    const second = push(2);
    const between = status(1);
    const third = push(3);
    const latest = push(4);

    flow.send(first);
    flow.send(second);
    flow.send(between);
    flow.send(third);
    flow.send(latest);
    socket.bufferedAmount = 0;
    for (let round = 0; round < 5; round += 1) {
      vi.advanceTimersByTime(10);
      socket.flush();
    }

    expect(socket.sent).toEqual([second, between, latest]);
    flow.dispose();
  });

  it("drops uncorrelated recent pushes, not correlated responses, when the queue is full", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const push: ServerMessage = { type: "history.recent", conversations: [], counts: [] };
    const correlated: ServerMessage = { type: "history.recent", requestId: "r1", conversations: [], counts: [] };
    const bytes = (message: ServerMessage) => Buffer.byteLength(JSON.stringify(message));
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: bytes(push) + bytes(correlated) - 1,
      slowClientTimeoutMs: 1_000,
      pollIntervalMs: 10,
    });

    flow.send(push);
    // The queued uncorrelated push is discarded to make room for the correlated reply.
    flow.send(correlated);
    expect(socket.closes).toEqual([]);
    socket.bufferedAmount = 0;
    vi.advanceTimersByTime(10);
    socket.flush();

    expect(socket.sent).toEqual([correlated]);
    flow.dispose();
  });

  it("disconnects a persistently slow client without invoking application work", () => {
    vi.useFakeTimers();
    const socket = new FakeSocket();
    socket.bufferedAmount = 100;
    const applicationWork = vi.fn();
    const flow = new OutboundFlowController(socket, {
      highWaterBytes: 100,
      maxQueueBytes: 4_096,
      slowClientTimeoutMs: 50,
      pollIntervalMs: 10,
    });

    flow.send(status(1));
    applicationWork();
    vi.advanceTimersByTime(50);

    expect(socket.closes).toEqual([{
      code: SLOW_CLIENT_CLOSE_CODE,
      reason: SLOW_CLIENT_CLOSE_REASON,
    }]);
    expect(applicationWork).toHaveBeenCalledOnce();
    expect(flow.queuedBytes).toBe(0);
  });
});
