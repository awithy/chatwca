import { AppError, ERROR_CODES } from "../../shared/errors.js";
import type { PublicConfig } from "../../shared/protocol.js";
import type { ConversationRegistry } from "../conversation-registry.js";
import type { JobService } from "../job-service.js";
import type { MembershipRepository } from "../membership-repository.js";
import type { SessionHistory } from "../session-history.js";
import type { RecentConversationIndex } from "../recent-index.js";
import type { WorkspaceRepository } from "../workspace-repository.js";
import { AbortCommandExecutor } from "./abort-command.js";
import type { AccountDirectory } from "./accounts.js";
import { AuthorizationService } from "./authorization.js";
import { CloseCommandExecutor } from "./close-command.js";
import { CommandAuthorization } from "./commands.js";
import type { AuthConfig } from "./config.js";
import { CreateCommandExecutor } from "./create-command.js";
import { GuardedDispatcher, type GuardedExecutor, type GuardedExecutors } from "./dispatcher.js";
import { ForkCommandExecutor } from "./fork-command.js";
import { HistoryCommandExecutor, RecentHistoryExecutor } from "./history-commands.js";
import { JobCommandExecutor } from "./job-commands.js";
import { LiveCommandExecutor } from "./live-commands.js";
import type { LoginVerifier } from "./login.js";
import { MembershipCommandExecutor } from "./membership-commands.js";
import { OpenCommandExecutor } from "./open-command.js";
import { PromptCommandExecutor } from "./prompt-commands.js";
import { RoleProjections } from "./projections.js";
import { RewindCommandExecutor } from "./rewind-command.js";
import type { SessionService } from "./sessions.js";
import { WorkspaceCommandExecutor } from "./workspace-commands.js";

export interface ServerSecurity {
  readonly config: Readonly<AuthConfig>;
  readonly accounts: AccountDirectory;
  readonly sessions: SessionService;
  readonly login: Pick<LoginVerifier, "authenticate">;
  readonly memberships: MembershipRepository;
}
export function createAuthorizationGraph(options: {
  readonly security: ServerSecurity;
  readonly registry: ConversationRegistry;
  readonly history: SessionHistory;
  readonly recent?: Pick<RecentConversationIndex, "list">;
  readonly workspaces: WorkspaceRepository;
  readonly jobs?: JobService;
  readonly sandboxReady: () => boolean;
  readonly config: () => PublicConfig;
  readonly refreshSearch: (request: { readonly workspaceId?: string }) => void;
  readonly onWorkspacesChanged: () => void;
}) {
  const { security, registry, history, workspaces } = options;
  if (!security?.accounts || !security.sessions || !security.login || !security.memberships || !security.config || !registry || !history || !workspaces) {
    throw new Error("Authenticated server dependencies required");
  }
  const authorization = new AuthorizationService({ ...security, registry, history, workspaces, sandboxReady: options.sandboxReady });
  const commands = new CommandAuthorization({ authorization, registry });
  const projections = new RoleProjections({ authorization, workspaces, config: options.config });
  const workspace = new WorkspaceCommandExecutor({ commands, registry, workspaces, projections,
    refreshSearch: options.refreshSearch, onWorkspacesChanged: options.onWorkspacesChanged });
  const membership = new MembershipCommandExecutor({ commands, authorization });
  const histories = new HistoryCommandExecutor({ commands, history, workspaces });
  const recent = new RecentHistoryExecutor({ commands, workspaces,
    recent: options.recent ?? { list: () => ({ conversations: [], counts: [] }) } });
  const live = new LiveCommandExecutor({ commands, registry });
  const create = new CreateCommandExecutor({ commands, registry });
  const open = new OpenCommandExecutor({ commands, registry });
  const close = new CloseCommandExecutor({ commands, registry });
  const fork = new ForkCommandExecutor({ commands, registry });
  const rewind = new RewindCommandExecutor({ commands, registry, history, workspaces });
  const prompt = new PromptCommandExecutor({ commands, registry });
  const abort = new AbortCommandExecutor({ commands, registry });
  const jobs: GuardedExecutor = options.jobs ? new JobCommandExecutor({ commands, jobs: options.jobs }) : {
    async execute(admission) { commands.recheck(admission); throw new AppError(ERROR_CODES.FORBIDDEN); },
  };
  const executors: GuardedExecutors = {
    "workspace.create": workspace, "workspace.update": workspace, "workspace.delete": workspace,
    "workspace.members.list": membership, "workspace.members.replace": membership,
    "history.list": histories, "history.recent": recent, "conversation.delete": histories,
    "conversation.create": create, "conversation.open": open, "conversation.close": close,
    "conversation.state": live, "conversation.rename": live,
    "conversation.fork": fork, "conversation.rewind": rewind,
    "prompt.submit": prompt, "prompt.steer": prompt, "prompt.followUp": prompt, "conversation.abort": abort,
    "job.list": jobs, "job.create": jobs, "job.update": jobs, "job.delete": jobs,
    "job.run": jobs, "job.abort": jobs, "job.runs": jobs, "job.run.state": jobs,
  };
  return { authorization, commands, projections, dispatcher: new GuardedDispatcher(commands, projections, executors) };
}
