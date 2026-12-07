# docs/evidence: policy

Evidence records for contract, requirement and release statements. Checked by `scripts/check_sensitive.py` (CI) and `scripts/check_scratch_refs.py`. Rules marked [CI] are enforced; the rest rely on review.

1. A file here records one observation that a contract, requirement or release statement rests on and that is costly to re-observe. The citing document states the finding in prose. [review]
2. Only `.md` records and `.py` generators. No machine output. Verbatim text is an excerpt tied to a claim. [extension enforced by CI, the rest by review]
3. No identifiers at HEAD in any tracked file, quoted text and `[user]` lines included: home paths, local login names, machine names, session and agent ids, email addresses. The public GitHub owner name in repository URLs and install paths is not an identifier here. Use the repo-wide labels `<home>`, `<machine-A>`, `<session-01>` and `<agent-01>`; a later record reuses a label for the same thing and takes the next unused number. The label vocabulary is `scripts/sensitive_tokens.tsv` (hashes and labels, never plain text). [CI for shapes and listed names; the rest by review]
4. A new record opens with one paragraph: date, tool version, model, trials, and what raw material was not kept. [review]
5. Records are as-of their date. Edit one only to scrub, to repair a citation to a removed file, or to add a dated correction. [unenforced]
6. Citations of paths under this directory, outside `docs/status.md`, must resolve. A citation is a path ending `.md` or `.py`, or a directory path ending in a slash, with trailing punctuation stripped. Globs, templates and prose are not citations. [CI]
7. Removal: the PR body lists each removed file and why. History is not rewritten, so removal is going-forward only. Files being removed are not scrubbed first. [review]

## Known exceptions to rule 3

- The conformance scenarios S-41b, S-41c and S-41d carry bare agent ids. They are allowlisted by file in `scripts/sensitive_allow.txt` (capped list; a stale entry is an error), pending a follow-up.

## Limits of the checks

- The name check knows only names already listed. Hashes of short names are unsalted and reversible by dictionary attack.
- Compound words that fuse a listed name with another word are one token and are not caught.
- Truncated session ids have no shape (eight hex digits also matches a short commit hash); only ids already listed are caught.
- History, the tags v0.1.0 to v0.1.3 and existing clones keep the content removed or scrubbed at HEAD. Of the 30 files removed in #181, 26 are also under the v0.1.3 tag; the other four (the early-stop memo and the three power-simulation files) were added after it and are in history only.
- The checks stop accidental regrowth. They do not stop a determined reader.
