# Around FIMS: editor's runbook

The digest covers the previous complete month in Eastern time and looks ahead 30 days from the planned send date. GitHub Actions creates editorial drafts only. It cannot change the site, open a PR, or access Brevo.

## Set up the first dry run

1. Assign an editor and a backup. Confirm the approved Brevo sender, reply-to address, opted-in list, and internal test recipients. Keep editor additions and subscriber information outside this public repository.
2. Provide `DIGEST_READ_TOKEN` in this repository's Actions secrets using an approved read-only credential that can access the public `NOAA-FIMS/FIMS` issues, PRs, repository contents, and Discussions, including GraphQL. Do not reuse a write token or log the credential. The Actions runner uses a separate `GITHUB_TOKEN` with read-only checkout access.
3. Once the workflow is on the default branch, run **Actions → FIMS community digest → Run workflow**. Leave the month blank for last month or enter a past `YYYY-MM`. Set the planned send date as `YYYY-MM-DD` in Eastern time, or leave it blank to start the event window today. The schedule stays commented out until an editor accepts the dry run in Brevo.

## Edit the issue

1. Download `around-fims-…` from the run. `issue.md` is the editable copy; `preview.html` and `preview.txt` show the unreviewed content. Review `review.json` for dates, collection warnings, and source links. A failed run can still provide a partial bundle: recover or verify missing sources before using it. A zero event count with no calendar warning means no events passed the current filter, not that the whole calendar is empty.
2. Keep the two metadata lines (`Subject:` and `Preview:`) and the `# Around FIMS` heading. Change those metadata values to match the lead story. Fill in the opening note and **Community corner** privately, or leave either section empty to omit it. Invite tips, stories, and events via the FIMS contact page or the approved reply-to address. Ask permission before publishing quotes, profiles, or personal details.
3. For each FIMS update, verify the source and rewrite it to explain the benefit, who's affected, and any action needed. Check for duplicate coverage and don't assume merged work has shipped. For each conversation, check what moved forward and what's still unresolved; an active thread or maintainer remark does not establish consensus. For the featured ask, verify it is still open and specify who can help, how, and any confirmed deadline. Compare with the last Brevo issue before repeating a story.
4. Refresh the website calendar before sending. The automatic allowlist starts with **FIMS Code Club**. Add other events manually only after confirming they are intended for the newsletter audience. Link to the public calendar or approved event/registration page, not meeting credentials. Implementation Team meetings are not for general distribution.
5. From the repository root with Node.js 24 installed, render the edited copy:

   ```sh
   npm ci --prefix .github --ignore-scripts
   node .github/community-digest.cjs render "PATH_TO_EDITED_ISSUE.md" --out "YOUR_PRIVATE_OUTPUT_DIR"
   ```

   This creates `newsletter.html` and `newsletter.txt`. Keep these final files private until publication. Use absolute HTTPS links and plain Markdown without embedded images or HTML. The renderer suppresses blank sections and rejects unresolved editorial markers.

## Send in Brevo

- Create an **email campaign** and use [HTML custom code](https://help.brevo.com/hc/en-us/articles/4672127581074-Upload-an-HTML-file-to-design-your-emails-HTML-custom-code-editor) to upload `newsletter.html`. Copy the subject and preview text from your edited issue into Brevo's campaign fields.
- Check the sender, reply-to, opted-in recipients, footer details, and [Brevo unsubscribe link](https://help.brevo.com/hc/en-us/articles/209553645-Insert-a-custom-unsubscribe-link-in-your-emails). [Preview on desktop and mobile and send an internal test](https://help.brevo.com/hc/en-us/articles/4741964626066-Preview-and-test-your-email). Verify source links, dates and time zones, readable layout, and the footer. Only an authorized editor sends or schedules the campaign.
- After sending, note which invitations got replies or contributions; use aggregate clicks only if permitted. Keep what readers use and rotate the human feature. No separate metrics automation is needed.
