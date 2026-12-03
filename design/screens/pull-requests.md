# Pull requests

Each repo's merge queue (D20): the queue in the order its agents keep, then open pull requests not queued, then those
merged today. Designed on `triage/Q-Queue.dc.html` (the page) and `triage/Q-Entry.dc.html` (an entry in the panel), in
`design/canvas/`.

### components/prs/PullRequestsPage.tsx

- Designed in: triage/Q-Queue.dc.html
- What it shows: "Pull requests", with "One queue per repo. Agents order it and say each one's state; you merge what they say is ready." under it; then a section per repo that names a GitHub repo or holds pull requests. Coming back to the dashboard (the window regains focus, or the tab is shown again) syncs the repos shown, at most once in five seconds, so a merge made in GitHub shows at once.
- Changes from today: new. Before, pull requests said ready sat in each line's list, with no order across a repo, and merging was filed as a task.
- Loading: "Loading the merge queues…".
- Error: "Could not load the merge queues." with Try again; a refresh that fails keeps the queues, marked "Could not refresh the merge queues; as of 14:20." with Try again. A sync on focus that fails changes nothing here: the repo's sync failure shows where sync failures do (SyncFailures), and its pull requests in the panel say they are stale.
- Empty: "No repo names a GitHub repo yet / A repo's pull requests, and its merge queue, show here once it names its repo on GitHub." with `octo project update OCT --repo owner/name`.

### components/prs/RepoQueueSection.tsx

- Designed in: triage/Q-Queue.dc.html
- What it shows: the repo's key as the section's title, with "acme/octotrack · 5 in the queue · 2 said ready · 1 GitHub will merge · 2 merged today · held" beside it; then what is true of the whole queue (QueueStanding); then its entries in order; then "Not queued 2" and "Merged today 2", each a list.
- Changes from today: new.
- Loading: never loads on its own: given the queue by PullRequestsPage.
- Error: cannot fail on its own.
- Empty: no entries: "Nothing in the queue. An agent adds its pull request with `octo queue add PR-n`, or says it is ready with `octo pr ready PR-n`."; no pull requests not queued, or none merged today: that part is left out.

### components/prs/QueueEntryRow.tsx

- Designed in: triage/Q-Queue.dc.html, its rows
- What it shows: a Row: its place as the lead ("2"); its title; the state its agent set, its kind's mark and the agent's own words ("[dot] Ready to merge", "[half] Fixing conflict", "[ring] Waiting for PR-90", "[triangle] Needs a printed test"), then "PR-88 · L-12 · fox"; the agent's detail as the note; then what Octotrack sees (QueueEntryFacts). One marked ready also has Merge and Open in GitHub at its end (MergeActions) and, when GitHub refuses it, GithubRefusal under its facts. A press on the row opens it in the panel.
- Changes from today: new. The drawing puts the state and "L-12 · fox" at the right; built as the one Row every list uses, they read on the quiet line under the title, as every other row's kind and facts do.
- Loading: "Merging…" on Merge while its merge has not answered.
- Error: a merge that did not happen says why under it, in the warm tone, in gh's or GitHub's words ("gh could not merge it: the base branch policy prohibits the merge"), until Merge is pressed again.
- Empty: never empty: it exists only for an entry.

### components/prs/QueueEntryFacts.tsx

- Designed in: triage/Q-Queue.dc.html, the facts under each entry
- What it shows: what Octotrack sees beside the agent's state, never in place of it: checks; "up to date" or "behind main by 3"; "conflicts with main since PR-86 merged: src/store.ts" in the warm tone (or "conflicts with main, GitHub says" without a checkout); "will conflict with PR-93 in store.ts"; "+120 −18"; "closes OCT-41"; "pushed to since"; on one not marked ready, "GitHub won't merge it: It is still a draft" among them; on one marked ready whose verdict GitHub has not worked out, "not known yet if GitHub will merge it". Mergeable says nothing.
- Changes from today: new.
- Loading: never loads on its own.
- Error: cannot fail on its own.
- Empty: a fact not known is left out; with none, only the size shows.

### components/prs/QueueStanding.tsx

- Designed in: triage/Q-Queue.dc.html, the held banner
- What it shows: on a held queue, first: "Held by panel-widgets, 10:06: “main's checks fail since PR-15 merged; fixing it in PR-18”"; on red main: "[triangle] Main's checks fail since PR-90 merged. owl was told. Holding the queue is its call.", who was told as recorded when it was told ("No agent has been told." when nobody could be); on an after-merge command that failed: "[triangle] The after-merge command failed: it exited with 1 after PR-90 merged." with the last lines of its output.
- Changes from today: new.
- Loading: never loads on its own.
- Error: these are its errors, said as above.
- Empty: a queue that is not held, with main not failing and no failed command, draws nothing.

### components/prs/GithubRefusal.tsx

- Designed in: triage/Q-Queue.dc.html, PR-91
- What it shows: under an entry marked ready that GitHub won't merge, in the warm tone with the triangle: "GitHub won't merge it: The branch is behind main, and a branch rule requires it up to date. fox was told." Who was told is what was recorded: an agent, "It waits in L-7's inbox for whoever takes the line.", or "No agent has been told."
- Changes from today: new; mergeable carries no mark or colour, so only a refusal shows.
- Loading: never loads on its own.
- Error: this is the error.
- Empty: GitHub will merge it, or has not worked it out: draws nothing.

### components/prs/MergeActions.tsx

- Designed in: triage/Q-Queue.dc.html, PR-88 and PR-91
- What it shows: Merge, a plain button, then Open in GitHub, the primary one, with the outward arrow, opening the pull request in a new tab, where the developer merges.
- Changes from today: new. Merge is never automatic, and is off while GitHub won't merge it.
- Loading: "Merging…" in Merge's place, which cannot be pressed again meanwhile.
- Error: said by QueueEntryRow under the entry.
- Empty: never empty: drawn only for an entry marked ready.

### components/prs/PrStateKind.tsx

- Designed in: triage/Q-Queue.dc.html, the glyphs
- What it shows: the agent's state as its kind's mark and its own words: [dot] for ready, in the colour for what needs you; [half] working; [ring] waiting; [triangle] blocked, in the warm tone. With no state set, what GitHub says ("Pull request", "Draft") or "Queued", with no mark.
- Changes from today: new.
- Loading: never loads on its own.
- Error: cannot fail on its own.
- Empty: never empty: a pull request always has words for what it is.

### components/prs/OtherPrRow.tsx

- Designed in: triage/Q-Queue.dc.html, Not queued and Merged today
- What it shows: a Row for a pull request not in the queue: its title, "Draft" or "Pull request" (or the state its agent set), its ref and author; one merged today reads "Merged · PR-86 · 11:42 · owl". A press opens it in the panel.
- Changes from today: new.
- Loading: never loads on its own.
- Error: cannot fail on its own.
- Empty: never empty: it exists only for a pull request.
