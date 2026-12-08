import type { UserConversationState } from "../../../shared/protocol.js";

/** Stable user-facing text for each server disclosure code. */
export const USER_DISCLOSURES: Record<UserConversationState["disclosures"][number], string> = {
  remote_provider_execution: "Conversation content may be sent to the configured model provider.",
  administrator_data_grants: "Administrator-configured tools and data grants may expose additional information to this workspace.",
  managed_egress: "Tools may send workspace content to administrator-approved external destinations.",
};
