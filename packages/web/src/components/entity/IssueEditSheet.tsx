import type { Issue } from "@octotrack/core/schemas";
import { useState } from "react";
import { stillNeeds } from "../../lib/format.ts";
import { isTask } from "../../lib/tasks.ts";
import { Actions } from "../ui/Actions.tsx";
import { Button } from "../ui/Button.tsx";
import { Field } from "../ui/Field.tsx";
import { NotDone } from "../ui/NotDone.tsx";
import { Note } from "../ui/Note.tsx";
import { Sheet } from "../ui/Sheet.tsx";

/** What an edit changes: only what was changed is given; null takes a task's place or what to send back away. */
export interface IssueEdit {
  title?: string;
  body?: string;
  place?: string | null;
  outcome?: string | null;
  fields?: string[];
}

function linesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** The words typed, for a field that may be blank: blank is none. */
function orNone(text: string): string | null {
  return text.trim() === "" ? null : text.trim();
}

/** The same place, whatever its letters: the tracker finds a place by its name in any case. */
function samePlace(typed: string | null, was: string | null): boolean {
  return (typed ?? "").toLowerCase() === (was ?? "").toLowerCase();
}

/**
 * An issue's own words, changed: its title and details; an open task's also where it is done, what to send back and its
 * named outcomes. It opens on the issue as it is and saves only what was changed since, so a change an agent made
 * meanwhile is never undone.
 */
export function IssueEditSheet({
  issue,
  busy,
  failed,
  onSave,
  onCancel,
}: {
  issue: Issue;
  busy: boolean;
  /** What the last save did not do, and why; the words typed stay. */
  failed: string | null;
  onSave(edit: IssueEdit): void;
  onCancel(): void;
}) {
  // The issue as it was when the sheet opened: what was changed is measured from it, not from the issue as it is now.
  const [opened] = useState(issue);
  const task = isTask(opened) && opened.status !== "done" && opened.status !== "cancelled";
  const [title, setTitle] = useState(issue.title);
  const [body, setBody] = useState(issue.body);
  const [place, setPlace] = useState(issue.place ?? "");
  const [outcome, setOutcome] = useState(issue.outcome ?? "");
  const [fields, setFields] = useState(issue.fields.join("\n"));
  const edit: IssueEdit = {
    ...(title.trim() === opened.title ? {} : { title: title.trim() }),
    ...(body === opened.body ? {} : { body }),
    ...(!task || samePlace(orNone(place), opened.place) ? {} : { place: orNone(place) }),
    ...(!task || (orNone(outcome) ?? "") === (opened.outcome ?? "") ? {} : { outcome: orNone(outcome) }),
    ...(!task || sameList(linesOf(fields), opened.fields) ? {} : { fields: linesOf(fields) }),
  };
  const needs = stillNeeds([title.trim() === "" ? "a title" : null]);
  const ready = needs === null && Object.keys(edit).length > 0 && !busy;
  const save = () => {
    if (ready) onSave(edit);
  };
  return (
    <Sheet
      title={`Edit ${issue.ref}`}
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
      <Field label="Details" value={body} onChange={setBody} multiline />
      {task ? (
        <>
          <Field
            label="Where it is done"
            value={place}
            onChange={setPlace}
            note="Blank for anywhere; a new place is added to the list."
          />
          <Field
            label="What to send back"
            value={outcome}
            onChange={setOutcome}
            note="Blank for nothing: Done then needs no words."
          />
          <Field label="Named outcomes, one per line" value={fields} onChange={setFields} multiline />
        </>
      ) : null}
    </Sheet>
  );
}
