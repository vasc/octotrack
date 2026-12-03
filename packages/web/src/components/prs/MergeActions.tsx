import type { QueueEntry } from "@octotrack/core/schemas";
import { Actions } from "../ui/Actions.tsx";
import { Button, ButtonLink } from "../ui/Button.tsx";

/**
 * What the developer does with an entry its agent says is ready: Open in GitHub, the main way, where they merge; and
 * Merge beside it, through gh with the repo's method, never automatic and off while GitHub won't merge it (D20).
 */
export function MergeActions({
  entry,
  merging,
  onMerge,
}: {
  entry: QueueEntry;
  merging: boolean;
  onMerge(ref: string): void;
}) {
  return (
    <Actions>
      <Button
        disabled={entry.github.merges === "no"}
        busy={merging ? "Merging…" : undefined}
        onClick={() => onMerge(entry.pr.ref)}
      >
        Merge
      </Button>
      <ButtonLink variant="primary" href={entry.pr.url}>
        Open in GitHub
      </ButtonLink>
    </Actions>
  );
}
