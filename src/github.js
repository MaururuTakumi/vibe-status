import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function parseIssueRef(reference) {
  const value = String(reference).trim();
  const urlMatch = value.match(
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/,
  );
  if (urlMatch) {
    return { number: Number(urlMatch[3]), repo: `${urlMatch[1]}/${urlMatch[2]}`, url: value };
  }

  const repoMatch = value.match(/^([^/]+\/[^#]+)#(\d+)$/);
  if (repoMatch) {
    return { number: Number(repoMatch[2]), repo: repoMatch[1] };
  }

  if (/^\d+$/.test(value)) {
    return { number: Number(value) };
  }

  throw new Error(
    "Issue指定は NUMBER、OWNER/REPO#NUMBER、またはGitHub Issue URLを使用してください",
  );
}

export async function resolveGithubIssue(
  projectPath,
  reference,
  { env = process.env } = {},
) {
  const parsed = parseIssueRef(reference);
  const args = ["issue", "view"];
  if (parsed.url) {
    args.push(parsed.url);
  } else {
    args.push(String(parsed.number));
    if (parsed.repo) args.push("--repo", parsed.repo);
  }
  args.push("--json", "number,title,url");

  try {
    const { stdout } = await execFileAsync("gh", args, {
      cwd: projectPath,
      encoding: "utf8",
      maxBuffer: 1024 * 1024,
      env,
    });
    const issue = JSON.parse(stdout);
    return {
      number: issue.number,
      title: issue.title,
      url: issue.url,
    };
  } catch (error) {
    const detail = error.stderr?.trim() || error.message;
    throw new Error(`GitHub Issueを取得できませんでした: ${detail}`);
  }
}
