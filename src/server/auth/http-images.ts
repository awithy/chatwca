import type { Express, Request, Response } from "express";
import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { ConversationImage, ConversationImageOwner } from "../conversation-images.js";
import type { AuthorizationService } from "./authorization.js";
import { AuthTransportError, type AuthTransport } from "./transport.js";

export interface AuthorizedImageRoutesOptions {
  readonly transport: AuthTransport;
  readonly authorization: AuthorizationService;
  readonly images: ConversationImageOwner;
}

const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/u;
const MIME_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
function notFound(response: Response): void { response.status(404).json({ error: { code: "not_found" } }); }
function failure(response: Response, error: unknown): void {
  if (error instanceof AuthTransportError) { response.status(error.status).json({ error: { code: error.code } }); return; }
  if (error instanceof AppError && error.code === ERROR_CODES.AUTHENTICATION_REQUIRED) {
    response.status(401).json({ error: { code: "authentication_required" } }); return;
  }
  // Ownership, missing bytes, native errors, path admission and access changes
  // deliberately have the same response. No filenames or worker diagnostics.
  notFound(response);
}
function validImage(image: ConversationImage | undefined): image is ConversationImage {
  return image !== undefined && MIME_TYPES.has(image.mimeType) && Buffer.isBuffer(image.data);
}

/** Mount after transport.api. An unadmitted Request can never reach image IO. */
export function mountAuthorizedImageRoutes(app: Express, options: AuthorizedImageRoutesOptions): void {
  const { transport, authorization, images } = options;
  const run = async (request: Request, response: Response, message: boolean): Promise<void> => {
    response.set({ "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" });
    let recheck: (() => void) | undefined;
    try {
      const session = transport.requireRequestSession(request);
      const conversationId = request.params.conversationId;
      const workspaceId = request.query.workspaceId;
      if (typeof conversationId !== "string" || !IDENTIFIER.test(conversationId) ||
        (workspaceId !== undefined && (typeof workspaceId !== "string" || !IDENTIFIER.test(workspaceId)))) {
        notFound(response); return;
      }
      const filePath = request.query.path;
      const entryId = request.params.entryId;
      const rawIndex = request.params.imageIndex;
      if (message ? typeof entryId !== "string" || !IDENTIFIER.test(entryId) || typeof rawIndex !== "string" ||
        !/^(0|[1-9]\d{0,15})$/u.test(rawIndex) || !Number.isSafeInteger(Number(rawIndex)) :
        typeof filePath !== "string" || filePath.length === 0 || Buffer.byteLength(filePath) > 4096 || filePath.includes("\0")) {
        notFound(response); return;
      }
      const access = await authorization.requireConversationAccess(session.id, conversationId, workspaceId as string | undefined);
      recheck = () => { transport.requireRequestSession(request); authorization.recheck(access); };
      recheck();
      // Ownership precedes all content IO. The same original receipt is threaded
      // through descriptor/protected-path/worker boundaries, never a fresh grant.
      const image = message
        ? images.getImage(conversationId, entryId as string, Number(rawIndex), { recheck })
        : await images.getWorkspaceImage(conversationId, filePath as string, { recheck });
      if (request.aborted || response.destroyed) return;
      recheck();
      if (!validImage(image)) { notFound(response); return; }
      // No async gap between the final original check, headers and HTTP bytes.
      recheck();
      response.set({
        "Content-Type": image.mimeType,
        "Content-Length": String(image.data.byteLength),
        "Content-Disposition": "inline",
      });
      response.send(image.data);
    } catch (error) {
      if (request.aborted || response.destroyed) return;
      try { transport.requireRequestSession(request); recheck?.(); } catch (changed) { error = changed; }
      failure(response, error);
    }
  };
  app.get("/api/conversations/:conversationId/workspace-images", (request, response) => run(request, response, false));
  app.get("/api/conversations/:conversationId/messages/:entryId/images/:imageIndex", (request, response) => run(request, response, true));
}
