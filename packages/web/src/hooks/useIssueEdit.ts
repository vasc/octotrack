import { contracts } from "@octotrack/core/contracts";
import type { Issue } from "@octotrack/core/schemas";
import { useState } from "react";
import type { IssueEdit } from "../components/entity/IssueEditSheet.tsx";
import { isTask } from "../lib/tasks.ts";
import { useOpMutation } from "./useOp.ts";

/**
 * Editing an issue or a task from its panel: the sheet open or not, and saving what changed. An open task changes
 * through task.update, which knows its place and what to send back; any other issue through issue.update.
 */
export function useIssueEdit(issue: Issue) {
  const [editing, setEditing] = useState(false);
  const task = useOpMutation(contracts.taskUpdate);
  const other = useOpMutation(contracts.issueUpdate);
  const open = issue.status !== "done" && issue.status !== "cancelled";
  const pending = task.isPending || other.isPending;
  const error = task.error ?? other.error;
  const close = () => {
    setEditing(false);
    task.reset();
    other.reset();
  };
  const save = (edit: IssueEdit) => {
    const onSuccess = () => setEditing(false);
    if (isTask(issue) && open) {
      task.mutate({ ref: issue.ref, ...edit }, { onSuccess });
      return;
    }
    other.mutate(
      {
        refs: [issue.ref],
        ...(edit.title === undefined ? {} : { title: edit.title }),
        ...(edit.body === undefined ? {} : { body: edit.body }),
      },
      { onSuccess },
    );
  };
  return {
    editing,
    open: () => setEditing(true),
    close,
    save,
    busy: pending,
    failed: error === null ? null : `Not saved: ${error.message}`,
  };
}
