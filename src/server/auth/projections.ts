import { type Static, type TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";

import { AppError, ERROR_CODES } from "../../shared/errors.js";
import {
  RoleConfigResponseSchema,
  UserWorkspacesMessageSchema,
  WorkspacesMessageSchema,
  type PublicConfig,
  type RoleConfigResponse,
  type UserWorkspaceSummary,
  type UserWorkspacesMessage,
  type WorkspacesMessage,
} from "../../shared/protocol.js";
import type { WorkspaceRepository } from "../workspace-repository.js";
import type { AuthorizationService } from "./authorization.js";

export interface AuthorizedProjection<T> {
  readonly response: T;
  /** Invoke immediately before HTTP delivery or pass to AuthorizedOutbound. */
  readonly recheck: () => void;
}

export interface RoleProjectionsOptions {
  readonly authorization: AuthorizationService;
  readonly workspaces: Pick<WorkspaceRepository, "get">;
  /** Parent-owned public settings only. Never pass raw process configuration. */
  readonly config: () => PublicConfig;
}

function freeze(value: unknown): void {
  if (value && typeof value === "object") {
    for (const nested of Object.values(value)) freeze(nested);
    Object.freeze(value);
  }
}

/** Detach all nested values; never return live settings or repository objects. */
function snapshot<T extends TSchema>(schema: T, value: unknown): Static<T> {
  try {
    const copy: unknown = JSON.parse(JSON.stringify(value));
    if (!Value.Check(schema, copy)) throw new Error();
    freeze(copy);
    return copy;
  } catch {
    throw new AppError(ERROR_CODES.INTERNAL_ERROR);
  }
}

/**
 * Role-safe browser views, not yet production-mounted. A session handle from
 * AuthTransport is required; neither role nor workspace scope is client input.
 * User views are explicit allowlists, not full objects with fields deleted.
 * Every list, including an empty list, keeps its original collection receipt.
 */
export class RoleProjections {
  readonly #authorization: AuthorizationService;
  readonly #workspaces: Pick<WorkspaceRepository, "get">;
  readonly #config: () => PublicConfig;

  constructor(options: RoleProjectionsOptions) {
    this.#authorization = options.authorization;
    this.#workspaces = options.workspaces;
    this.#config = options.config;
  }

  config(sessionId: string): AuthorizedProjection<RoleConfigResponse> {
    const principal = this.#authorization.requirePrincipal(sessionId);
    const recheck = () => {
      const current = this.#authorization.requirePrincipal(sessionId);
      if (current !== principal) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
    };
    let response: RoleConfigResponse;
    try {
      const source = this.#config();
      // Do not serialize the full source for users, even temporarily. Nested
      // search fields are selected individually too; no aggregate diagnostics.
      const config = principal.role === "admin" ? source : {
        maxImages: source.maxImages,
        maxImageBytes: source.maxImageBytes,
        maxTotalImageBytes: source.maxTotalImageBytes,
        ...(source.search === undefined ? {} : { search: {
          mode: source.search.mode,
          available: source.search.available,
          state: source.search.state,
          rerankAvailable: source.search.rerankAvailable,
        } }),
        disclosures: ["remote_provider_execution", "administrator_data_grants"],
      };
      response = snapshot(RoleConfigResponseSchema, { role: principal.role, config });
    } catch {
      recheck();
      throw new AppError(ERROR_CODES.INTERNAL_ERROR);
    }
    recheck();
    return Object.freeze({ response, recheck });
  }

  workspaces(sessionId: string, requestId?: string): AuthorizedProjection<WorkspacesMessage | UserWorkspacesMessage> {
    const access = this.#authorization.requireWorkspaceListAccess(sessionId);
    const recheck = () => this.#authorization.recheckWorkspaceList(access);
    const summaries = access.workspaceIds.map((id) => {
      const summary = this.#workspaces.get(id);
      if (summary.id !== id) throw new AppError(ERROR_CODES.ACCESS_CHANGED);
      return summary;
    });
    const correlation = requestId === undefined ? {} : { requestId };
    let response: WorkspacesMessage | UserWorkspacesMessage;
    if (access.principal.role === "admin") {
      response = snapshot(WorkspacesMessageSchema, { type: "workspaces", ...correlation, workspaces: summaries });
    } else {
      const workspaces: UserWorkspaceSummary[] = summaries.map((summary) => {
        if (summary.effectiveSecurityProfile !== "workspace-sandboxed" || !summary.usable) {
          throw new AppError(ERROR_CODES.ACCESS_CHANGED);
        }
        return {
          id: summary.id,
          name: summary.name,
          available: summary.available,
          usable: summary.usable,
          securityProfile: "workspace-sandboxed",
          networkPolicy: summary.effectiveNetworkPolicy,
          capabilities: {
            httpTools: summary.effectiveHttpTools.length > 0,
            conversationHistory: summary.effectiveConversationTools.length > 0,
          },
          disclosures: ["remote_provider_execution", "administrator_data_grants",
            ...(summary.effectiveNetworkPolicy === "managed-egress" ? ["managed_egress" as const] : [])],
        };
      });
      response = snapshot(UserWorkspacesMessageSchema, { type: "user.workspaces", ...correlation, workspaces });
    }
    recheck();
    return Object.freeze({ response, recheck });
  }
}
