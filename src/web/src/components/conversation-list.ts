/** Keep the selected workspace's newest sessions first without mutating state. */
export function orderConversations<T extends { readonly id: string; readonly modifiedAt: number }>(
  conversations: readonly T[],
): T[] {
  return [...conversations].sort((left, right) => {
    const modified = right.modifiedAt - left.modifiedAt;
    return modified === 0 ? left.id.localeCompare(right.id) : modified;
  });
}

export function conversationTitle(conversation: { readonly title: string }): string {
  const title = conversation.title.trim();
  return title.length > 0 ? title : "Untitled conversation";
}
