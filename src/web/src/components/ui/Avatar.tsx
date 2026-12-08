import * as React from "react";

import { initials, stableHue } from "./hues.js";

export interface AvatarProps {
  readonly name: string;
  readonly hueKey: string;
  readonly size?: number;
  readonly className?: string;
}

export function Avatar({ name, hueKey, size, className }: AvatarProps) {
  return (
    <span
      className={className ? `avatar ${className}` : "avatar"}
      aria-hidden="true"
      style={{ backgroundColor: stableHue(hueKey), ...(size === undefined ? {} : { width: size, height: size }) }}
    >
      {initials(name)}
    </span>
  );
}

export function WorkspaceTile({ name, id }: { readonly name: string; readonly id: string }) {
  return (
    <span className="workspace-tile" aria-hidden="true" style={{ backgroundColor: stableHue(id) }}>
      {initials(name)}
    </span>
  );
}
