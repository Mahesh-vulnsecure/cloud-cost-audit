# Demo script: two-minute screen recording

Goal: show, in about two minutes, that the tool turns a cloud inventory into a ranked savings report a founder can act
on, that it is read-only, and that it is honest about what it has and has not been tested against.

**Before you record**

- Terminal: dark theme, font size 16+, window about 110 columns wide, a clean shell inside the repo folder.
- Browser: a clean window, zoom 100%, nothing else open.
- Run once beforehand so the first run is not slowed by a cold start: `node bin/cca.js --demo --out cca-report`, then `rm -r cca-report` (PowerShell: `Remove-Item -Recurse cca-report`).
- Do **not** log in to any cloud account on the recording machine. The point is that the demo needs no credentials.

Timings are targets; the narration is about 260 words, which fits two minutes at a calm pace.

---

## 0:00 to 0:15: the problem (face on screen or title slide, no commands)

> "Small companies on Azure and AWS usually overpay for the same dozen reasons: disks nobody uses, machines running all
> night, a load balancer left over from a proof of concept. This is an open-source tool that finds them, puts a price on
> each one, and tells you exactly how to fix it. It is read-only, and I will show it on synthetic data for a made-up
> company, so no real account is involved."

## 0:15 to 0:45: run it (terminal)

Type:

```bash
node bin/cca.js --demo
```

While it prints, scroll to the summary (do not scroll past the "By category" block):

> "One command, no install, no credentials. The headline is an estimated saving of about twenty-two thousand dollars a
> month across a fictional Azure subscription and AWS account. Below that, savings by category, then findings ranked
> by saving divided by effort, so the cheap, safe wins come first. These are estimates at list price, and the report
> says so."

## 0:45 to 1:30: the HTML report (browser)

Type in the terminal, then switch to the browser:

```bash
start cca-report/report.html          # Windows PowerShell
# macOS: open cca-report/report.html      Linux: xdg-open cca-report/report.html
```

Show, in this order, pausing about three seconds on each:

1. **Executive summary**: the big number, "Do these first".
2. **Where the savings are** bar chart.
3. Click the **Kubernetes node pool with nothing scheduled** finding: evidence, the stated assumption, the effort and risk badges, and the exact fix commands.
4. Click the **Compute** filter chip to show filtering.

> "Every finding has the resource, the evidence, the saving with its assumption written out, how hard it is, how risky it
> is, and the exact commands to fix it. The first one here is a provisioned AI capacity deployment running at seventeen
> percent utilisation. It is the biggest line, and it is also marked medium risk, because shrinking it can throttle
> traffic. The tool says that rather than hiding it."

## 1:30 to 1:50: method and limits, then read-only (browser, then editor)

Scroll to **Method and limits**. Then open `docs/PERMISSIONS.md` in the editor and scroll to the AWS policy.

> "The method and limits section is part of the report, not an appendix: what was measured, which prices were used and
> their date, and what this does not cover. And the access it needs is a read-only role. Here is the whole AWS policy:
> only describe, list and get actions. Tests fail if the code ever calls anything that writes."

## 1:50 to 2:00: close (terminal)

```bash
npm test
```

Let the test summary show for two seconds.

> "Sixty-plus tests and a lint step run in CI. One honest note: the Azure and AWS collectors are tested against mocked
> SDK responses, not yet a live account, and the README says so. Repo link is in the description."

---

## Things not to say

- Do not call the figures a guarantee or a quote: they are modelled estimates at indicative list prices.
- Do not imply the collectors have run against a real account; they have not.
- Do not name any real company as a customer. The fixtures are fictional.

## Optional cut-down (60 seconds)

Run `node bin/cca.js --demo`, open the HTML, click the top finding, show the fix commands, show the Method and limits
section. Skip permissions and tests.
