const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const MarkdownIt = require("markdown-it");
const ical = require("node-ical");

const zone = "America/New_York";
const owner = "NOAA-FIMS";
const repo = "FIMS";
const calendarPage = "https://noaa-fims.github.io/about/calendar.html";
const calendarFeed = "https://calendar.google.com/calendar/ical/c_6eluv1h8o830k7vt8ctcs6ghto%40group.calendar.google.com/public/basic.ics";
const sections = [
  "From the FIMS community", "Where your input would help", "What's changed in FIMS",
  "Conversations worth following", "Community corner", "Coming up",
];
const md = new MarkdownIt({ html: false, linkify: false });
const inWindow = (value, { start, end }) => value && Date.parse(value) >= +start && Date.parse(value) < +end;
const escape = value => String(value).replace(/[&<>"']/g, c =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const markdownText = value => String(value).replace(/[!"#$%&'()*+,\-.\/:;<=>?@[\\\]^_`{|}~]/g, "\\$&");
const dateOnly = date => new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));

function localDate(date = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function day(value) {
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(+date) ||
      date.toISOString().slice(0, 10) !== value) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  return date;
}

function localMidnight(value) {
  const utc = +day(value);
  const offset = new Intl.DateTimeFormat("en-US", {
    timeZone: zone, hour: "numeric", timeZoneName: "longOffset",
  }).formatToParts(new Date(utc)).find(part => part.type === "timeZoneName").value;
  const start = new Date(`${value}T00:00:00${offset.slice(3)}`);
  if (!Number.isFinite(+start)) throw new Error(`Could not resolve ${zone} midnight`);
  return start;
}

function windows(month, sendDate, now = new Date()) {
  const today = localDate(now);
  const previous = day(`${today.slice(0, 7)}-01`);
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  month ||= previous.toISOString().slice(0, 7);
  if (month >= today.slice(0, 7)) throw new Error("Reporting month must be a complete past month.");
  const next = day(`${month}-01`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  const tomorrow = day(sendDate || today);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 30);
  return {
    month,
    github: { start: localMidnight(`${month}-01`), end: localMidnight(next.toISOString().slice(0, 10)) },
    calendar: {
      start: localMidnight(sendDate || today),
      end: localMidnight(tomorrow.toISOString().slice(0, 10)),
    },
  };
}

function calendarEvents(body, window) {
  if (!/^BEGIN:VCALENDAR\r?$/m.test(body) || !/^END:VCALENDAR\r?$/m.test(body)) {
    throw new Error("Expected a complete iCalendar feed.");
  }
  const allowed = new Set(["FIMS Code Club"]);
  const events = new Map();
  for (const event of Object.values(ical.sync.parseICS(body))) {
    if (event.type !== "VEVENT" || !event.start || event.status === "CANCELLED" ||
        ["PRIVATE", "CONFIDENTIAL"].includes(event.class) ||
        (!allowed.has(event.summary) && !Object.values(event.recurrences || {}).some(
          occurrence => allowed.has(occurrence.summary)))) continue;
    for (const occurrence of ical.expandRecurringEvent(event, {
      from: new Date(+window.start - 86400000), to: new Date(+window.end + 86400000), expandOngoing: true,
    })) {
      const source = occurrence.event;
      if (!allowed.has(occurrence.summary) || source?.status === "CANCELLED" ||
          ["PRIVATE", "CONFIDENTIAL"].includes(source?.class)) continue;
      const allDay = occurrence.isFullDay;
      const start = allDay ? dateOnly(occurrence.start) : occurrence.start;
      const end = occurrence.end ? (allDay ? dateOnly(occurrence.end) : occurrence.end) : start;
      const startDate = allDay ? start.toISOString().slice(0, 10) : localDate(start);
      const endDate = allDay ? end.toISOString().slice(0, 10) : localDate(end);
      const within = allDay
        ? startDate < localDate(window.end) &&
          (startDate >= localDate(window.start) || endDate > localDate(window.start))
        : +start < +window.end && (+start >= +window.start || +end > +window.start);
      if (within) events.set(`${occurrence.summary}:${start.toISOString()}`, { title: occurrence.summary, start, allDay });
    }
  }
  return [...events.values()].sort((a, b) => a.start - b.start);
}

async function fetchCalendar(window) {
  const response = await fetch(calendarFeed, { signal: AbortSignal.timeout(15000), redirect: "error" });
  if (!response.ok) throw new Error(`Calendar HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > 10_000_000) throw new Error("Calendar feed exceeds the size limit.");
  return calendarEvents(text, window);
}

function sourceUrl(value) {
  const url = new URL(value);
  const pathname = url.pathname.toLowerCase();
  const repositoryLink = pathname.startsWith(`/${owner.toLowerCase()}/${repo.toLowerCase()}/`);
  const discussionLink = /^\/orgs\/noaa-fims\/discussions\/\d+$/.test(pathname);
  if (url.origin !== "https://github.com" || url.username || url.password ||
      !(repositoryLink || discussionLink) || /[()<>]/.test(value)) {
    throw new Error("Unexpected FIMS source link.");
  }
  return url.href;
}

function excerpt(body) {
  const paragraph = String(body || "").replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\1[ \t]*$|(?![\s\S]))/gm, "")
    .split(/\r?\n/).map(line => line.trim())
    .filter(line => line.length >= 30 && !/^([>#`~]|[-*] \[)/.test(line) &&
      !/https?:|@|[<>]|(?:password|credential|token|secret|private key)/i.test(line))
    .map(line => line.replace(/^[-*]\s+/, "").replace(/[*`]/g, ""))
    .find(Boolean) || "";
  if (paragraph.length <= 280) return paragraph;
  const sentences = [];
  let length = 0;
  for (const { segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(paragraph)) {
    if (length + segment.length > 280) break;
    sentences.push(segment);
    length += segment.length;
  }
  return sentences.join("").trim() || `${paragraph.slice(0, 279).replace(/\s+\S*$/, "").trimEnd()}…`;
}

const bots = /(?:\[bot\]|^dependabot$|^renovate$)/i;
const maintenance = /^(?:bump |chore(?:\(|:)|ci(?:\(|:)|merge branch|refactor\((?:cspell|ci|build)\))/i;
const help = new Set(["help wanted", "good first issue", "needs-testing", "needs-feedback"]);
const topic = new Set(["status: needs discussion", "digest-feature"]);
const labelNames = item => (item.labels || []).map(label => label.name?.toLowerCase());
const signal = item => /breaking|migration|model|workflow|estimat|performance|user|accuracy/i.test(item.title) ? 2 : 0;
const rank = (a, b) => b.score - a.score || a.url.localeCompare(b.url);

async function collectGithub(octokit, window, warnings, notes = []) {
  const args = { owner, repo };
  const { data: meta } = await octokit.rest.repos.get(args);
  if (meta.private) throw new Error("Refusing to collect a private repository.");
  const since = window.start.toISOString();
  const until = new Date(+window.end - 1).toISOString();
  const queryRepo = `repo:${owner}/${repo}`;
  const dates = `${since.slice(0, 10)}..${window.end.toISOString().slice(0, 10)}`;
  const settled = async (label, run) => {
    try { return await run(); }
    catch (error) {
      warnings.push(`${label} unavailable (${error.status ? `HTTP ${error.status}` : error.message}).`);
      return [];
    }
  };
  async function pages(method, params, label, stop = () => false) {
    const items = [];
    let page = 0;
    for await (const response of octokit.paginate.iterator(method, { per_page: 100, ...params })) {
      items.push(...response.data);
      if (stop(response.data) || !/rel="next"/.test(response.headers.link || "")) return items;
      if (++page === 10) {
        warnings.push(`${label} is truncated at ${items.length} items.`);
        return items;
      }
    }
    return items;
  }
  const [releases, pulls, activeIssues, helpIssues, commits, discussions] = await Promise.all([
    settled("Releases", () => pages(octokit.rest.repos.listReleases, args, "Releases")),
    settled("Merged PRs", async () => {
      const matches = await pages(octokit.rest.search.issuesAndPullRequests, {
        q: `${queryRepo} is:pr is:merged merged:${dates} base:${meta.default_branch}`,
      }, "Merged PR search");
      for (let index = 0; index < matches.length; index += 50) {
        const batch = matches.slice(index, index + 50);
        const { nodes } = await octokit.graphql(`query($ids: [ID!]!) {
          nodes(ids: $ids) { ... on PullRequest {
            number mergedAt mergeCommit { oid }
            closingIssuesReferences(first: 20) { nodes { url } pageInfo { hasNextPage } }
          } }
        }`, { ids: batch.map(item => item.node_id) });
        for (const [i, node] of nodes.entries()) {
          if (!node?.mergedAt) throw new Error("Could not verify a merged pull request.");
          Object.assign(batch[i], node);
          if (node.closingIssuesReferences.pageInfo.hasNextPage) warnings.push(`PR #${node.number}: linked issues truncated.`);
        }
      }
      return matches;
    }),
    settled("Issues", () => pages(octokit.rest.search.issuesAndPullRequests, {
      q: `${queryRepo} is:issue updated:${dates}`, sort: "updated", order: "desc",
    }, "Issue activity search")),
    settled("Help requests", async () => {
      const results = [];
      for (const label of help) {
        results.push(...await pages(octokit.rest.issues.listForRepo, {
          ...args, labels: label, state: "open", sort: "updated", direction: "desc",
        }, `Open issues labeled ${label}`));
      }
      return [...new Map(results.map(item => [item.id, item])).values()];
    }),
    settled("Commits", () => pages(octokit.rest.repos.listCommits, {
      ...args, sha: meta.default_branch, since, until,
    }, "Default-branch commits")),
    settled("Discussions", async () => {
      if (!meta.has_discussions) {
        warnings.push("GitHub Discussions is disabled.");
        return [];
      }
      const items = [];
      let after = null;
      for (let page = 0; page < 10; page++) {
        const result = await octokit.graphql(`query($owner: String!, $repo: String!, $after: String) {
          repository(owner: $owner, name: $repo) {
            discussions(first: 50, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
              pageInfo { hasNextPage endCursor }
              nodes { number url title body updatedAt createdAt closed author { login }
                labels(first: 25) { nodes { name } }
                answer { body url createdAt updatedAt }
              }
            }
          }
        }`, { ...args, after });
        const connection = result.repository.discussions;
        items.push(...connection.nodes.filter(item => inWindow(item.updatedAt, window) || inWindow(item.createdAt, window)));
        if (!connection.pageInfo.hasNextPage ||
            Date.parse(connection.nodes.at(-1)?.updatedAt) < +window.start) return items;
        after = connection.pageInfo.endCursor;
      }
      warnings.push("Discussion search is truncated at 500 items.");
      return items;
    }),
  ]);
  const candidates = { changes: [], conversations: [], invitations: [] };
  const story = (item, url, fields = {}) => ({
    title: item.title, url: sourceUrl(url), note: excerpt(item.body), score: signal(item), ...fields,
  });
  const covered = new Set();
  const featuredReleases = releases.filter(r => !r.draft && inWindow(r.published_at, window))
    .sort((a, b) => Number(a.prerelease) - Number(b.prerelease) || b.published_at.localeCompare(a.published_at))
    .slice(0, 3);
  for (const release of featuredReleases) {
    const mentions = String(release.body || "").matchAll(/(?:github\.com\/NOAA-FIMS\/FIMS\/pull\/|#)(\d+)/gi);
    for (const [, number] of mentions) covered.add(Number(number));
    candidates.changes.push(story({ ...release, title: release.name || release.tag_name }, release.html_url, {
      status: release.prerelease ? "Pre-release" : "Released", score: release.prerelease ? 10 : 20,
    }));
  }
  const merged = pulls.filter(item => inWindow(item.mergedAt, window));
  const released = releases.filter(item => !item.draft && item.published_at && +new Date(item.published_at) < +window.end);
  if (released.length) {
    const prNumbers = new Set(merged.map(item => item.number));
    for (const release of released) {
      for (const [, number] of String(release.body || "").matchAll(/(?:github\.com\/NOAA-FIMS\/FIMS\/pull\/|#)(\d+)/gi)) {
        if (prNumbers.has(Number(number))) covered.add(Number(number));
      }
    }
  }
  const linkedIssues = new Set();
  for (const item of merged) {
    if (covered.has(item.number)) {
      for (const linked of item.closingIssuesReferences.nodes) linkedIssues.add(linked.url);
      continue;
    }
    if (bots.test(item.user?.login || "") || maintenance.test(item.title)) continue;
    candidates.changes.push(story(item, item.html_url, {
      status: "Merged; release not confirmed",
      score: signal(item) + 4 + (labelNames(item).includes("digest-feature") ? 8 : 0),
      links: item.closingIssuesReferences.nodes.map(linked => linked.url),
    }));
  }
  const mergedShas = new Set(merged.map(item => item.mergeCommit?.oid));
  const possibleCommits = commits.filter(item => !mergedShas.has(item.sha) &&
    !maintenance.test(item.commit.message) && !bots.test(item.author?.login || "") &&
    inWindow(item.commit.committer?.date, window));
  possibleCommits.sort((a, b) => signal({ title: b.commit.message }) - signal({ title: a.commit.message }));
  for (const item of possibleCommits.slice(0, 20)) {
    if (candidates.changes.length >= 3) break;
    const associated = await settled(`Commit ${item.sha.slice(0, 7)}`, async () => {
      const { data } = await octokit.rest.repos.listPullRequestsAssociatedWithCommit({ ...args, commit_sha: item.sha });
      return [data];
    });
    if (!associated.length || associated[0].length) continue;
    const [title, ...body] = item.commit.message.split(/\r?\n/);
    candidates.changes.push(story({ title, body: body.join("\n") }, item.html_url, {
      status: "Landed on the default branch; release not confirmed",
    }));
  }
  if (candidates.changes.length < 3 && possibleCommits.length > 20) {
    notes.push("Direct commit review limited to the top 20 candidates.");
  }
  candidates.changes.sort(rank);
  for (const item of candidates.changes.slice(0, 3)) {
    for (const link of item.links || []) linkedIssues.add(link);
  }
  for (const item of helpIssues) {
    if (item.pull_request || item.assignee || item.assignees?.length || item.state !== "open" ||
        linkedIssues.has(item.html_url) || item.locked || bots.test(item.user?.login || "")) continue;
    candidates.invitations.push(story(item, item.html_url, {
      status: labelNames(item).includes("good first issue") ? "Good first issue" : "Open request",
      action: "Read the request and comment on the issue if you can help.",
      score: signal(item) + (labelNames(item).includes("digest-feature") ? 8 : 0),
    }));
  }
  candidates.invitations.sort(rank);
  const invited = new Set(candidates.invitations.slice(0, 2).map(item => item.url));
  const threads = discussions.map(item => ({
    ...item, html_url: item.url, labels: item.labels.nodes, user: item.author, discussion: true,
  })).concat(activeIssues.filter(item =>
    !item.pull_request && !linkedIssues.has(item.html_url) && !invited.has(item.html_url) &&
    inWindow(item.updated_at, window) && (labelNames(item).some(label => topic.has(label)) || item.comments > 0)));
  threads.sort((a, b) => (Number(b.discussion) - Number(a.discussion)) ||
    (signal(b) - signal(a)) || a.html_url.localeCompare(b.html_url));
  if (threads.length > 15) notes.push("Conversation review limited to the top 15 candidates.");
  for (const item of threads.slice(0, 15)) {
    if (bots.test(item.user?.login || "")) continue;
    const updates = await settled(`Conversation #${item.number} comments`, async () => {
      if (!item.discussion) {
        return pages(octokit.rest.issues.listComments, { ...args, issue_number: item.number, since }, "Issue comments");
      }
      const result = await octokit.graphql(`query($owner: String!, $repo: String!, $number: Int!) {
        repository(owner: $owner, name: $repo) { discussion(number: $number) {
          comments(last: 20) { pageInfo { hasPreviousPage } nodes {
            body url createdAt updatedAt authorAssociation author { login }
            replies(last: 10) { pageInfo { hasPreviousPage } nodes {
              body url createdAt updatedAt authorAssociation author { login }
            } }
          } }
        } }
      }`, { ...args, number: item.number });
      const comments = result.repository.discussion.comments;
      if (comments.pageInfo.hasPreviousPage || comments.nodes.some(c => c.replies.pageInfo.hasPreviousPage)) {
        notes.push(`Discussion #${item.number}: older comments or replies were not retrieved.`);
      }
      return comments.nodes.flatMap(comment => [comment, ...comment.replies.nodes]);
    });
    const decision = item.answer && [item.answer.createdAt, item.answer.updatedAt].every(time => time && +new Date(time) < +window.end)
      ? item.answer : null;
    const comments = updates.filter(comment => inWindow(comment.createdAt || comment.created_at, window) &&
      +new Date(comment.updatedAt || comment.updated_at) < +window.end &&
      !bots.test((comment.author || comment.user)?.login || ""));
    if (!comments.length && !inWindow(item.createdAt || item.created_at, window)) continue;
    const maintainer = comments.filter(c => ["OWNER", "MEMBER", "COLLABORATOR"].includes(c.authorAssociation || c.author_association))
      .sort((a, b) => Date.parse(b.createdAt || b.created_at) - Date.parse(a.createdAt || a.created_at))
      .find(c => excerpt(c.body));
    const context = decision || maintainer;
    candidates.conversations.push(story(item, item.html_url, {
      score: signal(item) + (item.discussion ? 4 : 0) + (context ? 2 : 0),
      note: +new Date(item.updatedAt || item.updated_at) < +window.end ? excerpt(item.body) : "",
      update: context && excerpt(context.body),
      updateUrl: context && sourceUrl(context.html_url || context.url),
      updateLabel: decision ? "Accepted answer" : "Maintainer update",
    }));
  }
  candidates.conversations.sort(rank);
  return { changes: candidates.changes.slice(0, 3), conversations: candidates.conversations.slice(0, 2),
    invitations: candidates.invitations.slice(0, 2) };
}

function eventDate(event) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: event.allDay ? "UTC" : zone, month: "long", day: "numeric",
    ...(event.allDay ? {} : { hour: "numeric", minute: "2-digit", timeZoneName: "short" }),
  }).format(event.start) + (event.allDay ? " (all day)" : "");
}

function draftIssue(month, data, events) {
  const monthName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" })
    .format(day(`${month}-01`));
  const story = item => [
    `### ${markdownText(item.title)}`,
    [item.status && `**${markdownText(item.status)}.**`, item.note && markdownText(item.note)].filter(Boolean).join(" "),
    item.update && `**${item.updateLabel}:** ${markdownText(item.update)}\n\n[Read the ${item.updateLabel.toLowerCase()}](${item.updateUrl}).`,
    item.action && markdownText(item.action),
    `[Read ${markdownText(item.title)} on GitHub](${item.url})`,
  ].filter(Boolean).join("\n\n");
  return [
    `Subject: Around FIMS | ${monthName}\nPreview: What changed, where to weigh in, and what's coming up.`,
    "# Around FIMS", markdownText(monthName), `## ${sections[0]}`,
    [`## ${sections[1]}`, ...data.invitations.map(story)].join("\n\n"),
    [`## ${sections[2]}`, ...data.changes.map(story)].join("\n\n"),
    [`## ${sections[3]}`, ...data.conversations.map(story)].join("\n\n"),
    `## ${sections[4]}`,
    [`## ${sections[5]}`, ...events.map(e => `- **${markdownText(e.title)}** — ${markdownText(eventDate(e))}`),
      `\n[View the FIMS community calendar](${calendarPage})`].join("\n"),
  ].join("\n\n") + "\n";
}

function renderIssue(markdown, preview = false) {
  const [subjectLine, previewLine, ...body] = markdown.split(/\r?\n/);
  const subject = subjectLine.match(/^Subject: (.+)$/)?.[1]?.trim();
  const preheader = previewLine?.match(/^Preview: (.+)$/)?.[1]?.trim();
  if (!subject || !preheader || !body.some(line => line === "# Around FIMS")) {
    throw new Error("Expected Subject, Preview, and an Around FIMS heading.");
  }
  if (!preview && /\b(?:TODO|TBD|EDITOR NOTE)\b|\[(?:add|replace|verify|editor|insert)\b/i.test(markdown)) {
    throw new Error("Remove editorial placeholders before final rendering.");
  }
  const tokens = md.parse(body.join("\n"), {});
  const blocks = [];
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i].type === "heading_open" && tokens[i].tag === "h2") {
      let next = i + 3;
      while (next < tokens.length &&
          !(tokens[next].type === "heading_open" && tokens[next].tag === "h2")) next++;
      const heading = tokens[i + 1].content;
      if (next > i + 3 || (preview && [sections[0], sections[4]].includes(heading))) {
        blocks.push({ featured: heading === sections[1], tokens: tokens.slice(i, next) });
      }
      i = next - 1;
    } else {
      if (!blocks.length) blocks.push({ tokens: [] });
      blocks.at(-1).tokens.push(tokens[i]);
    }
  }
  const styles = {
    h1: "font-size:38px;line-height:1.15;margin:6px 0",
    h2: "margin:0 0 8px;font-size:23px",
    h3: "margin:0;font-size:17px",
    p: "margin:0 0 14px",
    a: "color:#075665;text-decoration:underline",
    ul: "margin:0 0 14px;padding-left:22px",
  };
  function styleTokens(items) {
    for (const token of items) {
      if (token.type === "image") throw new Error("This email renderer supports text and links, not images.");
      if (token.type === "link_open") {
        const href = token.attrGet("href");
        if (!/^https:\/\/[^/?#]+/i.test(href)) throw new Error("Email links must be absolute HTTPS URLs.");
            const url = new URL(href);
        if (url.username || url.password) throw new Error("Email links must not contain credentials.");
      }
      if (token.nesting === 1 && styles[token.tag]) token.attrSet("style", styles[token.tag]);
      if (token.children) styleTokens(token.children);
    }
  }
  function plainInline(inline) {
    const parts = [];
    const links = [];
    for (const token of inline.children || []) {
      if (token.type === "link_open") links.push(token.attrGet("href"));
      if (token.type === "link_close") parts.push(` (${links.pop()})`);
      if (["text", "code_inline", "html_inline"].includes(token.type)) parts.push(token.content);
      if (["softbreak", "hardbreak"].includes(token.type)) parts.push("\n");
    }
    return parts.join("");
  }
  const footer = `Have a story, event, or tip? [Contact the FIMS team](https://noaa-fims.github.io/about/contact.html).\n\nFIMS community newsletter`;
  const unsubscribe = preview ? "Unsubscribe link added in Brevo" : "{{ unsubscribe }}";
  const literalBraces = html => html.replace(/[{}]/g, brace => brace === "{" ? "&#123;" : "&#125;");
  const sectionsHtml = blocks.map(({ featured, tokens: content }, index) => {
    styleTokens(content);
    const html = literalBraces(md.renderer.render(content, md.options, {}));
    if (index === 0) return `<header style="background:#103344;color:#fff;padding:24px"><p style="font-size:13px;font-weight:bold;margin:0">FISHERIES INTEGRATED MODELING SYSTEM</p>${html}</header>`;
    const inner = preview && content.length === 3 ? `${html}<p>Editor-written section; blank in the draft.</p>` : html;
    return `<section style="${featured ? "background:#e8f4f3;border-left:4px solid #166c67;padding:16px;margin:0 0 24px" : "margin:0 0 24px"}">${inner}</section>`;
  });
  const footerTokens = md.parse(footer, {});
  styleTokens(footerTokens);
  return {
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${literalBraces(escape(subject))}</title></head>
<body style="margin:0;background:#edf3f5;color:#182c38;font-family:Arial,sans-serif;font-size:16px;line-height:1.55">
<div style="max-width:620px;margin:0 auto;background:#fff">
<span style="display:none;max-height:0;overflow:hidden;mso-hide:all">${literalBraces(escape(preheader))}</span>
${preview ? '<p style="padding:0 24px">Editorial preview — not ready to send.</p>' : ""}
${sectionsHtml[0]}<main style="padding:24px 24px 0">${sectionsHtml.slice(1).join("\n")}</main>
<footer style="background:#f1f6f7;padding:19px 24px;font-size:14px">${md.renderer.render(footerTokens, md.options, {})}${preview ? unsubscribe : `<a href="${unsubscribe}" style="${styles.a}">Unsubscribe</a>`}</footer></div></body></html>\n`,
    text: [subject, preheader, ...blocks.flatMap(block => block.tokens.filter(t => t.type === "inline").map(plainInline)),
      ...footerTokens.filter(t => t.type === "inline").map(plainInline), `Unsubscribe: ${unsubscribe}`].join("\n\n") + "\n",
  };
}

async function output(dir, rendered, filename) {
  await Promise.all([
    fs.writeFile(path.join(dir, `${filename}.html`), rendered.html),
    fs.writeFile(path.join(dir, `${filename}.txt`), rendered.text),
  ]);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { month: { type: "string" }, "send-date": { type: "string" }, out: { type: "string", default: "digest-output" } },
  });
  const [command, input] = positionals;
  if (command === "render" && input && positionals.length === 2) {
    const rendered = renderIssue(await fs.readFile(input, "utf8"));
    await fs.mkdir(values.out, { recursive: true });
    return output(values.out, rendered, "newsletter");
  }
  if (command !== "collect" || positionals.length !== 1) throw new Error("Use collect or render ISSUE.md with --out DIR.");
  const period = windows(values.month, values["send-date"]);
  if (!process.env.GH_TOKEN) throw new Error("A read-only GH_TOKEN is required to collect GitHub evidence.");
  const { Octokit } = await import("@octokit/rest");
  const warnings = [];
  const notes = [];
  const [data, events] = await Promise.all([
    collectGithub(new Octokit({ auth: process.env.GH_TOKEN, request: { timeout: 15000 } }), period.github, warnings, notes)
      .catch(error => {
        warnings.push(`GitHub collection failed (${error.status ? `HTTP ${error.status}` : error.message}).`);
        return { changes: [], invitations: [], conversations: [] };
      }),
    fetchCalendar(period.calendar).catch(error => {
      warnings.push(`Calendar unavailable (${error.message}); verify events manually.`);
      return [];
    }),
  ]);
  const issue = draftIssue(period.month, data, events);
  await fs.mkdir(values.out, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(values.out, "issue.md"), issue),
    fs.writeFile(path.join(values.out, "review.json"), JSON.stringify({
      ...period, warnings, notes, calendarEventCount: events.length,
      sources: Object.fromEntries(Object.entries(data).map(([section, items]) =>
        [section, items.map(({ url, updateUrl }) => ({ url, updateUrl }))])),
    }, null, 2) + "\n"),
    output(values.out, renderIssue(issue, true), "preview"),
  ]);
  if (warnings.length) {
    for (const warning of warnings) console.warn(warning);
    process.exitCode = 2;
  }
}

module.exports = { calendarEvents, collectGithub, draftIssue, renderIssue, windows };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
