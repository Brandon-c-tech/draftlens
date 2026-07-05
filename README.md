# DraftLens

DraftLens is a local-first Markdown writing desk with an agentic review margin. It gives you one focused writing surface, a live outline, and model-powered comments that can create, update, retire, or skip feedback instead of rewriting the whole review on every pass.

The editor is built for long-form thinking: Markdown shortcuts render in place, list indentation works naturally, and comments stay in the margin so writing and reviewing do not split your attention.

## Features

- Notion-like Markdown editing in a single surface.
- Headings, paragraphs, quotes, code blocks, nested unordered lists, and text indentation.
- Cross-block text selection, one-click full-text copy, and export to `.md` or PDF.
- Optional comment export for Markdown and PDF files.
- Local document history with atomic diffs and git-like commit grouping.
- Optional private GitHub document repositories for Git-backed document storage.
- Live heading outline for navigation.
- Quick reviews for lightweight feedback while writing.
- Deep reviews for idle-time or manually triggered structural feedback.
- Agentic comment operations: create, revise, delete, or no-op.
- Optional Codex CLI review flow for deeper local analysis.
- Estimated OpenAI API cost display for the latest call and current day.

## How It Works

DraftLens keeps the document in your browser's local storage. When review is enabled, the current document, heading structure, and current comment state are sent to the selected model so it can decide whether to add, revise, delete, or skip comments.

Automatic reviews are deliberately conservative and can return `noop` to avoid noisy comments and unnecessary output tokens. Manual quick/deep/Codex reviews use stronger prompts and try harder to produce useful feedback, while still being allowed to decline when there is nothing worth saying.

The history view records local edit batches as atomic insert/delete/replace diffs, then groups nearby or related edits into git-like commits. The optional AI grouping action receives the current document, atomic history, and local grouping result, then returns a cleaner commit structure without inventing edits.

The GitHub document database flow uses Codex to plan a private repo structure, then uses the GitHub CLI to create or update a private repository for the document. DraftLens writes the document, history, comments, and metadata into that repo as normal git files.

## Run Locally

```bash
npm install
npm run dev
```

Open:

```text
http://127.0.0.1:5173/
```

## OpenAI Reviews

Set `OPENAI_API_KEY` in your shell before starting the app to enable model-backed reviews.

Optional model overrides:

```bash
export OPENAI_QUICK_MODEL="gpt-5.5"
export OPENAI_DEEP_MODEL="gpt-5.5"
export CODEX_REVIEW_MODEL="gpt-5.5"
```

Without an API key, DraftLens falls back to local heuristic comments.

## Codex Reviews

The Codex button calls the local `codex` CLI when it is available. This is useful for a slower, deeper review pass over the current document and comment state.

## GitHub Document Repos

Install and authenticate the GitHub CLI before using private document repos:

```bash
gh auth login
```

The GitHub button checks local `gh` auth, asks Codex for a repo plan, and only syncs after you explicitly confirm. Local clones are stored under `.draftlens-github/`, which is ignored by git.

## Privacy

DraftLens does not store documents on the server. Draft text is kept in browser local storage, and API cost estimates are written to `.writing-coach-usage.json` on your local machine. Runtime files, local drafts, build output, and scratch exports are ignored by git.

When you call OpenAI or Codex review actions, the current document and current comment state are included in that request. Export and copy actions operate on the current local editor state only.

When you call AI history grouping, the current document and local atomic history are included in that request.

When you sync to GitHub, the current document, local history, comments, and metadata are committed and pushed to a private GitHub repository through your authenticated `gh` account.

## Scripts

```bash
npm run dev
npm run build
npm run preview
npm start
```

## License

MIT
