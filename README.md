# Markdown Writing Coach

A local Markdown writing workspace with a Notion-like rich editor and an agentic review sidebar. It supports quick comments, deeper reviews, and optional Codex-based analysis while keeping draft text in the browser's local storage.

## Features

- Unified Markdown editing and preview in the same surface.
- Headings, paragraphs, blockquotes, code blocks, and nested unordered lists.
- Tab and Shift+Tab indentation for lists and natural text.
- OpenAI-powered quick and deep review endpoints.
- Agentic comment operations: create, update, delete, or no-op.
- Optional Codex CLI review flow.
- Local estimated API cost tracking.
- Export to Markdown or PDF, with an option to include comments.

## Run Locally

```bash
npm install
npm run dev
```

Open `http://127.0.0.1:5173/`.

To enable OpenAI review calls, set `OPENAI_API_KEY` in your shell environment before starting the app.

Optional model overrides:

```bash
export OPENAI_QUICK_MODEL="gpt-5.5"
export OPENAI_DEEP_MODEL="gpt-5.5"
export CODEX_REVIEW_MODEL="gpt-5.5"
```

## Privacy Notes

The app stores draft text in browser local storage and API cost estimates in `.writing-coach-usage.json`. These local runtime files are intentionally ignored by git.

## License

MIT
