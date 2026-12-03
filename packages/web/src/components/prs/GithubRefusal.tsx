import type { GithubVerdict, Told } from "@octotrack/core/schemas";
import { toldWords } from "../../lib/prs.ts";
import { Callout } from "../ui/Callout.tsx";

/**
 * GitHub refusing a pull request its agent says is ready: said loudest, in the warm tone, with GitHub's reason and who
 * was told of it, as recorded, which decides what that does to its state (D20).
 */
export function GithubRefusal({ github, told }: { github: GithubVerdict; told: Told | null }) {
  if (github.merges !== "no") return null;
  return (
    <Callout tone="warn" mark="alert" lead="GitHub won't merge it:">
      {`${github.reason ?? "GitHub gave no reason"}. ${toldWords(told)}`}
    </Callout>
  );
}
