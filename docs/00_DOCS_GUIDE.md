# Docs guide: how Mark5's documents are kept

These documents have two readers: bandmates, and a Claude thread that builds the Mark5 project portal from them and keeps it current. Both need pages that are true today and easy to find. This page says how to write and update them.

*Updated 2026-12-16.*

## What the portal thread reads

1. `docs/manifest.json` for the list of pages (slug, group, file, one-line summary).
2. `CHANGELOG.md` for what changed and when.
3. The pages themselves, from the files named in the manifest.
4. `/api/version` on the running portal for the build stamp, and `git log` for commits.

Numbers that change (songs, artists, commits, build stamps) are read from the running system and git, not copied into prose.

## The rule: documents change with the code

A change a user can see is not finished until, in the same commit:

1. `CHANGELOG.md` has an entry under today's date, with the commit hash.
2. The page that describes the feature is edited to match what the screen now does. Remove what no longer exists; do not leave "formerly".
3. That page's `*Updated YYYY-MM-DD. Covers portal build V1.MMDDHHMM and later.*` line is changed. Only claim a build you have read from the portal or from the file's stamp.
4. `docs/manifest.json` is edited if a page is added, renamed or removed. File names and slugs do not change once published.
5. `bt-construction-kit/public/README.html` is updated when the change alters the pipeline, services, folders or commands (see CLAUDE.md).

When Bill says the change works, push it.

## How to write a page

- **One topic per file.** The first line is a single `#` heading that is the page title. Headings go `##` then `###`, with none skipped.
- **Describe the screen by its labels.** Use the words printed on the button or in its tooltip, in bold: **LOOPER**, **RESET**.
- **State behaviour, not history.** Present tense. For each control give its default, its range or choices, and what is saved with the song and what is not.
- **Say where a thing lives.** Name the file, folder or endpoint in code font the first time it matters.
- **Dates are absolute** (2026-12-14), never "today" or "last week".
- **Pictures carry words.** A screenshot or diagram has a caption that says what it shows, because a reader that cannot see images still needs the point. Diagrams are Mermaid or SVG kept in the repository.
- **Links are relative** and point at files in the manifest, so the portal can turn them into page links.
- **Tables for fixed lists** (controls, files, shortcuts); sentences for explanations. No table cell holds a paragraph.

## The manifest

`docs/manifest.json` is `{"schema": 1, "pages": [{"slug", "group", "file", "summary"}]}`. Groups are `Start`, `Guides` and `Reference`. The page title is taken from the file's `#` heading. The portal builder (`build_site.py`, kept in the Mark5 Claude project) uses this list when it is present.

## Pushing

Edit and commit on the Performer. Push with `git push origin HEAD:main` once Bill has said the change works; the Librarian pulls from `main`. If a session cannot push, it gives Bill the command to paste on the Performer.
