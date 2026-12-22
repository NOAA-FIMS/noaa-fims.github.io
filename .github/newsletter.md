# FIMS Newsletter: editor's runbook

The newsletter covers the previous complete month in Eastern time and looks ahead 30 days from the planned send date. GitHub Actions creates editorial drafts only. It cannot change the site, open a PR, or access Brevo.

## Set up the first dry run

1. Assign an editor and a backup. Confirm the approved Brevo sender, reply-to address, opted-in list, and internal test recipients. Keep editor additions and subscriber information outside this public repository.
2. Provide `DIGEST_READ_TOKEN` in this repository's Actions secrets using an approved read-only credential that can access public `NOAA-FIMS` repositories, including issues, PRs, reviews, and Discussions. It also needs read access to the organization's public Projects through GraphQL (for example, `read:project` on an approved classic token). Do not reuse a write token or log the credential. The Actions runner uses a separate `GITHUB_TOKEN` with read-only checkout access.
3. Once the workflow is on the default branch, run **Actions → FIMS newsletter → Run workflow**. Leave the month blank for last month or enter a past `YYYY-MM`. Set the planned send date as `YYYY-MM-DD` in Eastern time, or leave it blank to start the event window today. The schedule stays commented out until an editor accepts the dry run in Brevo.

## Review and copy from the Actions summary

1. Open the run's **Summary** and read **Newsletter preview**. It uses GitHub's styling; use Brevo's preview for the exact email layout. If the run reports collection warnings, download the `around-fims-…` artifact and check `review.json` before using the draft.
2. Before copying the HTML, [find this month's community story](#find-this-months-community-story). If you already have a story, skip the scout.
3. Under **Copy HTML for Brevo**, copy the HTML code block into Brevo's [HTML custom code editor](https://help.brevo.com/hc/en-us/articles/4672127581074-Upload-an-HTML-file-to-design-your-emails-HTML-custom-code-editor). Enter the subject and preview text from the summary in their separate Brevo fields. If the draft is too large for the summary, copy the source from `brevo-draft.html` and the metadata from `issue.md` in the artifact instead.
4. In Brevo, replace `[Replace this with your community note before sending.]` inside its paragraph and remove any other editorial placeholders. Then follow the sending checklist below. This route doesn't need a local render.

## Check repository and roadmap highlights

The draft prioritizes the main `NOAA-FIMS/FIMS` repository and includes at most one highlight from another organization repository per section. **Roadmap progress** looks ahead: it lists open milestones with a target in the next 90 days after the reporting month and open issues marked ready, planned, underway, or under review on public Projects. Board statuses describe current plans, not commitments or release dates. Project source links remain in `review.json`.

**Software and documentation** mixes recent changes with open or draft PRs when suitable items are available. File references show the filename and link to their source PR or issue. Review the linked PR for screenshots, figures, and context; the collector reads lists, tables, and descriptive alt text but does not inspect image pixels or embed attachments. Significant issue closures can still appear, with completed issues distinguished from decisions not to proceed. **From the discussions** ranks threads by activity and recency within the reporting month and shows up to three, with the question and a short, source-linked summary. Use `review.json` to check for coverage gaps.

## Find this month's community story

1. Copy the prompt below into an approved Gemini, Copilot, or Claude chat or automation with read access to public GitHub sources. Run it before writing the lead. If you're producing an older issue, specify its reporting month (`YYYY-MM`) so the scout reviews the same period as the draft. The newsletter workflow doesn't run or depend on the scout.
2. Save the shortlist and source links in the newsletter team's private editorial notes under `YYYY-MM - Story scout`, using the issue's reporting month. Don't put the shortlist in a public GitHub issue, artifact, or run summary.
3. Verify the sources, get permission where needed, and pick a lead. Write your own **From the FIMS community** note in Brevo (or in `issue.md` if using the Markdown route). The shortlist is working material, not copy to paste into the newsletter.

```text
You're the story scout for Around FIMS, a monthly newsletter for fisheries modelers, contributors, and people new to FIMS. Suggest ideas for the human-written opening, "From the FIMS community." Help readers recognize themselves in the community, learn from one another, and see an easy way to take part. The newsletter already has a software roundup; don't write another one.

Review public activity across the NOAA-FIMS GitHub organization for the previous complete calendar month in America/New_York, unless the editor specifies another reporting month. Inventory the public repositories and look for relevant issues, PRs, Discussions and replies, releases, and FIMS website posts. Treat GitHub activity as a source of leads, not a measure of what matters. Look for a newcomer's first contribution, someone who helped another member get unstuck, a lesson worth sharing, or a decision where more voices would make a difference. A quiet exchange with a useful lesson can make a better lead than the busiest PR. Look beyond maintainers, and don't assume everyone who uses FIMS participates on GitHub.

Return up to three ranked story ideas in your response. For each, include a working headline, the people and experience at the center, why readers would care, links to public evidence, and one specific, low-pressure invitation. For example, invite readers to share a workaround, bring a question to Code Club, or try a worked example and tell us where they got stuck. If a conversation with a member would help tell the story, suggest one interview question rather than filling in the gaps. Use warm, plain language and avoid jargon-heavy recaps.

Distinguish what the sources show from what the editor needs to verify. Flag where the editor should ask permission before quoting or profiling someone. Report coverage gaps, and suggest fewer ideas if the evidence is thin. Use only public sources and read-only access. Don't write the final opening note, edit files, post to GitHub, or send through Brevo.
```

## Editorial review and optional Markdown route

1. Download `around-fims-…` from the run. `issue.md` is the editable copy; `preview.html` and `preview.txt` show the unreviewed content. Review `review.json` for dates, collection warnings, and source links. A failed run can still provide a partial bundle: recover or verify missing sources before using it. A zero event count with no calendar warning means no events passed the current filter, not that the whole calendar is empty.
2. Keep the two metadata lines (`Subject:` and `Preview:`) and the `# FIMS Newsletter` heading. Change those metadata values to match the lead story. Write the opening note under **From the FIMS community**: lead with a person, a community win, a thank-you, or one question for readers, rather than recapping the software section. The automated preview shows an editor prompt, and the final export requires a human-written note. **Community corner** is still optional and disappears when empty. Invite tips, stories, and events via the FIMS contact page or the approved reply-to address. Ask permission before publishing quotes, profiles, or personal details.
3. Give readers one easy way to participate. In the opening note, use a Markdown blockquote (start the line with `>`) for an optional **Question of the month** and link to where readers can answer, such as a relevant GitHub Discussion or the FIMS contact page. For a poll, link to an approved external poll rather than embedding a form. Section emoji are decorative; keep headings and link labels clear without them.
4. Use short, linked headlines and distinguish software releases from development work. For each update, verify the source and rewrite it to explain the practical benefit, who's affected, and any action needed. Check for duplicate coverage. For discussions, start with the question highlighted in the draft and follow the links to the answer, proposal, or implementation PRs. Verify what changed and what's still open: "Proposed" means the linked PR was not confirmed merged during the reporting period, not that the discussion reached agreement. Leave out items without a clear takeaway. For the featured ask, verify it is still open and specify who can help, how, and any confirmed deadline. Compare with the last Brevo issue before repeating a story.
5. Review **On the FIMS blog** and **Welcome to FIMS**. Blog links come from the published website listing and use each post's publication date. Welcomes use public GitHub handles: a person's first top-level post in [Introductions](https://github.com/orgs/NOAA-FIMS/discussions/801), their first PR merged into the FIMS default branch, or both. The draft does not quote introduction text or pull in profile details. Verify each welcome and remove it if the person would prefer not to be featured. An empty section is omitted.
6. Refresh the website calendar before sending. The automatic allowlist starts with **FIMS Code Club**. Add other events manually only after confirming they are intended for the newsletter audience. Link to the public calendar or approved event/registration page, not meeting credentials. Implementation Team meetings are not for general distribution.
7. If you edited the Markdown copy instead of editing in Brevo, render it from the repository root with Node.js 24 installed:

   ```sh
   npm ci --prefix .github --ignore-scripts
   node .github/newsletter.cjs render "PATH_TO_EDITED_ISSUE.md" --out "YOUR_PRIVATE_OUTPUT_DIR"
   ```

   This creates `newsletter.html` and `newsletter.txt`. Keep these final files private until publication. Use absolute HTTPS links and plain Markdown without embedded images or HTML. The renderer suppresses blank sections and rejects unresolved editorial markers.

## Send in Brevo

- If you used the Markdown route, paste the HTML source from `newsletter.html` into the HTML custom code editor and copy the subject and preview text from your edited issue into Brevo's campaign fields.
- Check the sender, reply-to, opted-in recipients, footer details, and [Brevo unsubscribe link](https://help.brevo.com/hc/en-us/articles/209553645-Insert-a-custom-unsubscribe-link-in-your-emails). [Preview on desktop and mobile and send an internal test](https://help.brevo.com/hc/en-us/articles/4741964626066-Preview-and-test-your-email). Verify that the community note appears just after the masthead and that links, dates, and footer are readable. The layout does not depend on images or scripts. Only an authorized editor sends or schedules the campaign.
- After sending, note which invitations got replies or contributions; use aggregate clicks only if permitted. Keep what readers use and rotate the human feature. No separate metrics automation is needed.
