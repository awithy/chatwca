import { Value } from "@sinclair/typebox/value";
import { useEffect, useMemo, useRef, useState } from "react";

import { RoleConfigResponseSchema, type RoleConfigResponse } from "../../shared/protocol.js";
import { browserAuth } from "./api/auth.js";
import { AuthShell, type AuthenticatedContext } from "./components/AuthShell.js";
import { UserConversationsPage } from "./components/UserConversationsPage.js";
import { useChatSocket } from "./api/index.js";
import { useGlobalSearch } from "./api/search.js";
import { GlobalSearchPage } from "./components/GlobalSearchPage.js";
import type { SearchMessageTarget } from "./components/MessageTimeline.js";
import { AppShell } from "./components/AppShell.js";
import { AppSidebar, type AppSection } from "./components/AppSidebar.js";
import { ConversationsPage, type ServerStatus } from "./components/ConversationsPage.js";
import { MembershipEditor } from "./components/MembershipEditor.js";
import { RecentConversations } from "./components/RecentConversations.js";
import { WorkspaceList } from "./components/WorkspaceList.js";
import { JumpSwitcher, useJumpSwitcher } from "./components/JumpSwitcher.js";
import { JobsPage } from "./components/jobs/JobsPage.js";
import type { JumpSectionEntry } from "./components/jump-items.js";
import { mergeRecentConversations, recentHistorySource, sidebarRecentConversations } from "./components/recent-conversations.js";
import { useConversationController } from "./components/useConversationController.js";

const JUMP_CONVERSATION_SOURCE_LIMIT = 50;

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function App() {
  return <AuthShell>{(auth) => <AuthenticatedApp {...auth} />}</AuthShell>;
}

function AuthenticatedApp({ session, signOut }: AuthenticatedContext) {
  const [roleConfig, setRoleConfig] = useState<RoleConfigResponse | null>(null);
  const [section, setSection] = useState<AppSection>("conversations");
  const [server, setServer] = useState<ServerStatus>({});
  const { client, state } = useChatSocket({
    role: session.user.role,
    autoSelectWorkspace: session.user.role === "user",
    onAuthenticationRequired: browserAuth.invalidate,
    onAccessChanged: browserAuth.accessChanged,
    beforeReconnect: async () => { await browserAuth.check(); return browserAuth.getState().status === "authenticated"; },
  });
  // Configured mode, not transient readiness, controls navigation.
  const searchEnabled = roleConfig?.config.search?.mode === "optional";
  const search = useGlobalSearch(searchEnabled, section === "search");
  const [searchTarget, setSearchTarget] = useState<SearchMessageTarget | null>(null);
  const navigationRevision = useRef(0);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const controller = useConversationController(client, state);
  const jump = useJumpSwitcher();
  const [pendingSearch, setPendingSearch] = useState<string | null>(null);
  // Jump keeps broader coverage independently of the shared sidebar listing.
  const jumpConversations = useMemo(() => mergeRecentConversations(
    recentHistorySource(
      state.recent?.conversations,
      state.historyWorkspaceId === state.selectedWorkspaceId ? state.history : [],
    ),
    Object.values(state.conversations).map((projection) => projection.conversation),
    JUMP_CONVERSATION_SOURCE_LIMIT,
  ), [state.conversations, state.history, state.historyWorkspaceId, state.recent, state.selectedWorkspaceId]);
  const recent = useMemo(() => sidebarRecentConversations(
    state.recent?.conversations,
    state.historyWorkspaceId === state.selectedWorkspaceId ? state.history : [],
    Object.values(state.conversations).map((projection) => projection.conversation),
  ), [state.conversations, state.history, state.historyWorkspaceId, state.recent, state.selectedWorkspaceId]);
  function navigate(next: AppSection): void {
    navigationRevision.current += 1;
    client.cancelRecentConversationNavigation();
    setSearchTarget(null);
    setSection(next);
  }

  // Submit a Jump to… search once the Search page is active: activating the page aborts in-flight queries.
  useEffect(() => {
    if (pendingSearch === null || section !== "search") return;
    setPendingSearch(null);
    void search.submit(pendingSearch);
  }, [pendingSearch, section]);

  useEffect(() => {
    const abortController = new AbortController();
    void Promise.all([
      browserAuth.json("/api/health", { signal: abortController.signal }),
      browserAuth.json("/api/config", { signal: abortController.signal }),
    ]).then(([healthValue, config]) => {
      if (abortController.signal.aborted) return;
      if (!healthValue || typeof healthValue !== "object" || !("ready" in healthValue) || typeof healthValue.ready !== "boolean") throw new Error("The ChatWCA server returned invalid readiness.");
      const health = { ready: healthValue.ready };
      if (!Value.Check(RoleConfigResponseSchema, config) || config.role !== session.user.role) throw new Error("The ChatWCA server returned invalid role configuration.");
      setRoleConfig(config);
      setServer({ health, ...(config.role === "admin" ? { config: config.config } : {}) });
    }).catch((error: unknown) => {
      if (!abortController.signal.aborted) setServer({ error: errorMessage(error, "Unable to reach the server.") });
    });
    return () => abortController.abort();
  }, []);

  async function openRun(jobId: string, runId: string): Promise<void> {
    navigate("jobs");
    client.selectJob(jobId);
    client.selectJobRun(runId);
    await Promise.allSettled([client.loadJobRuns(jobId), client.loadJobRun(jobId, runId)]);
  }

  if (session.user.role === "user") {
    return <UserConversationsPage client={client} chat={state} config={roleConfig?.role === "user" ? roleConfig.config : undefined} error={server.error} user={session.user} onSignOut={signOut} />;
  }

  const connected = state.connection === "connected";
  const selectedWorkspace = state.workspaces.find((workspace) => workspace.id === state.selectedWorkspaceId) ?? null;
  const sidebar = (
    <AppSidebar
      user={session.user}
      connection={state.connection}
      section={section}
      jobCount={state.jobs.length}
      searchEnabled={searchEnabled}
      onNavigate={navigate}
      onSignOut={signOut}
      onJump={jump.open}
    >
      <RecentConversations
        conversations={recent}
        workspaces={state.workspaces}
        selectedConversationId={section === "conversations" ? state.selectedConversationId : null}
        selectedWorkspace={selectedWorkspace}
        disabled={controller.pendingAction !== null}
        onOpen={(conversation) => {
          setSidebarOpen(false);
          navigate("conversations");
          controller.openRecentConversation(conversation.summary);
        }}
        onShowAll={() => {
          setSidebarOpen(false);
          navigate("conversations");
          controller.setConversationError(null);
          client.selectConversation(null);
        }}
      />
      <WorkspaceList
        workspaces={state.workspaces}
        selectedWorkspaceId={state.selectedWorkspaceId}
        counts={state.recent?.counts}
        {...(connected ? { membershipEditor: (workspace) => {
          const current = state.workspaces.find((candidate) => candidate.id === workspace.id);
          return current ? <MembershipEditor key={current.id} client={client} workspace={current} /> : null;
        } } : {})}
        liveWorkspaceIds={new Set(Object.values(state.conversations).map((projection) => projection.conversation.workspaceId))}
        connected={connected}
        actionPending={controller.pendingAction !== null}
        publicSandboxConfig={server.config?.sandbox}
        publicManagedEgressConfig={server.config?.managedEgress}
        publicHttpTools={server.config?.httpTools}
        publicSearchConfig={server.config?.search}
        onSelectWorkspace={(workspaceId) => {
          setSidebarOpen(false);
          navigate("conversations");
          void controller.changeWorkspace(workspaceId).catch(() => undefined);
        }}
        onCreateWorkspace={controller.createWorkspace}
        onUpdateWorkspace={controller.updateWorkspace}
        onRemoveWorkspace={controller.removeWorkspace}
      />
    </AppSidebar>
  );

  const jumpSections: JumpSectionEntry[] = [
    { id: "conversations", label: "Conversations" },
    { id: "jobs", label: "Jobs" },
    ...(searchEnabled ? [{ id: "search" as const, label: "Search" }] : []),
  ];

  return (
    <AppShell sidebar={sidebar} sidebarOpen={sidebarOpen} onSidebarOpenChange={setSidebarOpen}>
        {jump.isOpen && (
          <JumpSwitcher
            conversations={jumpConversations}
            workspaces={state.workspaces}
            sections={jumpSections}
            searchEnabled={searchEnabled}
            returnFocusRef={jump.returnFocusRef}
            onClose={jump.close}
            onSelect={(option) => {
              setSidebarOpen(false);
              switch (option.kind) {
                case "conversation":
                  if (controller.pendingAction !== null) return;
                  navigate("conversations");
                  controller.openRecentConversation(option.conversation.summary);
                  return;
                case "workspace":
                  if (controller.pendingAction !== null) return;
                  navigate("conversations");
                  void controller.changeWorkspace(option.workspace.id).catch(() => undefined);
                  return;
                case "section":
                  navigate(option.section);
                  return;
                case "search":
                  navigate("search");
                  setPendingSearch(option.query);
                  return;
              }
            }}
          />
        )}
        {section === "conversations" ? (
          <ConversationsPage
            client={client}
            chat={state}
            server={server}
            controller={controller}
            onOpenJobRun={(jobId, runId) => void openRun(jobId, runId)}
            searchTarget={searchTarget}
            {...(searchEnabled ? { onOpenSearch: () => navigate("search") } : {})}
          />
        ) : section === "search" ? (
          <GlobalSearchPage search={search} rerankAvailable={server.config?.search?.rerankAvailable ?? false} workspaces={state.workspaces}
            connected={connected}
            onOpenResult={async (result, excerpt) => {
              const revision = navigationRevision.current;
              const opened = await client.openGeneratedConversation(result.workspaceId, result.sessionId);
              if (opened && revision === navigationRevision.current) {
                setSearchTarget({ conversationId: result.sessionId, entryId: excerpt.entryId });
                setSection("conversations");
              }
              return opened;
            }}
          />
        ) : (
          <JobsPage
            client={client}
            state={state}
            config={server.config}
            onOpenConversation={async (workspaceId, conversationId) => {
              const opened = await client.openGeneratedConversation(workspaceId, conversationId);
              if (opened) navigate("conversations");
              return opened;
            }}
          />
        )}
    </AppShell>
  );
}
