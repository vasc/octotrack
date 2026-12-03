import type { ReactNode } from "react";
import { Mark } from "./Badge.tsx";
import type { IconName } from "./Icon.tsx";

/**
 * A few words set apart on a soft ground in a tone: what an agent recommends, in the attention colour; why to step in,
 * in the warm one, with what to do under it; a queue its agents held, quiet. Its lead is the word in that tone, the rest
 * in ink.
 */
export function Callout({
  tone = "attention",
  mark,
  lead,
  actions,
  children,
}: {
  /** Attention for what needs you, warn for what is stuck, quiet for a fact that waits on nobody here. */
  tone?: "attention" | "warn" | "quiet";
  /** Status's mark before the lead, so the tone never rests on colour alone: the triangle for stepping in. */
  mark?: IconName;
  lead: string;
  /** What to do about it, under the words. */
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="ui-callout" data-tone={tone}>
      <p className="ui-callout-text">
        {mark === undefined ? null : <Mark tone={tone === "quiet" ? "neutral" : tone} icon={mark} />}
        <b>{lead}</b> {children}
      </p>
      {actions}
    </div>
  );
}
