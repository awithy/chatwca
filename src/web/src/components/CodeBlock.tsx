import * as React from "react";
import type { ExtraProps } from "react-markdown";

async function copyText(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return;
    } catch {
      // Try the legacy path when clipboard permissions are unavailable.
    }
  }

  // Plain HTTP LAN deployments do not have the secure-context Clipboard API.
  const activeElement = document.activeElement;
  const selection = window.getSelection();
  const ranges = selection === null ? [] : Array.from(
    { length: selection.rangeCount }, (_, index) => selection.getRangeAt(index),
  );
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0";
  document.body.append(textarea);
  try {
    textarea.select();
    if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
  } finally {
    textarea.remove();
    if (activeElement instanceof HTMLElement) activeElement.focus({ preventScroll: true });
    if (selection !== null) {
      selection.removeAllRanges();
      for (const range of ranges) selection.addRange(range);
    }
  }
}

const LANGUAGE_PREFIX = "language-";
const DIFF_LANGUAGES = new Set(["diff", "patch"]);

/** Returns `xyz` from a `language-xyz` class, or undefined. */
export function codeLanguage(className: unknown): string | undefined {
  if (typeof className !== "string") return undefined;
  const token = className.split(/\s+/).find((name) => name.startsWith(LANGUAGE_PREFIX));
  const language = token?.slice(LANGUAGE_PREFIX.length);
  return language === undefined || language === "" ? undefined : language;
}

function diffLineClass(line: string): string {
  if (line.startsWith("+++") || line.startsWith("---")) return "diff-line diff-hunk";
  if (line.startsWith("@@")) return "diff-line diff-hunk";
  if (line.startsWith("+")) return "diff-line diff-add";
  if (line.startsWith("-")) return "diff-line diff-del";
  return "diff-line";
}

/** Splits diff text into line spans; each span keeps its trailing newline so textContent is unchanged. */
export function DiffLines({ text }: { readonly text: string }) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return <>{lines.map((line, index) => <span key={index} className={diffLineClass(line)}>{line}</span>)}</>;
}

interface CodeElementProps {
  readonly className?: unknown;
  readonly children?: React.ReactNode;
}

function codeChild(children: React.ReactNode): React.ReactElement<CodeElementProps> | undefined {
  const items = React.Children.toArray(children);
  if (items.length !== 1) return undefined;
  const [child] = items;
  return React.isValidElement<CodeElementProps>(child) ? child : undefined;
}

function plainText(children: React.ReactNode): string | undefined {
  const items = React.Children.toArray(children);
  return items.every((item) => typeof item === "string") ? items.join("") : undefined;
}

export function CodeBlock({
  children,
  node: _node,
  ...props
}: React.ComponentPropsWithoutRef<"pre"> & ExtraProps) {
  const preRef = React.useRef<HTMLPreElement>(null);
  const [status, setStatus] = React.useState<"idle" | "copied" | "failed">("idle");

  React.useEffect(() => {
    if (status === "idle") return;
    const timer = window.setTimeout(() => setStatus("idle"), 2_000);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copy() {
    const text = preRef.current?.textContent;
    if (text === undefined || text === null) return;
    try {
      await copyText(text);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  }

  const code = codeChild(children);
  const language = codeLanguage(code?.props.className);
  let content = children;
  if (code !== undefined && language !== undefined && DIFF_LANGUAGES.has(language.toLowerCase())) {
    const text = plainText(code.props.children);
    if (text !== undefined) content = React.cloneElement(code, undefined, <DiffLines text={text} />);
  }

  return (
    <div className="code-block">
      <div className="code-block-toolbar">
        {language === undefined ? null : <span className="code-block-language">{language}</span>}
        <span className="code-copy-status" role="status">
          {status === "copied" ? "Copied!" : status === "failed" ? "Copy failed. Select and copy manually." : ""}
        </span>
        <button type="button" className="btn ghost code-copy-button" aria-label="Copy code" onClick={() => void copy()}>
          Copy
        </button>
      </div>
      <pre {...props} ref={preRef}>{content}</pre>
    </div>
  );
}
