# GPTandME release checklist

The 1.6.1 update is source until publication is independently confirmed. A local ZIP is a testing artifact; the Chrome Web Store release artifact must come from the tagged GitHub Actions run.

## 1. Align source and documentation

- Set the same version in `manifest.json` and `package.json`.
- Update the README, privacy, product, and support pages for the focused prompt counter.
- Keep `privacy.html` and `docs/privacy.html` byte-for-byte identical.
- Describe today/week/month/all-time totals, the seven-day chart, service counts, and expandable settings/data controls.
- Remove promotion of API cost estimates, thinking-time displays, sessions, streaks, last-24-hours, and model-breakdown panels. Updated page scripts no longer collect thinking time; reload already-open tabs after updating.
- State that JSON backups preserve legacy timing, model, hourly, and session data. Storage and export schema v3 remain unchanged. CSV stays prompt-count only with `date,provider,model,count`, and imports add counts.
- Confirm browser-only coverage for ChatGPT, Claude, Gemini, Perplexity, and optional Grok. Claude Code, native apps, command-line tools, direct API clients, and Chrome Incognito remain outside scope. Historical conversations are not backfilled.
- Confirm existing permissions are unchanged from 1.5.0. Keep Grok in `optional_host_permissions`, with no required static Grok script.
- Explain that ChatGPT, Claude, Perplexity, and Grok use recognized outgoing user-send requests with request-ID deduplication. Gemini uses its primary page composer. Counts record submissions, not successful responses; provider endpoint/composer changes can cause missed sends and require an update.

## 2. Verify locally

```bash
npm test
node scripts/verify-release-contract.mjs
npm run verify:package
```

Confirm the tests, release contract, and exact package inventory pass. Record the ZIP SHA-256. Local success confirms the source/package checks, not a published or installed build.

For version 1.6.1, verify:

- An existing v3 dataset keeps its dated totals, provider/model attribution, `byHour`, `sessions`, and `byThinkingProviderModel[YYYY-MM-DD][provider][model] = { reportedCount, totalMs }` during normal loading and JSON backup/restore. Bounded normalization still applies to diagnostics and sessions.
- Malformed CSV quoting and invalid JSON backups leave current counts intact. Valid CSV imports and historical JSON backups still work. Check ChatGPT retry deduplication and overlapping popup refreshes.
- JSON restore replaces data only after confirmation. CSV import adds counts and warns that importing twice duplicates them. Legacy CSV and pre-v3 JSON backups remain compatible.
- Updated `content.js` does not emit `thinkingMetric` or inspect thinking-time labels. The background compatibility handler can still accept messages from old scripts in tabs that have not reloaded; verify after reloading all chat tabs.
- For ChatGPT, Claude, Perplexity, and Grok, clicks or keypresses without a recognized user-send request do not count. The same request identifier counts once. There is no speculative DOM fallback or intent ledger for these providers. Confirm Gemini's primary composer still counts sends.
- Confirm a recognized submitted request counts even if its response fails, while unrecognized endpoints do not count. Record untested live provider flows explicitly.
- The popup has no cost or thinking-time panels and no visible model/session/streak/last-24-hours breakdown. The dated/service counts and seven-day chart still render for both empty and populated history.
- The in-page counter setting and optional Grok access controls work. Grok scripts register only after permission is granted; reload existing Grok tabs after access changes.
- Reset today and reset all require confirmation and preserve their documented boundaries. Test destructive actions with fixture data or a backed-up disposable profile.
- The existing production extension can update without a new required-permission warning. Validate against the actual currently published version instead of assuming its version number.

## 3. Publish policy and support pages

- Copy `docs/index.html`, `docs/privacy.html`, and `docs/support.html` to the `gptandme/` directory of the separate `MadanChaollaPark.github.io` repository and publish that site change. This repository is not itself the Pages source.
- Update the source-only release notice only after verifying the relevant publication state.
- Confirm these public URLs return HTTP 200 and contain the intended version and privacy information:
  - `https://madanchaollapark.github.io/gptandme/`
  - `https://madanchaollapark.github.io/gptandme/privacy.html`
  - `https://madanchaollapark.github.io/gptandme/support.html`
- Check the support email and public issue tracker links.

## 4. Build the release artifact

- Tag the exact reviewed main commit as `v<manifest-version>` and push the tag.
- Wait for `.github/workflows/release.yml` to pass. The workflow validates the tag/version and exact main commit.
- Download `gptandme-v<version>-<commit>` from that run, or the ZIP and checksum from its durable GitHub Release.
- Verify `gptandme.zip` against `gptandme.zip.sha256`.
- Verify build provenance when the GitHub CLI is available:

```bash
gh attestation verify gptandme.zip --repo MadanChaollaPark/gptandme
```

## 5. Submit to the Chrome Web Store

- Upload the exact attested ZIP from the tagged workflow run, without rebuilding it.
- Update the description and screenshots to match the focused popup and removed features.
- Keep privacy declarations and permission justifications consistent with the runtime. GPTandME handles local activity metadata to count prompts and does not send usage data to a server.
- Confirm the privacy-policy URL points to the updated public policy.
- Review listing text before submission and record the submission status separately from publication.

## 6. Confirm the published result

- Confirm the Chrome Web Store shows the expected version and updated date.
- Install the Store build in a clean Chrome profile.
- Test one prompt on each supported browser service, including Grok opt-in and tab reload, plus badge/popup totals, the seven-day chart, service attribution, and the optional in-page counter.
- Test JSON backup/restore, CSV export/import warnings, and both reset controls with disposable data.
- Confirm no new timing measurements are emitted by reloaded tabs and no removed panels appear.
- Record any provider flow that could not be tested; passing unit tests is not a live-provider confirmation.
