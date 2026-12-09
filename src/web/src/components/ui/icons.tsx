import * as React from "react";

const paths = {
  chat: <path d="M5.75 5.25h12.5a2.5 2.5 0 0 1 2.5 2.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.75 3.5v-3.5a2 2 0 0 1-2-2v-7.5a2.5 2.5 0 0 1 2.5-2.5Z" />,
  clock: <><circle cx="12" cy="12" r="8.75" /><path d="M12 7.25v5.15l3.4 2.1" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.75" /><path d="m15.5 15.5 5 5" /></>,
  fork: <><circle cx="6" cy="5" r="2" /><circle cx="18" cy="5" r="2" /><circle cx="12" cy="19" r="2" /><path d="M6 7v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7M12 12v5" /></>,
  rewind: <><path d="M3 12a9 9 0 1 0 3-6.7L3 8" /><path d="M3 3v5h5" /></>,
  image: <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="m21 16-5-5-9 9" /></>,
  chevron: <path d="m6 9 6 6 6-6" />,
  pencil: <path d="M4 20h4L19 9l-4-4L4 16z" />,
  stop: <rect x="6" y="6" width="12" height="12" rx="2" />,
  queue: <path d="M4 6h16M4 12h10M4 18h7M17 15l3 3-3 3" />,
  plus: <path d="M12 5v14M5 12h14" />,
  info: <><circle cx="12" cy="12" r="8.75" /><path d="M12 11v5.5M12 7.75v.5" /></>,
  shield: <><path d="M12 3 4.5 6v5.5c0 4.6 3.1 8.2 7.5 9.5 4.4-1.3 7.5-4.9 7.5-9.5V6z" /><path d="m9 12 2 2 4-4" /></>,
  panel: <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></>,
} satisfies Record<string, React.ReactNode>;

export type IconName = keyof typeof paths;
export const iconNames = Object.keys(paths) as IconName[];

export interface IconProps {
  readonly name: IconName;
  readonly className?: string;
  readonly size?: number;
}

export function Icon({ name, className, size }: IconProps) {
  return (
    <svg
      className={className ? `icon ${className}` : "icon"}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
      {...(size === undefined ? {} : { width: size, height: size })}
    >
      {paths[name]}
    </svg>
  );
}
