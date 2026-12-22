const { test } = require("node:test");
const assert = require("node:assert/strict");
const MarkdownIt = require("markdown-it");
const { blogPosts, calendarEvents, collectGithub, draftIssue, renderIssue, runSummary, windows } = require("./newsletter.cjs");

const empty = { changes: [], conversations: [], invitations: [] };
const link = (kind, id) => `https://github.com/NOAA-FIMS/FIMS/${kind}/${id}`;
const withCommunityNote = issue => issue.replace("## From the FIMS community",
  "## From the FIMS community\n\nThanks to everyone who tested our new worked example at Code Club.");

test("monthly windows use Eastern boundaries and validate real dates", () => {
  const { month, github, calendar } = windows("", "2026-03-01", new Date("2026-04-02T03:00:00Z"));
  assert.equal(month, "2026-03");
  assert.equal(github.start.toISOString(), "2026-03-01T05:00:00.000Z");
  assert.equal(github.end.toISOString(), "2026-04-01T04:00:00.000Z");
  assert.equal(calendar.end.toISOString(), "2026-03-31T04:00:00.000Z");
  assert.throws(() => windows("2026-02", "2026-02-31"), /Invalid calendar date/);
});

test("calendar expands recurrence, honors overrides and cancellations, and excludes restricted events", () => {
  const event = (id, fields) => [
    "BEGIN:VEVENT", `UID:${id}`, "DTSTAMP:20251201T000000Z", ...fields, "END:VEVENT",
  ];
  const feed = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//FIMS test//EN",
    ...event("club", ["SUMMARY:FIMS Code Club", "DTSTART;TZID=America/New_York:20260305T130000",
      "DTEND;TZID=America/New_York:20260305T140000", "RRULE:FREQ=WEEKLY;COUNT=4",
      "EXDATE;TZID=America/New_York:20260312T130000"]),
    ...event("club", ["SUMMARY:FIMS Code Club", "RECURRENCE-ID;TZID=America/New_York:20260319T130000",
      "DTSTART;TZID=America/New_York:20260320T120000", "DTEND;TZID=America/New_York:20260320T130000"]),
    ...event("club", ["SUMMARY:FIMS Code Club", "RECURRENCE-ID;TZID=America/New_York:20260326T130000",
      "DTSTART;TZID=America/New_York:20260326T130000", "DTEND;TZID=America/New_York:20260326T140000", "STATUS:CANCELLED"]),
    ...event("all-day", ["SUMMARY:FIMS Code Club", "DTSTART;VALUE=DATE:20260307"]),
    ...event("exclusive-end", ["SUMMARY:FIMS Code Club", "DTSTART;VALUE=DATE:20260331"]),
    ...event("private", ["SUMMARY:FIMS Code Club", "DTSTART;VALUE=DATE:20260306", "CLASS:PRIVATE"]),
    ...event("team", ["SUMMARY:Implementation Team", "DTSTART;VALUE=DATE:20260308"]),
    "END:VCALENDAR", ""].join("\r\n");
  const { calendar } = windows("2026-02", "2026-03-01", new Date("2026-03-05T05:00:00Z"));
  const events = calendarEvents(feed, calendar);
  assert.deepEqual(events.map(event => [event.start.toISOString(), event.allDay]), [
    ["2026-03-05T18:00:00.000Z", false],
    ["2026-03-07T00:00:00.000Z", true],
    ["2026-03-20T16:00:00.000Z", false],
  ]);
  assert.throws(() => calendarEvents("<html>login</html>", calendar), /complete iCalendar/);
});

test("the human-written community note leads the issue and is required for final export", () => {
  const issue = draftIssue("2026-03", empty, []);
  const preview = renderIssue(issue, "preview");
  assert.match(preview.html, /From the FIMS community[\s\S]*Editor to fill in[\s\S]*Upcoming events/);
  assert.match(preview.text, /Editor to fill in/);
  assert.doesNotMatch(preview.html, /Community corner|Software and documentation|On the FIMS blog|Welcome to FIMS/);
  assert.throws(() => renderIssue(issue), /Write a community note/);
  assert.throws(() => renderIssue(issue.replace("## From the FIMS community", "")), /Write a community note/);
  assert.throws(() => renderIssue(issue.replace("## From the FIMS community",
    "## From the FIMS community\n\n<!-- A private reminder -->")), /Write a community note/);
  const misplaced = `${issue.replace("## From the FIMS community", "")}\n## From the FIMS community\n`;
  const final = renderIssue(withCommunityNote(misplaced));
  assert.match(final.html, /From the FIMS community[\s\S]*Thanks to everyone[\s\S]*Upcoming events/);
  assert.match(final.text, /From the FIMS community[\s\S]*Thanks to everyone[\s\S]*Upcoming events/);
  assert.doesNotMatch(final.html, /Community corner|Software and documentation|Editorial preview|Editor to fill in/);
  assert.match(final.html, /href="{{ unsubscribe }}"/);
  assert.match(final.text, /View the FIMS community calendar \(https:/);
});

test("the run summary renders the preview and preserves the exact Brevo source in a separate block", () => {
  const issue = draftIssue("2026-03", empty, [], [{ title: "A blog post <script> ````", url: "https://noaa-fims.github.io/blog/post.html" }]);
  const preview = renderIssue(issue, "preview");
  const brevo = renderIssue(issue, "brevo-draft");
  const revision = "a".repeat(40);
  const summary = runSummary(issue, preview, brevo, ["Calendar data unavailable"], revision);
  const tokens = new MarkdownIt({ html: true }).parse(summary, {});
  const article = tokens.find(token => token.type === "html_block").content;
  assert.match(article, /From the FIMS community[\s\S]*Editor to fill in[\s\S]*<a href="https:\/\/noaa-fims.github.io\/blog\/post.html"/);
  assert.doesNotMatch(article, /<script>|<!doctype|style=|unsubscribe/);
  const blocks = tokens.filter(token => token.type === "fence");
  assert.equal(blocks[0].content, `${issue.split("\n", 2).join("\n")}\n`);
  assert.equal(blocks[1].info, "html");
  assert.equal(blocks[1].content, brevo.html);
  assert.match(brevo.html, /From the FIMS community<\/h2>\s*<p[^>]*>\[Replace this with your community note before sending\.\]/);
  assert.match(brevo.html, /href="{{ unsubscribe }}"/);
  assert.doesNotMatch(brevo.html, /Editorial preview|Editor to fill in/);
  assert.match(summary, /Collection warnings.*review\.json/);
  assert.doesNotMatch(summary, /Calendar data unavailable/);
  const scoutLink = `[Before you paste into Brevo, use this prompt to generate ideas for this month's community story!](https://github.com/NOAA-FIMS/noaa-fims.github.io/blob/${revision}/.github/newsletter.md#find-this-months-community-story)`;
  assert.ok(summary.includes(`${scoutLink}\n\n## Copy HTML for Brevo`));
});

test("an oversized run summary points to the artifact without truncating the draft", () => {
  const issue = draftIssue("2026-03", empty, []);
  const preview = renderIssue(issue, "preview");
  const brevo = { html: "\u{1F41F}".repeat(262144) };
  const summary = runSummary(issue, preview, brevo, []);
  assert.match(summary, /too large for the run summary.*brevo-draft\.html/);
  assert.match(summary, /newsletter\.md#find-this-months-community-story/);
  assert.doesNotMatch(summary, /```/);
});

test("blog section links every published post in the reporting month", () => {
  const card = (slug, date, title) => `<div class="quarto-post" data-listing-date-sort="${Date.parse(date)}">
    <h3 class="listing-title"><a href="../blog/${slug}.html">${title}</a></h3></div>`;
  const html = `<div class="quarto-listing">${card("older", "2026-02-28", "Too early")}
    ${card("first", "2026-03-01", "First &amp; second")}
    ${card("last", "2026-03-31", "Last")}
    ${card("next", "2026-04-01", "Too recent")}</div>`;
  const posts = blogPosts(html, "2026-03");
  assert.deepEqual(posts.map(post => post.title), ["Last", "First & second"]);
  const rendered = renderIssue(withCommunityNote(draftIssue("2026-03", empty, [], posts))).html;
  assert.match(rendered, /On the FIMS blog/);
  assert.match(rendered, /href="https:\/\/noaa-fims.github.io\/blog\/first.html"/);
  assert.doesNotMatch(rendered, /Too early|Too recent/);
  assert.throws(() => blogPosts("<html>not the FIMS blog</html>", "2026-03"), /listing was not found/);
});

test("decorative icons and reader actions preserve meaningful text and links", () => {
  const contact = "https://noaa-fims.github.io/about/contact.html";
  const issue = withCommunityNote(draftIssue("2026-03", empty, []))
    .replace("at Code Club.", `at Code Club.\n\n> **Question of the month:** What would you like to try next? [Share your idea](${contact}).`);
  const { html, text } = renderIssue(issue);
  assert.match(html, /<h2[^>]*><span aria-hidden="true"[^>]*>&#x1F41F;<\/span>From the FIMS community<\/h2>/);
  assert.match(html, /<blockquote[^>]*>[\s\S]*Question of the month:[\s\S]*Share your idea<\/a>[\s\S]*<\/blockquote>/);
  assert.match(html, /href="https:\/\/noaa-fims.github.io\/about\/calendar.html" style="display:inline-block[^"]*">View the FIMS community calendar<\/a>/);
  assert.doesNotMatch(html, /Welcome to FIMS|<(?:form|script)\b/);
  assert.ok(text.includes(`Share your idea (${contact})`));
  assert.doesNotMatch(text, /&#x1F41F;/);
});

test("renderer escapes markup and Brevo directives and rejects incomplete or credentialed content", () => {
  const issue = withCommunityNote(draftIssue("2026-03", { ...empty, changes: [{
    title: "Changes [example]", note: "<img onerror=alert(1)> {{ contact.EMAIL }}",
    url: link("pull", 1), status: "Merged; release not confirmed",
  }] }, []));
  const { html } = renderIssue(issue);
  assert.match(html, /Changes \[example\]/);
  assert.doesNotMatch(html, /<img|\{\{ contact/);
  assert.throws(() => renderIssue(`${issue}\n[Example](https://user:pass@example.com)`), /credentials/);
  assert.throws(() => renderIssue(`${issue}\n[Editor: check date]`), /placeholders/);
});

test("collection filters internal changes and surfaces the current question and verified follow-ups", async () => {
  const body = "Here is a concrete change in how model inputs are reported.";
  const discussionUrl = "https://github.com/orgs/NOAA-FIMS/discussions/1";
  const issue = (number, fields = {}) => ({ id: number, number, html_url: link("issues", number),
    title: `Issue ${number}`, body, state: "open", labels: [], ...fields });
  const request = (number, fields) => issue(number, { labels: [{ name: "good first issue" }], ...fields });
  const pr = (number, title, login) => ({ ...issue(number), html_url: link("pull", number), title,
    node_id: String(number), user: { login, type: "User" } });
  const args = [];
  const rest = {
    repos: { get: async () => ({ data: { private: false, default_branch: "main", has_discussions: true } }),
      listReleases: "releases", listCommits: "commits",
      listPullRequestsAssociatedWithCommit: async () => ({ data: [{}] }) },
    search: { issuesAndPullRequests: "pulls" },
    issues: { listForRepo: "issues", listComments: "comments" },
    pulls: { get: async ({ pull_number }) => ({ data: {
      title: "feat: Expand maturity inputs", html_url: link("pull", pull_number),
      created_at: "2026-03-05T05:00:00Z", merged_at: "2026-04-04T05:00:00Z",
    } }) },
  };
  const octokit = {
    rest,
    paginate: {
      async *iterator(method, params) {
        args.push([method, params]);
        const page = (data, next = false) => ({ data, headers: { link: next ? 'x; rel="next"' : "" } });
        if (method === "releases") yield page([{ tag_name: "v1", published_at: "2026-03-15T12:00:00Z",
          body: `${body}\nhttps://github.com/NOAA-FIMS/FIMS/pull/1`, html_url: link("releases/tag", "v1") }]);
        if (method === "pulls" && params.q.includes("is:pr")) {
          yield page([pr(1, "Released model", "returning"), pr(2, "Fix the model setup", "NewPerson"),
            pr(3, "Outside boundary", "outside"), pr(4, "fix: Change model fixtures", "NewPerson")]);
        }
        if (method === "commits") yield page([{ sha: "abc", html_url: link("commit", "abc"),
          commit: { message: "Duplicate work", committer: { date: "2026-03-16T12:00:00Z" } } }]);
        if (method === "issues" && params.labels === "good first issue") {
          yield page([request(7, { assignee: { login: "assigned" } })], true);
          yield page([request(8), request(9, { state: "closed" })]);
        }
      },
    },
    async graphql(query, vars) {
      if (vars.q0) {
        return Object.fromEntries(Object.values(vars).map((search, i) => [`prior${i}`, {
          issueCount: search.includes("author:returning") ? 1 : 0,
        }]));
      }
      if (vars.ids) return { nodes: vars.ids.map(id => ({
        number: Number(id), mergedAt: id === "3" ? "2026-04-01T04:00:00Z" : `2026-03-0${id}T05:00:00Z`,
        mergeCommit: { oid: id }, closingIssuesReferences: { nodes: [], pageInfo: {} },
        files: { nodes: [{ path: id === "4" ? "tests/test-model.R" : "R/model.R" }], pageInfo: {} },
      })) };
      if (vars.number === 801) {
        const intro = (login, createdAt, number, __typename = "User") => ({
          author: { login, __typename }, createdAt, url: link("discussions", `801#discussioncomment-${number}`),
        });
        return { repository: { discussion: { comments: vars.after ? {
          pageInfo: { hasNextPage: false },
          nodes: [intro("returning", "2026-03-07T05:00:00Z", 2),
            intro("newperson", "2026-03-08T05:00:00Z", 3), intro("bot", "2026-03-09T05:00:00Z", 4, "Bot")],
        } : {
          pageInfo: { hasNextPage: true, endCursor: "second-page" },
          nodes: [intro("Returning", "2026-02-07T05:00:00Z", 1)],
        } } } };
      }
      if (vars.number) {
        const comment = (body, number, login) => ({
          body, url: `${discussionUrl}#discussioncomment-${number}`, createdAt: `2026-03-${number}T12:00:00Z`,
          updatedAt: `2026-03-${number}T12:00:00Z`, author: { login },
        });
        return { repository: { discussion: { comments: { pageInfo: {}, nodes: [
          { ...comment("Can we keep spawning biomass as a separate model output?", "08", "a"),
            replies: { pageInfo: {}, nodes: [comment("Done in #10", "09", "b")] } },
          { ...comment("> Should we use this older model to evaluate a different question?\n\nThanks.",
            "11", "maintainer"), authorAssociation: "MEMBER", replies: { pageInfo: {}, nodes: [] } },
        ] } } } };
      }
      return { repository: { discussions: { pageInfo: {}, nodes: [{
        number: 1, title: "Input validation", url: discussionUrl, body,
        createdAt: "2026-03-02T12:00:00Z", updatedAt: "2026-03-08T12:00:00Z", labels: { nodes: [] },
      }] } } };
    },
  };
  const warnings = [];
  const { github } = windows("2026-03", "2026-04-02", new Date("2026-04-02T12:00:00Z"));
  const result = await collectGithub(octokit, github, warnings);
  assert.deepEqual(result.changes.map(item => item.title), ["v1", "Fix the model setup"]);
  assert.deepEqual(result.invitations.map(item => item.title), ["Issue 8"]);
  assert.deepEqual(result.contributors, [{ login: "NewPerson", url: link("pull", 2) }]);
  assert.deepEqual(result.introductions.map(entry => entry.login), ["newperson"]);
  assert.equal(result.conversations[0].question.line, "Can we keep spawning biomass as a separate model output?");
  assert.equal(result.conversations[0].update, undefined);
  assert.deepEqual(result.conversations[0].followUps, [{
    number: 10, title: "Expand maturity inputs", url: link("pull", 10), status: "Proposed",
  }]);
  const { html } = renderIssue(withCommunityNote(draftIssue("2026-03", result, [])));
  assert.match(html, /The question:[\s\S]*Follow-up:[\s\S]*Proposed:/);
  assert.match(html, /Welcome to FIMS[\s\S]*NewPerson[\s\S]*First merged FIMS PR[\s\S]*Introduction/);
  assert.equal((html.match(/newperson/gi) || []).length, 1);
  assert.doesNotMatch(html, /Maintainer update|this older model/);
  assert.deepEqual(warnings, []);
  assert.ok(args.some(([method, params]) => method === "commits" && params.sha === "main"));
});
