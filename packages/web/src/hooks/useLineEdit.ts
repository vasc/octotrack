import { contracts } from "@octotrack/core/contracts";
import type { Line } from "@octotrack/core/schemas";
import { useState } from "react";
import type { LineEdit } from "../components/lines/LineEditSheet.tsx";
import { useOpMutation } from "./useOp.ts";
import { useRepos } from "./useRepos.ts";

/** What of an edit went in the first change, as the sheet says it when the second one fails. */
function savedWords(edit: LineEdit): string {
  if (edit.title !== undefined && edit.repos !== undefined) return "The title and repos";
  return edit.title === undefined ? "The repos" : "The title";
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Editing a line's own words from its page: the sheet open or not, the repos to pick from while it is, and saving what
 * changed. The title and repos go in one change and the done when in its own, which the developer sets directly; the
 * sheet closes once both took, and says which one did when only the first did.
 */
export function useLineEdit(line: Line) {
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const all = useRepos({ enabled: editing });
  const update = useOpMutation(contracts.lineUpdate);
  const doneWhen = useOpMutation(contracts.lineDoneWhen);
  const close = () => {
    setEditing(false);
    setFailed(null);
  };
  const save = async (edit: LineEdit) => {
    setBusy(true);
    setFailed(null);
    const first = edit.title !== undefined || edit.repos !== undefined;
    try {
      if (first) {
        await update.mutateAsync({
          ref: line.ref,
          ...(edit.title === undefined ? {} : { title: edit.title }),
          ...(edit.repos === undefined ? {} : { repos: edit.repos }),
        });
      }
    } catch (error) {
      setFailed(`Not saved: ${message(error)}`);
      setBusy(false);
      return;
    }
    try {
      if (edit.doneWhen !== undefined) await doneWhen.mutateAsync({ ref: line.ref, doneWhen: edit.doneWhen });
      close();
    } catch (error) {
      setFailed(
        first
          ? `${savedWords(edit)} saved; done when not saved: ${message(error)}`
          : `Not saved: ${message(error)}`,
      );
    } finally {
      setBusy(false);
    }
  };
  return {
    /** Every repo here, and each one's name, to pick from. */
    repos: all.repos,
    repoNames: all.repoNames,
    /** The repos are still loading, or could not load. */
    reposLoading: all.loading,
    reposError: all.error,
    retryRepos: all.retry,
    editing,
    open: () => setEditing(true),
    close,
    save: (edit: LineEdit) => void save(edit),
    busy,
    failed,
  };
}
