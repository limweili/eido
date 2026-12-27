# Guide for AI coding agents

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [CONTEXT.md](CONTEXT.md) before making changes.

- **Never touch real user data:** Never read, inspect, modify, or commit real user Profiles, Boards, or API keys. Test only with made-up Boards and temporary Profiles.
- **Preserve offline operation:** Boards, Portable Exports, the `eido` CLI, and MCP must keep working without network access.
- **Use Eido terminology:** Use **Card**, **Connection**, and **Board** in UI copy and docs. Use **node** and **edge** only at the React Flow boundary. Older internal code may call a Board an **Idea**.
- **Keep code comment-free:** Write self-explanatory code without prose comments. Tool-read directives are allowed.
- **Follow enforced checks:** Respect layer boundaries (`npm run check:imports`) and design-system rules (`npm run ci:design-system`).
- **Verify and sign off:** Run `npm run check` while iterating, run `npm run ci:required` before opening a pull request, and sign off every commit (`git commit -s`).
