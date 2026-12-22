const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { parseDocument, DomUtils } = require("htmlparser2");
const MarkdownIt = require("markdown-it");
const ical = require("node-ical");

const zone = "America/New_York";
const owner = "NOAA-FIMS";
const primaryRepo = "FIMS";
const calendarPage = "https://noaa-fims.github.io/about/calendar.html";
const blogPage = "https://noaa-fims.github.io/blog/";
const introductionsThread = 801;
const calendarFeed = "https://calendar.google.com/calendar/ical/c_6eluv1h8o830k7vt8ctcs6ghto%40group.calendar.google.com/public/basic.ics";
const sections = [
  "From the FIMS community", "Get involved", "Software and documentation",
  "From the discussions", "Community corner", "Upcoming events",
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

function blogPosts(html, month) {
  const hasClass = name => node => node.attribs?.class?.split(/\s+/).includes(name);
  const doc = parseDocument(html);
  const listing = DomUtils.findOne(hasClass("quarto-listing"), doc.children);
  const cards = listing ? DomUtils.findAll(hasClass("quarto-post"), listing.children) : [];
  if (!cards.length) throw new Error("Published Quarto blog listing was not found.");
  const posts = new Map();
  for (const card of cards) {
    const date = new Date(Number(card.attribs["data-listing-date-sort"] || NaN));
    if (!Number.isFinite(+date)) throw new Error("A published blog listing entry has no valid date.");
    // Quarto encodes publication dates as UTC midnight, not an instant in the newsletter's time zone.
    const published = date.toISOString().slice(0, 10);
    if (!published.startsWith(`${month}-`)) continue;
    const heading = DomUtils.findOne(hasClass("listing-title"), card.children);
    const anchor = heading && DomUtils.findOne(node => node.name === "a", heading.children);
    const title = anchor && DomUtils.textContent(anchor).replace(/\s+/g, " ").trim();
    const url = new URL(anchor?.attribs.href || blogPage, blogPage);
    if (!title || url.origin !== new URL(blogPage).origin || url.username || url.password ||
        !url.pathname.startsWith("/blog/") || !url.pathname.endsWith(".html") || /[()<>]/.test(url.href)) {
      throw new Error("A published blog post has no valid title or on-site URL.");
    }
    posts.set(url.href, { title, url: url.href, published });
  }
  return [...posts.values()].sort((a, b) => b.published.localeCompare(a.published) || a.title.localeCompare(b.title));
}

async function fetchBlog(month) {
  const response = await fetch(blogPage, { signal: AbortSignal.timeout(15000), redirect: "error" });
  if (!response.ok) throw new Error(`Blog HTTP ${response.status}`);
  const html = await response.text();
  if (html.length > 3_000_000) throw new Error("Blog listing exceeds the size limit.");
  return blogPosts(html, month);
}

function sourceUrl(value) {
  const url = new URL(value);
  const pathname = url.pathname.toLowerCase();
  const repositoryLink = /^\/noaa-fims\/[a-z0-9._-]+\/(?:issues|pull|discussions|releases|commit|milestone)\//.test(pathname);
  const discussionLink = /^\/orgs\/noaa-fims\/(?:discussions|projects)\/\d+(?:\/|$)/.test(pathname);
  if (url.origin !== "https://github.com" || url.username || url.password ||
      !(repositoryLink || discussionLink) || /[()<>]/.test(value)) {
    throw new Error("Unexpected FIMS source link.");
  }
  return url.href;
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
const humanTitle = title => title.replace(/^(?:feat|fix|docs|refactor|test|perf|build|chore)(?:\([^)]*\))?!?:\s*([a-z])?/i,
  (_, letter = "") => letter.toUpperCase());

function prose(body) {
  const result = [];
  let heading = "";
  let type = "";
  let quoted = 0;
  let listItem = 0;
  for (const token of md.parse(String(body || "").replace(/<!--[\s\S]*?(?:-->|$)/g, ""), {})) {
    if (token.type.startsWith("blockquote_")) quoted += token.nesting;
    if (token.type.startsWith("list_item_")) listItem += token.nesting;
    if (token.nesting === 1) type = token.type;
    if (token.type !== "inline" || quoted) continue;
    const text = token.children.map(child => {
      if (["text", "code_inline"].includes(child.type)) return child.content;
      if (child.type === "image" && !/^(?:image|screenshot|plot|figure|alt text|image description)?$/i.test(child.content.trim())) return child.content;
      return ["softbreak", "hardbreak"].includes(child.type) ? " " : "";
    }).join("").replace(/\s+/g, " ").trim();
    if (type === "heading_open") heading = text;
    if (!["paragraph_open", "td_open"].includes(type) || /^(?:\||\[)/.test(text) ||
        /https?:|@|[<>]|(?:password|credential|token|secret|private key)/i.test(text)) continue;
    let previous = "";
    for (const { segment } of sentences.segment(text)) {
      const line = segment.trim().replace(/^TL[; ]?DR\s*:\s*/i, "");
      const minimum = listItem || type === "td_open" || token.children.some(child => child.type === "image") ? 18 : 30;
      if (line.length >= minimum && line.length <= 260 && !/^(?:related to|closes|fixes #|stacked on|thanks|i['’]ve created this discussion)\b/i.test(line)) {
        result.push({ line, heading, previous });
      }
      previous = line.length <= 180 ? line : "";
    }
  }
  return result;
}

function pullNote(body) {
  const note = softwareNote(body);
  const text = String(body || "").replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const hasVisual = /<img\s/i.test(text) || md.parse(text, {}).some(token =>
    token.children?.some(child => child.type === "image"));
  return [note, hasVisual && "See the pull request for screenshots or figures."].filter(Boolean).join(" ");
}

const readerImpact = /breaking change|breaks compatibility|incorrect|wrong|without an error|pitfall|projection|spawn|maturity|fecundity|recruitment|ageing error|age compositions|input data|model output|stock assessment/i;
const rationale = /^(?:why\b|motivation\b|background\b|problem\b)/i;
const internalCopy = /pointer|(?:testthat|gtest)::|test fixture|snapshot artifacts|CI workflow/i;
const dependent = /^(?:they\b|it\b|its\b|this (?:would|will|also|means)|these\b|similar to\b|as noted\b|when the dropped\b)/i;
const preferred = (items, score) => [...items].sort((a, b) => score(b) - score(a))[0];
const excerpt = body => prose(body)[0]?.line || "";
function softwareNote(body) {
  const items = prose(body).flatMap(item => {
    if (internalCopy.test(item.line) || /test|checklist/i.test(item.heading)) return [];
    if (!dependent.test(item.line)) return [item];
    if (!item.previous || dependent.test(item.previous) || internalCopy.test(item.previous) ||
        item.previous.length + item.line.length > 325) return [];
    return [{ ...item, line: `${item.previous} ${item.line}` }];
  });
  const score = item => Number(rationale.test(item.heading)) * 2 +
    Number(/^(?:what\b|summary\b|feature\b)/i.test(item.heading)) * 2 +
    Number(readerImpact.test(item.line)) * 3 +
    Number(/\b(?:allows?|returns?|users?|can now|no longer|without an error)\b/i.test(item.line)) * 2 -
    Number(/\bcould be\b.{0,30}\blater\b/i.test(item.line)) * 3 -
    Number(/^(?:implements?|related to)\s+(?:the|#|discussion)/i.test(item.line));
  return preferred(items, score)?.line || "";
}

const bots = /(?:\[bot\]|^dependabot$|^renovate$)/i;
const humanLogin = login => /^[a-z\d](?:[a-z\d-]{0,38})$/i.test(login || "") && !bots.test(login);
const maintenance = /^(?:bump |chore(?:\(|:)|ci(?:\(|:)|merge branch|refactor\((?:cspell|ci|build)\))/i;
const help = new Set(["help wanted", "good first issue", "needs-testing", "needs-feedback"]);
const topic = new Set(["status: needs discussion", "newsletter-feature"]);
const labelNames = item => (item.labels || []).map(label => label.name?.toLowerCase());
const signal = item => Number(readerImpact.test(item.title)) * 3 +
  Number(/\b(?:migration|model|performance|interface|compatibility)\b/i.test(item.title));
const editorialBoost = item => labelNames(item).includes("newsletter-feature") ? 8 : 0;
const rank = (a, b) => b.score - a.score || a.url.localeCompare(b.url);
const discussionRank = (a, b) => b.engagement - a.engagement ||
  (b.latest || 0) - (a.latest || 0) || rank(a, b);
const upcomingStatus = new Map([
  ["ready", "Ready to start"], ["up next", "Up next"], ["planned", "Planned"],
  ["in progress", "Underway"], ["in review", "Under review"],
]);

async function firstIntroductions(octokit, window) {
  const authors = new Map();
  let after = null;
  for (let page = 0; page < 10; page++) {
    const result = await octokit.graphql(`query($owner: String!, $repo: String!, $number: Int!, $after: String) {
      repository(owner: $owner, name: $repo) { discussion(number: $number) {
        comments(first: 100, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes { createdAt url author { __typename login } }
        }
      } }
    }`, { owner, repo: primaryRepo, number: introductionsThread, after });
    const { nodes, pageInfo } = result.repository.discussion.comments;
    for (const { author, createdAt, url } of nodes) {
      if (author?.__typename !== "User" || !humanLogin(author.login)) continue;
      const key = author.login.toLowerCase();
      const previous = authors.get(key);
      if (!previous || Date.parse(createdAt) < Date.parse(previous.createdAt)) {
        authors.set(key, { login: author.login, url: sourceUrl(url), createdAt });
      }
    }
    if (!pageInfo.hasNextPage) return [...authors.values()].filter(item => inWindow(item.createdAt, window));
    after = pageInfo.endCursor;
  }
  throw new Error("Introduction history is incomplete; first-time posters could not be verified.");
}

async function firstTimeAuthors(octokit, items, type, queryFn) {
  const byAuthor = new Map();
  for (const item of items) {
    const author = item.user || item.author;
    if ((author?.type !== "User" && author?.__typename !== "User") || !humanLogin(author.login)) continue;
    const key = author.login.toLowerCase();
    const date = item.mergedAt || item.created_at || item.createdAt;
    const previous = byAuthor.get(key);
    if (!previous || date < previous.date) byAuthor.set(key, { ...item, date, login: author.login });
  }
  const uniqueItems = [...byAuthor.values()];
  const result = [];
  for (let start = 0; start < uniqueItems.length; start += 20) {
    const batch = uniqueItems.slice(start, start + 20);
    const definitions = batch.map((_, i) => `$q${i}: String!`).join(", ");
    const countField = type === "DISCUSSION" ? "discussionCount" : "issueCount";
    const fields = batch.map((_, i) => `prior${i}: search(query: $q${i}, type: ${type}, first: 1) { ${countField} }`).join("\n");
    const variables = Object.fromEntries(batch.map((item, i) => [`q${i}`, queryFn(item)]));
    const history = await octokit.graphql(`query(${definitions}) { ${fields} }`, variables);
    for (const [i, item] of batch.entries()) {
      const count = history[`prior${i}`]?.[countField];
      if (!Number.isInteger(count)) throw new Error("First-time author could not be verified.");
      if (count === 0) result.push({ login: item.login, url: sourceUrl(item.html_url || item.url) });
    }
  }
  return result;
}

async function collectRepository(octokit, window, warnings, notes, meta) {
  const repo = meta.name;
  const args = { owner, repo };
  const primary = repo.toLowerCase() === primaryRepo.toLowerCase();
  const since = window.start.toISOString().replace(".000Z", "Z");
  const until = new Date(+window.end - 1).toISOString();
  const queryRepo = `repo:${owner}/${repo}`;
  const dates = `${since.slice(0, 10)}..${window.end.toISOString().slice(0, 10)}`;
  const settled = async (label, run) => {
    try {
      try { return await run(); }
      catch (error) {
        if (![502, 503, 504].includes(error.status)) throw error;
        await new Promise(resolve => setTimeout(resolve, 750));
        return await run();
      }
    }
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
  const [releases, pulls, activeIssues, helpIssues, commits, discussions, introductions, milestones, reviewPulls] = await Promise.all([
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
            files(first: 15) { nodes { path } pageInfo { hasNextPage } }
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
    settled("Issues", () => pages(octokit.rest.issues.listForRepo, {
      ...args, state: "all", since, sort: "updated", direction: "desc",
    }, "Issue activity")),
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
      if (!meta.has_discussions) return [];
      const items = [];
      let after = null;
      for (let page = 0; page < 10; page++) {
        const result = await octokit.graphql(`query($owner: String!, $repo: String!, $after: String) {
          repository(owner: $owner, name: $repo) {
            discussions(first: 50, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) {
              pageInfo { hasNextPage endCursor }
              nodes { number url title body updatedAt createdAt closed author { login }
                labels(first: 25) { nodes { name } }
                comments { totalCount }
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
    primary && meta.has_discussions ? settled("Introductions", () => firstIntroductions(octokit, window)) : [],
    settled("Milestones", () => pages(octokit.rest.issues.listMilestones, { ...args, state: "open" }, "Milestones")),
    settled("Active PRs", () => pages(octokit.rest.pulls.list, {
      ...args, state: "all", sort: "updated", direction: "desc",
    }, "Active PRs", items => Date.parse(items.at(-1)?.updated_at) < +window.start)),
  ]);
  const candidates = { changes: [], conversations: [], invitations: [], roadmap: [] };
  const story = (item, url, fields = {}) => ({
    title: humanTitle(item.title), url: sourceUrl(url), note: excerpt(item.body), score: signal(item),
    repository: primary ? undefined : repo, ...fields,
  });
  const localPRRefs = new RegExp(`https://github\\.com/${owner}/${repo.replace(/[^\\w-]/g, "\\$&")}/pull/(\\d+)|(?<![\\w/])#(\\d+)`, "gi");
  const roadmapStart = window.end.toISOString().slice(0, 10);
  const roadmapEnd = new Date(+window.end + 90 * 86400000).toISOString().slice(0, 10);
  for (const milestone of milestones) {
    const due = milestone.due_on?.slice(0, 10);
    if (milestone.state !== "open" || !due || due < roadmapStart || due >= roadmapEnd) continue;
    candidates.roadmap.push(story({ ...milestone, body: milestone.description }, milestone.html_url, {
      status: `Milestone target: ${new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" }).format(new Date(milestone.due_on))}`,
      score: 30 - (Date.parse(due) - Date.parse(roadmapStart)) / (7 * 86400000),
    }));
  }
  const covered = new Set();
  const featuredReleases = releases.filter(r => !r.draft && inWindow(r.published_at, window))
    .sort((a, b) => Number(a.prerelease) - Number(b.prerelease) || b.published_at.localeCompare(a.published_at))
    .slice(0, 3);
  for (const release of featuredReleases) {
    const mentions = String(release.body || "").matchAll(localPRRefs);
    for (const [, urlNumber, localNumber] of mentions) covered.add(Number(urlNumber || localNumber));
    candidates.changes.push(story({ ...release, title: release.name || release.tag_name }, release.html_url, {
      status: release.prerelease ? "Pre-release" : "Released", score: release.prerelease ? 10 : 20,
    }));
  }
  const merged = pulls.filter(item => inWindow(item.mergedAt, window));
  const contributors = primary ? await settled("First-time contributors", () => firstTimeAuthors(octokit, merged, "ISSUE",
    item => `${queryRepo} is:pr is:merged base:${meta.default_branch} author:${item.login} merged:<${since}`)) : [];
  
  const newIssues = activeIssues.filter(item => !item.pull_request && inWindow(item.created_at, window));
  const firstIssueOpeners = primary ? await settled("First-time issue openers", () => firstTimeAuthors(octokit, newIssues, "ISSUE",
    item => `${queryRepo} is:issue author:${item.login} created:<${since}`)) : [];
    
  const newDiscussions = discussions.filter(item => item.number !== introductionsThread && inWindow(item.createdAt, window));
  const firstDiscussionOpeners = primary ? await settled("First-time discussion openers", () => firstTimeAuthors(octokit, newDiscussions, "DISCUSSION",
    item => `${queryRepo} author:${item.login} created:<${since}`)) : [];

  const released = releases.filter(item => !item.draft && item.published_at && +new Date(item.published_at) < +window.end);
  if (released.length) {
    const prNumbers = new Set(merged.map(item => item.number));
    for (const release of released) {
      for (const [, urlNumber, localNumber] of String(release.body || "").matchAll(localPRRefs)) {
        const number = Number(urlNumber || localNumber);
        if (prNumbers.has(number)) covered.add(number);
      }
    }
  }
  const linkedIssues = new Set();
  for (const item of merged) {
    for (const linked of item.closingIssuesReferences.nodes) linkedIssues.add(linked.url);
    if (covered.has(item.number)) continue;
    if (bots.test(item.user?.login || "") || maintenance.test(item.title)) continue;
    const paths = item.files?.nodes || [];
    if (!editorialBoost(item) && (paths.length && !item.files.pageInfo.hasNextPage &&
        paths.every(file => /^(?:tests?\/|\.github\/)/i.test(file.path)) ||
        /^(?:fix|refactor|docs)\([^)]*\btests?\b/i.test(item.title))) continue;
    const note = pullNote(item.body);
    candidates.changes.push(story(item, item.html_url, {
      status: "Recently merged",
      note,
      score: signal(item) + 4 + editorialBoost(item) + Number(readerImpact.test(note)) * 3 +
        Number(/^(?:feat|fix)[(:]/i.test(item.title)) * 2,
    }));
  }
  const mergedShas = new Set(merged.map(item => item.mergeCommit?.oid));
  const possibleCommits = commits.filter(item => !mergedShas.has(item.sha) &&
    !maintenance.test(item.commit.message) && !bots.test(item.author?.login || "") &&
    inWindow(item.commit.committer?.date, window));
  possibleCommits.sort((a, b) => signal({ title: b.commit.message }) - signal({ title: a.commit.message }));
  for (const item of possibleCommits.slice(0, 20)) {
    if (candidates.changes.length >= 5) break;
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
  if (candidates.changes.length < 5 && possibleCommits.length > 20) {
    notes.push("Direct commit review limited to the top 20 candidates.");
  }
  const resolved = activeIssues.filter(item => !item.pull_request && !linkedIssues.has(item.html_url) &&
    inWindow(item.closed_at, window) && ["completed", "not_planned"].includes(item.state_reason) &&
    !bots.test(item.user?.login || ""));
  for (let index = 0; index < resolved.length; index += 30) {
    const batch = resolved.slice(index, index + 30);
    const closures = await settled("Issue closures", async () => {
      const { nodes } = await octokit.graphql(`query($ids: [ID!]!) {
        nodes(ids: $ids) { ... on Issue {
          subIssuesSummary { total completed }
          timelineItems(last: 1, itemTypes: [CLOSED_EVENT]) { nodes { ... on ClosedEvent {
            createdAt url closer { __typename } stateReason
          } } }
        } }
      }`, { ids: batch.map(item => item.node_id) });
      return nodes;
    });
    for (const [i, detail] of closures.entries()) {
      const item = batch[i];
      const closure = detail?.timelineItems.nodes[0];
      if (!inWindow(closure?.createdAt, window) || !["COMPLETED", "NOT_PLANNED"].includes(closure.stateReason) ||
          closure.closer?.__typename === "PullRequest") continue;
      const completed = closure.stateReason === "COMPLETED";
      if (!completed && !(signal(item) || editorialBoost(item) || labelNames(item).some(label => topic.has(label)))) continue;
      const updates = await settled(`Issue #${item.number} resolution comments`, () =>
        pages(octokit.rest.issues.listComments, { ...args, issue_number: item.number, since }, "Resolution comments"));
      const resolution = preferred(updates.filter(comment => inWindow(comment.created_at, window) &&
        Date.parse(comment.created_at) <= Date.parse(closure.createdAt) && Date.parse(comment.updated_at) < +window.end &&
        !bots.test(comment.user?.login || "")).flatMap(comment => prose(comment.body).map(({ line }) => ({
          line, url: sourceUrl(comment.html_url),
        }))).filter(({ line }) => /\b(?:resolved|fixed upstream|decision|decided|agreed|superseded|closing|not planned)\b/i.test(line)),
      ({ line }) => Number(readerImpact.test(line)));
      if (!completed && !resolution) continue;
      const epic = detail.subIssuesSummary;
      const epicDone = completed && epic.total > 0 && epic.completed === epic.total;
      const score = signal(item) + editorialBoost(item) + Number(Boolean(resolution)) * 4;
      if (epicDone || score >= 3 || labelNames(item).some(label => /^(?:bug|epic|roadmap)$/.test(label))) {
        candidates.changes.push(story(item, item.html_url, {
          status: epicDone ? "Parent issue closed" : completed ? "Issue closed as completed" : "Issue closed as not planned",
          note: epicDone ? `${epic.completed} of ${epic.total} sub-issues are currently closed.` : "",
          update: resolution || { line: "See the issue closure", url: sourceUrl(closure.url) },
          updateLabel: "Resolution", score: score + (epicDone ? 16 : 3),
        }));
        linkedIssues.add(item.html_url);
      }
    }
  }
  candidates.changes.sort(rank);
  for (const item of helpIssues) {
    if (item.pull_request || item.assignee || item.assignees?.length || item.state !== "open" ||
        linkedIssues.has(item.html_url) || item.locked || bots.test(item.user?.login || "")) continue;
    candidates.invitations.push(story(item, item.html_url, {
      status: labelNames(item).includes("good first issue") ? "Good first issue" : "Open request",
      note: softwareNote(item.body),
      action: "Comment on the issue if you can help.",
      score: signal(item) + editorialBoost(item),
    }));
  }
  candidates.invitations.sort(rank);
  const invited = new Set(candidates.invitations.slice(0, 5).map(item => item.url));
  const threads = discussions.filter(item => !primary || item.number !== introductionsThread).map(item => ({
    ...item, html_url: item.url, labels: item.labels.nodes, user: item.author, discussion: true,
  })).concat(activeIssues.filter(item =>
    !item.pull_request && !linkedIssues.has(item.html_url) && !invited.has(item.html_url) &&
    inWindow(item.updated_at, window) && (labelNames(item).some(label => topic.has(label)) || item.comments > 0)));
  const reviewThreads = reviewPulls.filter(item => Date.parse(item.updated_at) >= +window.start &&
    Date.parse(item.created_at) < +window.end && !maintenance.test(item.title) && !bots.test(item.user?.login || ""))
    .map(item => ({ ...item, review: true }));
  for (const item of reviewThreads.filter(item => item.state === "open" &&
      item.base?.ref === meta.default_branch &&
      (inWindow(item.created_at, window) || inWindow(item.updated_at, window)))) {
    const note = pullNote(item.body);
    if (!note && !editorialBoost(item)) continue;
    candidates.changes.push(story(item, item.html_url, {
      status: item.draft ? "Draft PR" : "Open for review", open: true, note,
      score: signal(item) + editorialBoost(item) + Number(readerImpact.test(note)) * 3 +
        Number(inWindow(item.created_at, window)) * 2,
    }));
  }
  const threadPriority = item => signal(item) + editorialBoost(item) + Number(Boolean(item.answer)) * 3 +
    Math.min(3, item.comments?.totalCount ?? item.comments ?? 0);
  threads.sort((a, b) => threadPriority(b) - threadPriority(a) ||
    (b.updatedAt || b.updated_at).localeCompare(a.updatedAt || a.updated_at) || a.html_url.localeCompare(b.html_url));
  reviewThreads.sort((a, b) => threadPriority(b) - threadPriority(a) || b.updated_at.localeCompare(a.updated_at));
  const pullByNumber = new Map(merged.map(item => [item.number, {
    title: item.title, html_url: item.html_url, created_at: item.created_at, merged_at: item.mergedAt,
  }]));
  if (threads.length > 15) notes.push("Conversation review limited to the top 15 candidates.");
  if (reviewThreads.length > 15) notes.push("PR review collection limited to the top 15 active PRs.");
  for (const item of [...threads.slice(0, 15), ...reviewThreads.slice(0, 15)]) {
    if (bots.test(item.user?.login || "")) continue;
    const updates = await settled(`Conversation #${item.number} comments`, async () => {
      if (item.review) {
        const pullArgs = { ...args, pull_number: item.number };
        const [reviews, inline, conversation] = await Promise.all([
          settled(`PR #${item.number} reviews`, () => pages(octokit.rest.pulls.listReviews, pullArgs, "PR reviews")),
          settled(`PR #${item.number} inline comments`, () => pages(octokit.rest.pulls.listReviewComments, { ...pullArgs, since }, "PR inline comments")),
          settled(`PR #${item.number} discussion`, () => pages(octokit.rest.issues.listComments, { ...args, issue_number: item.number, since }, "PR discussion")),
        ]);
        return reviews.filter(review => review.submitted_at).map(review => ({
          ...review, created_at: review.submitted_at, updated_at: review.submitted_at,
        })).concat(inline, conversation);
      }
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
    const answer = item.answer && inWindow(item.answer.createdAt, window) && +new Date(item.answer.updatedAt) < +window.end
      ? item.answer : null;
    const comments = updates.filter(comment => inWindow(comment.createdAt || comment.created_at, window) &&
      +new Date(comment.updatedAt || comment.updated_at) < +window.end &&
      !bots.test((comment.author || comment.user)?.login || ""));
    const opening = +new Date(item.updatedAt || item.updated_at) < +window.end ? item.body : "";
    if (!comments.length && (item.review || (!(inWindow(item.createdAt || item.created_at, window) && opening) && !answer))) continue;
    const evidence = comment => prose(comment.body).map(({ line }) => ({
      line, url: sourceUrl(comment.html_url || comment.url),
    }));
    const statements = comments.flatMap(evidence);
    const questionScore = ({ line }) => Number(readerImpact.test(line)) * 3 +
      Number(/^(?:can|could|should|how|what|when|which|why|do we)\b/i.test(line)) * 2;
    const question = preferred(statements.concat(evidence({ body: opening, html_url: item.html_url }))
      .filter(({ line }) => line.endsWith("?")), questionScore);
    const followUps = [];
    const checked = new Set();
    for (const comment of comments) {
      const progress = String(comment.body || "").split(/\r?\n/).filter(line =>
        !/^\s*>/.test(line) && /\b(?:done in|implemented (?:in|by)|merged (?:in|as)|opened|pull requests?)\b/i.test(line));
      for (const line of progress) {
        const refs = line.matchAll(localPRRefs);
        for (const [, urlNumber, localNumber] of refs) {
          const number = Number(urlNumber || localNumber);
          if (checked.has(number) || (item.review && number === item.number)) continue;
          checked.add(number);
          if (!pullByNumber.has(number)) {
            try {
              const { data } = await octokit.rest.pulls.get({ ...args, pull_number: number });
              pullByNumber.set(number, data);
            } catch (error) {
              if (error.status !== 404) warnings.push(`Could not check follow-up PR #${number} (HTTP ${error.status || "unknown"}).`);
              pullByNumber.set(number, null);
            }
          }
          const pull = pullByNumber.get(number);
          if (pull && +new Date(pull.created_at) < +window.end &&
              (inWindow(pull.created_at, window) || inWindow(pull.merged_at, window))) {
            followUps.push({
              number, title: humanTitle(pull.title), url: sourceUrl(pull.html_url),
              status: pull.merged_at && +new Date(pull.merged_at) < +window.end ? "Merged" : "Proposed",
            });
          }
          if (followUps.length === 2 || checked.size === 4) break;
        }
        if (followUps.length === 2 || checked.size === 4) break;
      }
      if (followUps.length === 2 || checked.size === 4) break;
    }
    const proposalPattern = /\b(?:propos(?:e|al)|suggest|prefer|recommend|instead|trade.off|should|it makes sense)\b/i;
    const allUpdates = statements.filter(({ line, url }) =>
      url !== question?.url && !line.endsWith("?") && proposalPattern.test(line) && !dependent.test(line))
      .sort((a, b) => (Number(readerImpact.test(b.line)) * 3 + Number(/recommend|prefer|instead|trade.off/i.test(b.line)) * 2) -
                      (Number(readerImpact.test(a.line)) * 3 + Number(/recommend|prefer|instead|trade.off/i.test(a.line)) * 2));
    const highlights = [];
    if (answer) highlights.push({ ...evidence(answer)[0], label: "Accepted answer" });
    const seenUrls = new Set(highlights.map(h => h.url));
    for (const stmt of allUpdates) {
      if (highlights.length >= 3) break;
      if (!seenUrls.has(stmt.url)) {
        seenUrls.add(stmt.url);
        highlights.push({ ...stmt, label: item.review ? "Review perspective" : "Point raised" });
      }
    }
    const people = new Set(comments.map(comment => (comment.author || comment.user)?.login).filter(Boolean));
    if (!question && !highlights.length && !followUps.length &&
        !(people.size >= 2 && editorialBoost(item))) continue;
    const latest = Math.max(Date.parse(item.createdAt || item.created_at) || 0,
      Date.parse(answer?.createdAt) || 0, ...comments.map(comment => Date.parse(comment.createdAt || comment.created_at)));
    const activity = new Set(comments.map(comment => comment.html_url || comment.url)).size;
    candidates.conversations.push(story(item, item.html_url, {
      score: signal(item) + editorialBoost(item) + Math.min(people.size, 3) +
        Number(Boolean(question)) * 4 + highlights.length * 2 +
        Number(Boolean(answer)) * 7 + followUps.length * 5,
      note: question ? "" : excerpt(opening),
      question,
      highlights,
      followUps,
      latest,
      engagement: Math.log2(1 + activity) + 2 * (latest - +window.start) / (+window.end - +window.start),
    }));
  }
  return { roadmap: candidates.roadmap, changes: candidates.changes, conversations: candidates.conversations,
    invitations: candidates.invitations.slice(0, 5), introductions, contributors,
    firstIssueOpeners, firstDiscussionOpeners };
}

async function projectProgress(octokit, publicRepos, warnings) {
  const boards = [];
  let after = null;
  for (let page = 0; page < 10; page++) {
    const result = await octokit.graphql(`query($owner: String!, $after: String) {
      organization(login: $owner) { projectsV2(first: 50, after: $after) {
        pageInfo { hasNextPage endCursor }
        nodes { number public closed }
      } }
    }`, { owner, after });
    const connection = result.organization.projectsV2;
    boards.push(...connection.nodes.filter(board => board.public && !board.closed));
    if (!connection.pageInfo.hasNextPage) break;
    after = connection.pageInfo.endCursor;
    if (page === 9) warnings.push("Public Projects discovery reached its page limit.");
  }
  const stories = [];
  for (const board of boards) {
    after = null;
    try {
      for (let page = 0; page < 10; page++) {
        const result = await octokit.graphql(`query($owner: String!, $number: Int!, $after: String) {
          organization(login: $owner) { projectV2(number: $number) { public closed url
            items(first: 50, after: $after) {
              pageInfo { hasNextPage endCursor }
              nodes {
                isArchived
                fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt } }
                content {
                  ... on Issue { title url closed body subIssuesSummary { total } repository { nameWithOwner isPrivate }
                  }
                }
              }
            }
          } }
        }`, { owner, number: board.number, after });
        const project = result.organization.projectV2;
        if (!project?.public || project.closed) break;
        for (const { content, isArchived, fieldValueByName: status } of project.items.nodes) {
          if (isArchived || !content?.repository || content.closed || content.repository.isPrivate ||
              !publicRepos.has(content.repository.nameWithOwner.toLowerCase())) continue;
          const label = upcomingStatus.get(status?.name.trim().toLowerCase());
          if (!label) continue;
          const name = content.repository.nameWithOwner.split("/")[1];
          stories.push({
            title: humanTitle(content.title), url: sourceUrl(content.url), status: label,
            projectUrl: sourceUrl(project.url),
            repository: name.toLowerCase() === primaryRepo.toLowerCase() ? undefined : name,
            note: softwareNote(content.body),
            score: (/^(?:Ready|Up next|Planned)/.test(label) ? 10 : 4) + Math.min(content.subIssuesSummary?.total || 0, 10) + signal(content),
            latest: Date.parse(status.updatedAt) || 0,
          });
        }
        if (!project.items.pageInfo.hasNextPage) break;
        after = project.items.pageInfo.endCursor;
        if (page === 9) warnings.push(`Public project #${board.number}: item review reached its page limit.`);
      }
    } catch (error) {
      warnings.push(`Public project #${board.number} unavailable (${error.status ? `HTTP ${error.status}` : error.message}).`);
    }
  }
  return stories;
}

async function collectGithub(octokit, window, warnings, notes = []) {
  const repositories = [];
  let page = 0;
  for await (const response of octokit.paginate.iterator(octokit.rest.repos.listForOrg, { org: owner, type: "public", per_page: 100 })) {
    repositories.push(...response.data.filter(meta => !meta.private && meta.visibility === "public" && !meta.disabled));
    if (!/rel="next"/.test(response.headers.link || "")) break;
    if (++page === 10) {
      warnings.push("Public repository discovery reached its page limit.");
      break;
    }
  }
  const result = { changes: [], conversations: [], invitations: [], roadmap: [],
    introductions: [], contributors: [], firstIssueOpeners: [], firstDiscussionOpeners: [] };
  const publicRepos = new Set(repositories.map(meta => `${owner}/${meta.name}`.toLowerCase()));
  const projects = projectProgress(octokit, publicRepos, warnings).catch(error => {
    warnings.push(`Public Projects unavailable (${error.status ? `HTTP ${error.status}` : error.message}). Verify project progress manually.`);
    return [];
  });
  for (const meta of repositories) {
    const repoWarnings = [];
    const repoNotes = [];
    try {
      const collected = await collectRepository(octokit, window, repoWarnings, repoNotes, meta);
      for (const [section, items] of Object.entries(collected)) result[section].push(...items);
    } catch (error) {
      repoWarnings.push(`Repository collection failed (${error.status ? `HTTP ${error.status}` : error.message}).`);
    }
    warnings.push(...repoWarnings.map(message => `${meta.name}: ${message}`));
    notes.push(...repoNotes.map(message => `${meta.name}: ${message}`));
  }
  result.roadmap.push(...await projects);
  for (const section of ["changes", "conversations", "invitations", "roadmap"]) {
    const unique = new Map();
    const order = section === "conversations" ? discussionRank : section === "roadmap"
      ? (a, b) => b.score - a.score || (b.latest || 0) - (a.latest || 0) || rank(a, b) : rank;
    for (const item of result[section].sort(order)) {
      if (!unique.has(item.url)) unique.set(item.url, item);
    }
    const sorted = [...unique.values()];
    const primary = sorted.filter(item => !item.repository);
    const other = sorted.filter(item => item.repository);
    if (section === "changes") {
      const recent = primary.filter(item => !item.open);
      const open = primary.filter(item => item.open);
      const selected = [...recent.slice(0, 3), ...open.slice(0, 2)];
      const missing = !open.length ? other.find(item => item.open)
        : !recent.length ? other.find(item => !item.open) : undefined;
      if (missing) selected.push(missing);
      selected.push(...primary.filter(item => !selected.includes(item)));
      if (!missing && other.length) selected.push(other[0]);
      result[section] = selected.slice(0, 5).sort((a, b) => Number(Boolean(a.open)) - Number(Boolean(b.open)));
    } else {
      result[section] = [...primary, ...other.slice(0, 1)].slice(0, section === "conversations" ? 3 : 5);
    }
  }
  return result;
}

function eventDate(event) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: event.allDay ? "UTC" : zone, month: "long", day: "numeric",
    ...(event.allDay ? {} : { hour: "numeric", minute: "2-digit", timeZoneName: "short" }),
  }).format(event.start) + (event.allDay ? " (all day)" : "");
}

function draftIssue(month, data, events, posts = []) {
  const monthName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long", year: "numeric" })
    .format(day(`${month}-01`));
  const filePaths = /(?<![\w/])(?:[\w.-]+\/)+([\w.-]+\.(?:rmd|qmd|md|r|cpp|hpp|c|h|py|json|ya?ml|csv|tsv|scss|css|js|html|txt))\b/gi;
  const namesOnly = text => text.replace(filePaths, "$1");
  const linkedText = (text, url) => {
    let result = "";
    let start = 0;
    for (const match of text.matchAll(filePaths)) {
      result += markdownText(text.slice(start, match.index)) + `[${markdownText(match[1])}](${url})`;
      start = match.index + match[0].length;
    }
    return result + markdownText(text.slice(start));
  };
  const evidenceLink = item => `[${markdownText(namesOnly(item.line))}](${item.url})`;
  const headline = item => {
    const chips = [item.repository, item.status].filter(Boolean).map(text => `\`${text}\``).join(" ");
    return `### [${markdownText(namesOnly(item.title))}](${item.url})${chips ? ` ${chips}` : ""}`;
  };
  const story = item => [
    headline(item),
    item.note ? linkedText(item.note, item.url) : "",
    item.update && `**${item.updateLabel}:** ${evidenceLink(item.update)}`,
    item.action && markdownText(item.action),
  ].filter(Boolean).join("\n\n");
  const discussion = item => {
    const developments = [
      ...(item.highlights || []).map(h => `- **${h.label}:** ${evidenceLink({ ...h, line: `“${h.line}”` })}`),
      ...(item.followUps || []).map(pull => `- A related change ${pull.status === "Merged" ? "was merged" : "was proposed"}: ${evidenceLink({ ...pull, line: pull.title })}.`),
    ];
    return [
      headline(item),
      item.question ? evidenceLink(item.question) : item.note && linkedText(item.note, item.url),
      developments.length ? developments.join("\n") : "No clear answer or next step surfaced in the reporting period.",
    ].filter(Boolean).join("\n\n");
  };
  const welcome = new Map();
  for (const [label, entries] of [
    ["First merged FIMS PR", data.contributors || []],
    ["First FIMS issue", data.firstIssueOpeners || []],
    ["First FIMS discussion", data.firstDiscussionOpeners || []],
    ["Introduction", data.introductions || []],
  ]) {
    for (const entry of entries) {
      const key = entry.login.toLowerCase();
      if (!welcome.has(key)) welcome.set(key, { login: entry.login, links: [] });
      welcome.get(key).links.push(`[${label}](${entry.url})`);
    }
  }
  const welcomes = [...welcome.values()].sort((a, b) => a.login.localeCompare(b.login))
    .map(entry => `- **${markdownText(entry.login)}** — ${entry.links.join(" · ")}`);
  return [
    `Subject: FIMS Newsletter | ${monthName}\nPreview: What changed, where to weigh in, and what's coming up.`,
    "# FIMS Newsletter", markdownText(monthName), `## ${sections[0]}`,
    [`## ${sections[2]}`, ...data.changes.map(story)].join("\n\n"),
    ["## Roadmap progress", ...(data.roadmap || []).map(story)].join("\n\n"),
    ["## On the FIMS blog", ...posts.map(post => `- [${markdownText(post.title)}](${post.url})`)].join("\n\n"),
    [`## ${sections[3]}`, ...data.conversations.map(discussion)].join("\n\n"),
    [`## ${sections[1]}`, ...data.invitations.map(story)].join("\n\n"),
    ["## Welcome to FIMS", ...welcomes].join("\n\n"),
    `## ${sections[4]}`,
    [`## ${sections[5]}`, ...events.map(e => `- **${markdownText(e.title)}** — ${markdownText(eventDate(e))}`),
      `\n[View the FIMS community calendar](${calendarPage})`].join("\n"),
  ].join("\n\n") + "\n";
}

function renderIssue(markdown, mode = "final") {
  const preview = mode === "preview";
  const final = !preview && mode !== "brevo-draft";
  const [subjectLine, previewLine, ...body] = markdown.split(/\r?\n/);
  const subject = subjectLine.match(/^Subject: (.+)$/)?.[1]?.trim();
  const preheader = previewLine?.match(/^Preview: (.+)$/)?.[1]?.trim();
  if (!subject || !preheader || !body.some(line => line === "# FIMS Newsletter")) {
    throw new Error("Expected Subject, Preview, and a FIMS Newsletter heading.");
  }
  if (final && /\b(?:TODO|TBD|EDITOR NOTE)\b|\[(?:add|replace|verify|editor|insert)\b/i.test(markdown)) {
    throw new Error("Remove editorial placeholders before final rendering.");
  }
  const tokens = md.parse(body.join("\n"), {});
  const blocks = [];
  const isSection = token => token.type === "heading_open" && token.tag === "h2" && token.level === 0;
  for (let i = 0; i < tokens.length; i++) {
    if (isSection(tokens[i])) {
      let next = i + 3;
      while (next < tokens.length && !isSection(tokens[next])) next++;
      const heading = tokens[i + 1].content;
      if (next > i + 3 || heading === sections[0]) {
        blocks.push({ heading, tokens: tokens.slice(i, next) });
      }
      i = next - 1;
    } else {
      if (!blocks.length) blocks.push({ tokens: [] });
      blocks.at(-1).tokens.push(tokens[i]);
    }
  }
  const [masthead, ...bodyBlocks] = blocks;
  const notes = bodyBlocks.filter(block => block.heading === sections[0]);
  if (notes.length > 1) throw new Error(`Use only one "${sections[0]}" section.`);
  const note = notes[0];
  const hasNote = note?.tokens.some((token, i) => token.type === "inline" &&
    note.tokens[i - 1]?.type === "paragraph_open" &&
    token.content.replace(/<!--[\s\S]*?-->/g, "").trim());
  if (final && !hasNote) {
    throw new Error(`Write a community note under "${sections[0]}" before exporting the final newsletter.`);
  }
  const notePrompt = preview
    ? "**Editor to fill in.** Write a short note here about the people behind FIMS: a community win, a member story, a thank-you, or one question for readers."
    : "[Replace this with your community note before sending.]";
  const noteContent = hasNote ? note : {
    heading: sections[0],
    tokens: md.parse(`## ${sections[0]}\n\n${notePrompt}`, {}),
  };
  const orderedBlocks = [noteContent, ...bodyBlocks.filter(block => block !== note)];
  const styles = {
    h1: "font-family:Georgia,serif;font-size:46px;line-height:1.05;margin:10px 0 12px;color:#ffffff",
    h2: "font-family:Georgia,serif;margin:0 0 14px;font-size:26px;line-height:1.2;color:#09414a",
    h3: "margin:18px 0 5px;font-size:17px;line-height:1.35;color:#213f4b",
    p: "margin:0 0 12px;line-height:1.55",
    a: "color:#0b535d;text-decoration:underline",
    blockquote: "margin:14px 0;padding:12px 14px 1px;border-left:3px solid #d38b27;background:#ffffff",
    ul: "margin:0 0 14px;padding-left:22px",
    li: "padding:0 0 7px",
    code: "border-radius:4px;padding:2px 6px;font-size:11px;font-family:Arial,sans-serif;font-weight:bold;letter-spacing:0.5px;text-transform:uppercase;vertical-align:middle;margin-left:6px",
  };
  const mastheadStyles = {
    ...styles,
    p: "margin:0;color:#e4f0f1;font-size:16px;line-height:1.45",
    a: "color:#ffffff;text-decoration:underline",
  };
  function styleTokens(items, activeStyles, calendarButton) {
    for (const token of items) {
      if (token.nesting === 1 && activeStyles[token.tag]) token.attrSet("style", activeStyles[token.tag]);
      if (token.type === "code_inline" && activeStyles.code) {
        let bg = "#ebeeef";
        let color = "#213f4b";
        const text = token.content.toLowerCase();
        if (text.includes("merged") || text.includes("completed") || text.includes("released") || text.includes("landed")) {
          bg = "#d6ebff"; color = "#004791"; // Blue
        } else if (text.includes("review") || text.includes("open") || text.includes("ready") || text.includes("underway") || text.includes("first issue")) {
          bg = "#d1f4e1"; color = "#006233"; // Green
        } else if (text.includes("draft") || text.includes("planned") || text.includes("up next")) {
          bg = "#ffead1"; color = "#964500"; // Orange
        } else if (text.includes("not planned")) {
          bg = "#ffe1e1"; color = "#a60000"; // Red
        } else if (text.includes("milestone")) {
          bg = "#e4d9ff"; color = "#43149e"; // Purple
        }
        token.attrSet("style", `background:${bg};color:${color};${activeStyles.code}`);
      }
      if (token.type === "image") throw new Error("This email renderer supports text and links, not images.");
      if (token.type === "link_open") {
        const href = token.attrGet("href");
        if (!/^https:\/\/[^/?#]+/i.test(href)) throw new Error("Email links must be absolute HTTPS URLs.");
        const url = new URL(href);
        if (url.username || url.password) throw new Error("Email links must not contain credentials.");
        if (calendarButton && href === calendarPage) {
          token.attrSet("style", "display:inline-block;padding:10px 16px;background:#09414a;color:#ffffff;border-radius:6px;font-weight:bold;text-decoration:underline");
        }
      }
      if (token.children) styleTokens(token.children, activeStyles, calendarButton);
    }
  }
  function plainInline(inline) {
    const parts = [];
    const links = [];
    for (const token of inline.children || []) {
      if (token.type === "link_open") links.push(token.attrGet("href"));
      if (token.type === "link_close") parts.push(` (${links.pop()})`);
      if (["text", "html_inline"].includes(token.type)) parts.push(token.content);
      if (token.type === "code_inline") parts.push(`[${token.content}]`);
      if (["softbreak", "hardbreak"].includes(token.type)) parts.push("\n");
    }
    return parts.join("");
  }
  const footer = `Have a story, event, or question? [🐛 Open an issue](https://github.com/NOAA-FIMS/FIMS/issues/new/choose) or [✉️ contact us](https://noaa-fims.github.io/about/contact.html).\n\nFIMS newsletter`;
  const unsubscribe = preview ? "Unsubscribe link added in Brevo" : "{{ unsubscribe }}";
  const literalBraces = html => html.replace(/[{}]/g, brace => brace === "{" ? "&#123;" : "&#125;");
  const renderTokens = (content, activeStyles = styles, calendarButton = false) => {
    styleTokens(content, activeStyles, calendarButton);
    return literalBraces(md.renderer.render(content, md.options, {}));
  };
  const panelStyles = {
    [sections[0]]: "background:#fef9f2;border-top:5px solid #f5ae4b;padding:20px 20px 9px",
    [sections[1]]: "background:#e4f0f1;border-left:4px solid #1c7d8b;padding:16px 16px 5px",
    [sections[5]]: "background:#f7fafb;border:1px solid #bed9de;padding:16px 16px 5px",
  };
  const sectionIcons = new Map([
    [sections[0], "&#x1F41F;"],
    [sections[1], "&#x1F91D;"],
    [sections[2], "&#x1F4BB;"],
    [sections[3], "&#x1F4AC;"],
    ["Welcome to FIMS", "&#x1F44B;"],
    ["Roadmap progress", "&#x1F5FA;&#xFE0F;"],
    [sections[5], "&#x1F4C5;"],
  ]);
  const sectionsHtml = orderedBlocks.map(({ heading, tokens: content }) => {
    const panel = Object.hasOwn(panelStyles, heading) ? panelStyles[heading] : "border-top:1px solid #cfd5d8;padding-top:18px";
    const icon = sectionIcons.get(heading);
    const html = renderTokens(content, styles, heading === sections[5]);
    const decorated = icon ? html.replace(/^<h2\b[^>]*>/, opening =>
      `${opening}<span aria-hidden="true" style="font-size:0.85em;margin-right:8px">${icon}</span>`) : html;
    return `<section style="margin:0 0 24px;${panel}">${decorated}</section>`;
  }).join("\n");
  const mastheadHtml = renderTokens(masthead.tokens, mastheadStyles);
  const footerTokens = md.parse(footer, {});
  return {
    contentHtml: `${mastheadHtml}${sectionsHtml}`,
    html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${literalBraces(escape(subject))}</title></head>
<body style="margin:0;background:#ebeeef;color:#213f4b;font-family:Arial,sans-serif;font-size:16px;line-height:1.55">
<span style="display:none;max-height:0;overflow:hidden;mso-hide:all">${literalBraces(escape(preheader))}</span>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#ebeeef"><tr><td align="center" style="padding:14px 10px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:640px;margin:auto;background:#ffffff;text-align:left;overflow-wrap:anywhere">
${preview ? '<tr><td style="padding:9px 22px;background:#fdebd3;color:#573301;font-size:13px;font-weight:bold">Editorial preview — not ready to send.</td></tr>' : ""}
<tr><td style="background:#09414a;border-bottom:6px solid #4896a1;padding:26px 22px 22px">
<header><p style="margin:0;color:#bed9de;font-size:12px;letter-spacing:1.5px;font-weight:bold">FISHERIES INTEGRATED MODELING SYSTEM</p>${mastheadHtml}</header>
</td></tr>
<tr><td style="padding:22px 22px 0"><main>${sectionsHtml}</main></td></tr>
<tr><td style="background:#e4f0f1;padding:18px 22px;font-size:14px"><footer>${renderTokens(footerTokens)}${preview ? unsubscribe : `<a href="${unsubscribe}" style="${styles.a}">Unsubscribe</a>`}</footer></td></tr>
</table></td></tr></table></body></html>\n`,
    text: [subject, preheader, ...[masthead, ...orderedBlocks].flatMap(block => block.tokens.filter(t => t.type === "inline").map(plainInline)),
      ...footerTokens.filter(t => t.type === "inline").map(plainInline), `Unsubscribe: ${unsubscribe}`].join("\n\n") + "\n",
  };
}

function runSummary(issue, preview, brevo, warnings, revision) {
  function codeBlock(text, language) {
    let length = 3;
    for (const match of text.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
    const fence = "`".repeat(length);
    return `${fence}${language}\n${text.endsWith("\n") ? text : `${text}\n`}${fence}\n`;
  }
  const advisory = warnings.length ? "**Collection warnings:** Review `review.json` in the artifact before using this draft.\n\n" : "";
  const ref = /^[a-f0-9]{40}$/i.test(revision) ? revision : "HEAD";
  const storyScout = `[Before you paste into Brevo, use this prompt to generate ideas for this month's community story!](https://github.com/NOAA-FIMS/noaa-fims.github.io/blob/${ref}/.github/newsletter.md#find-this-months-community-story)\n\n`;
  const metadata = issue.split(/\r?\n/, 2).join("\n");
  const article = preview.contentHtml.replace(/ style="[^"]*"/g, "")
    .replace(/<(\/?)h([1-3])>/g, (_, close, level) => `<${close}h${Number(level) + 2}>`);
  const summary = `## Newsletter preview\n\n${advisory}**Editorial draft.** Shown with GitHub styling, not the Brevo layout.\n\n` +
    `<div>\n${article}</div>\n\n` + storyScout +
    "## Copy HTML for Brevo\n\nPaste the HTML source into Brevo's **HTML custom code** editor. Replace `[Replace this with your community note before sending.]` there and enter the subject and preview text in their separate fields.\n\n" +
    codeBlock(metadata, "text") + "\n" + codeBlock(brevo.html, "html");
  return Buffer.byteLength(summary) < 1024 * 1024 ? summary
    : `## FIMS Newsletter\n\n${advisory}${storyScout}The draft is too large for the run summary. Use \`preview.html\`, \`brevo-draft.html\`, and \`issue.md\` in the artifact.\n`;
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
    options: { month: { type: "string" }, "send-date": { type: "string" }, out: { type: "string", default: "newsletter-output" } },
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
  const [data, events, posts] = await Promise.all([
    collectGithub(new Octokit({ auth: process.env.GH_TOKEN, request: { timeout: 15000 } }), period.github, warnings, notes)
      .catch(error => {
        warnings.push(`GitHub collection failed (${error.status ? `HTTP ${error.status}` : error.message}).`);
        return { changes: [], invitations: [], conversations: [] };
      }),
    fetchCalendar(period.calendar).catch(error => {
      warnings.push(`Calendar unavailable (${error.message}); verify events manually.`);
      return [];
    }),
    fetchBlog(period.month).catch(error => {
      warnings.push(`FIMS blog unavailable (${error.message}); verify posts manually.`);
      return [];
    }),
  ]);
  const issue = draftIssue(period.month, data, events, posts);
  const preview = renderIssue(issue, "preview");
  const brevo = renderIssue(issue, "brevo-draft");
  await fs.mkdir(values.out, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(values.out, "issue.md"), issue),
    fs.writeFile(path.join(values.out, "review.json"), JSON.stringify({
      ...period, warnings, notes, calendarEventCount: events.length,
      sources: Object.fromEntries(Object.entries({ ...data, blog: posts }).map(([section, items]) =>
        [section, items.map(({ url, question, update, followUps, login, published, repository, projectUrl }) => ({
          url, questionUrl: question?.url, updateUrl: update?.url, followUps, login, published, repository, projectUrl,
        }))])),
    }, null, 2) + "\n"),
    output(values.out, preview, "preview"),
    fs.writeFile(path.join(values.out, "brevo-draft.html"), brevo.html),
  ]);
  if (process.env.GITHUB_STEP_SUMMARY) {
    await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, runSummary(issue, preview, brevo, warnings, process.env.GITHUB_SHA));
  }
  if (warnings.length) {
    for (const warning of warnings) console.warn(warning);
    process.exitCode = 2;
  }
}

module.exports = { blogPosts, calendarEvents, collectGithub, draftIssue, renderIssue, runSummary, windows };
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
