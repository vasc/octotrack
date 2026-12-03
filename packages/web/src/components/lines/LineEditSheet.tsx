import type { Line } from "@octotrack/core/schemas";
import { type ReactNode, useState } from "react";
import { stillNeeds } from "../../lib/format.ts";
import { Actions } from "../ui/Actions.tsx";
import { Button } from "../ui/Button.tsx";
import { Chips } from "../ui/Chips.tsx";
import { Field } from "../ui/Field.tsx";
import { NotDone } from "../ui/NotDone.tsx";
import { Note } from "../ui/Note.tsx";
import { Sheet } from "../ui/Sheet.tsx";

/** What an edit changes: only what was changed is given. */
export interface LineEdit {
  title?: string;
  doneWhen?: string;
  repos?: string[];
}

function sameRepos(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((repo) => b.includes(repo));
}

/** The changes between the line as it was opened and the sheet as it stands, or nothing when it is unchanged. */
function changesOf(line: Line, title: string, doneWhen: string, repos: readonly string[]): LineEdit {
  return {
    ...(title.trim() === line.title ? {} : { title: title.trim() }),
    ...(doneWhen.trim() === line.doneWhen ? {} : { doneWhen: doneWhen.trim() }),
    ...(sameRepos(repos, line.repos) ? {} : { repos: [...repos] }),
  };
}

/**
 * A line's own words, changed: its title, when it is done, and the repos it works in. It opens on the line as it is
 * and saves only what was changed since, so a change someone else made meanwhile is never undone. A line agents are
 * working on keeps a repo; any other may name none, and is the developer's own once it starts with none.
 */
export function LineEditSheet({
  line,
  repos,
  repoNames = {},
  reposStatus,
  busy,
  failed,
  onSave,
  onCancel,
}: {
  line: Line;
  /** Every repo here, by key, to pick from. */
  repos: readonly string[];
  /** Each repo's name by its key: a chip leads with the name, its key after it, small. */
  repoNames?: Readonly<Record<string, string>>;
  /** The repos are loading or failed: said under the repos, the line's own still there to keep or take off. */
  reposStatus?: ReactNode;
  busy: boolean;
  /** What the last save did not do, and why; the words typed stay. */
  failed: string | null;
  onSave(edit: LineEdit): void;
  onCancel(): void;
}) {
  // The line as it was when the sheet opened: what was changed is measured from it, not from the line as it is now.
  const [opened] = useState(line);
  const [title, setTitle] = useState(line.title);
  const [doneWhen, setDoneWhen] = useState(line.doneWhen);
  const [picked, setPicked] = useState<readonly string[]>(line.repos);
  const mayBeBare = !(line.state === "working" && line.ownedBy === null);
  const needs = stillNeeds([
    title.trim() === "" ? "a title" : null,
    doneWhen.trim() === "" ? "done when" : null,
    mayBeBare || picked.length > 0 ? null : "a repo",
  ]);
  const edit = changesOf(opened, title, doneWhen, picked);
  const ready = needs === null && Object.keys(edit).length > 0 && !busy;
  const save = () => {
    if (ready) onSave(edit);
  };
  const toggle = (repo: string) =>
    setPicked(picked.includes(repo) ? picked.filter((other) => other !== repo) : [...picked, repo]);
  // A repo the line names that is not listed here any more still shows, so it can be taken off.
  const choices = [...repos, ...opened.repos.filter((repo) => !repos.includes(repo))];
  return (
    <Sheet
      title="Edit the line"
      subtitle={line.ref}
      onClose={onCancel}
      actions={
        <Actions>
          <Button variant="primary" disabled={!ready} onClick={save}>
            {busy ? "Saving…" : "Save"}
          </Button>
          {needs === null ? null : <Note>{needs}</Note>}
          {failed === null ? null : <NotDone>{failed}</NotDone>}
        </Actions>
      }
    >
      <Field label="Title" value={title} onChange={setTitle} onSubmit={save} autoFocus />
      <Field label="Done when" value={doneWhen} onChange={setDoneWhen} multiline />
      <Chips
        label="Repos it works in"
        chips={[
          ...choices.map((repo) => ({
            key: repo,
            label: repoNames[repo] ?? repo,
            ...(repoNames[repo] === undefined || repoNames[repo] === repo ? {} : { note: repo }),
            checked: picked.includes(repo),
            onToggle: () => toggle(repo),
          })),
          ...(mayBeBare
            ? [
                {
                  key: "mine",
                  label: "None, it needs no code",
                  checked: picked.length === 0,
                  onToggle: () => setPicked([]),
                  apart: true,
                },
              ]
            : []),
        ]}
      />
      {reposStatus}
    </Sheet>
  );
}
