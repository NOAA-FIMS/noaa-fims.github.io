const { test } = require("node:test");
const assert = require("node:assert/strict");
const { calendarEvents, collectGithub, draftIssue, renderIssue, windows } = require("./community-digest.cjs");

const empty = { changes: [], conversations: [], invitations: [] };
const link = (kind, id) => `https://github.com/NOAA-FIMS/FIMS/${kind}/${id}`;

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

test("quiet drafts leave manual sections blank and final HTML suppresses empty sections", () => {
  const issue = draftIssue("2026-03", empty, []);
  const preview = renderIssue(issue, true);
  const final = renderIssue(issue);
  assert.match(preview.html, /Community corner/);
  assert.doesNotMatch(final.html, /Community corner|From the FIMS community|What's changed|Editorial preview/);
  assert.match(final.html, /href="{{ unsubscribe }}"/);
  assert.match(final.text, /View the FIMS community calendar \(https:/);
});

test("renderer escapes markup and Brevo directives and rejects incomplete or credentialed content", () => {
  const issue = draftIssue("2026-03", { ...empty, changes: [{
    title: "Changes [example]", note: "<img onerror=alert(1)> {{ contact.EMAIL }}",
    url: link("pull", 1), status: "Merged; release not confirmed",
  }] }, []);
  const { html } = renderIssue(issue);
  assert.match(html, /Changes \[example\]/);
  assert.doesNotMatch(html, /<img|\{\{ contact/);
  assert.throws(() => renderIssue(`${issue}\n[Example](https://user:pass@example.com)`), /credentials/);
  assert.throws(() => renderIssue(`${issue}\n[Editor: check date]`), /placeholders/);
});

test("collection deduplicates release changes and commits, paginates issues, and lists only current help", async () => {
  const body = "Here is a concrete change in how model inputs are reported.";
  const discussionUrl = "https://github.com/orgs/NOAA-FIMS/discussions/1";
  const issue = (number, fields = {}) => ({ id: number, number, html_url: link("issues", number),
    title: `Issue ${number}`, body, state: "open", labels: [], ...fields });
  const request = (number, fields) => issue(number, { labels: [{ name: "good first issue" }], ...fields });
  const pr = (number, title) => ({ ...issue(number), html_url: link("pull", number), title, node_id: String(number) });
  const args = [];
  const rest = {
    repos: { get: async () => ({ data: { private: false, default_branch: "main", has_discussions: true } }),
      listReleases: "releases", listCommits: "commits",
      listPullRequestsAssociatedWithCommit: async () => ({ data: [{}] }) },
    search: { issuesAndPullRequests: "pulls" },
    issues: { listForRepo: "issues", listComments: "comments" },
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
          yield page([pr(1, "Released model"), pr(2, "Fix the model setup"), pr(3, "Outside boundary")]);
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
      if (vars.ids) return { nodes: vars.ids.map(id => ({
        number: Number(id), mergedAt: id === "3" ? "2026-04-01T04:00:00Z" : "2026-03-01T05:00:00Z",
        mergeCommit: { oid: id }, closingIssuesReferences: { nodes: [], pageInfo: {} },
      })) };
      if (vars.number) return { repository: { discussion: { comments: { pageInfo: {}, nodes: [{
        body, url: `${discussionUrl}#discussioncomment-1`, createdAt: "2026-03-08T12:00:00Z",
        updatedAt: "2026-03-08T12:00:00Z", authorAssociation: "MEMBER", replies: { pageInfo: {}, nodes: [] },
      }] } } } };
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
  assert.equal(result.conversations[0].updateLabel, "Maintainer update");
  assert.deepEqual(warnings, []);
  assert.ok(args.some(([method, params]) => method === "commits" && params.sha === "main"));
});
