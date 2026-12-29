# Eido concepts and terminology

## Naming rules

- Use **Card** and **Connection** in UI copy, docs, issues, and discussions.
- Use **node** and **edge** only in code that talks to React Flow (`@xyflow/react`).
- Use **Board** in all new UI copy and docs. Older internal code and filenames may call a Board an **Idea**.

## Boards and canvas

- **Board:** A saved canvas workspace containing Cards, Connections, AI answers, and history.
- **Profile:** All Boards, saved Mod Templates, and settings for one person on one computer.
- **Portable Export:** A self-contained export of Eido data that another Profile can import, without API keys.
- **Card:** Any item on a Board, such as a note, image, Ask AI Card, result, Mod, Group, conversation, or title.
- **Connection:** A directed link between two Cards, either **Strong** (main material for the AI) or **Light** (background the AI can borrow from). The AI receives both.
- **Avoid Connection:** A Connection telling the AI to steer clear of the linked Card or idea. The AI still receives the Card, so Avoid does not make it private.
- **Card Deep Link:** An `eido://app/` URL that opens a specific Card on a specific Board.
- **Link Preview:** The title, summary text, and preview image fetched for a public URL on a note.
- **Playback:** A timeline replay showing how a Board changed over time.
- **Checkpoint:** A saved snapshot of Board state that makes Playback fast.
- **Undo:** A short in-memory history of recent changes to the open Board in the current session, made by you or an agent. One agent edit call is one step. A follow-up, a variation of a Result, a Conversation and a Group summary are each one step, from start to end. One press of Send in an Ask AI Card is one step with its question and its answers, and a Chain is one step.

## AI and automation

- **Mod:** A Card with hand-set controls, such as a slider or matrix, that shape AI answers. A Mod is data, not code. When instructions conflict, the AI follows Mods first, then the task, Guidance for AI, Strong Cards, and Light Cards. A Mod connected to an Ask AI Card shapes the whole answer. A Mod connected to another Card, or placed in a Group, shapes only how the AI uses that Card or Group.
- **Compacted Group:** A Group sent to the AI as a short summary of its Cards. Mods in the Group are never summarized.
- **Ask AI Card:** A Card holding a prompt or question for an AI provider.
- **Run:** One execution of an AI request with its model, inputs, status, and result.
- **Output Version:** One saved result from an Ask AI Card; re-running creates a new version without erasing earlier ones.
- **Follow-up:** A later message inside the active Output Version conversation.
- **Chain:** Ask AI Cards linked so the output of one feeds into the next.
- **Stale:** A status showing that upstream input Cards changed after a result was generated.
- **Context Policy:** The rules deciding which connected Cards an AI reads and in what order.
- **Execution Plan:** The ordered list of steps prepared before executing a Run.
- **Compaction:** A condensed summary substituted for a long Card when inputs exceed the context budget.
- **Mod Template:** A reusable Mod saved in a Profile; each copy placed on a Board is independent.
- **Web mode and Research mode:** Ask AI Card settings that enable web search or multi-step research runs.
- **Tool Step:** A single tool action recorded during a Run, such as a web search or page read.
- **Working folder:** A local folder attached to a Board that local AI tools can read and modify, or only read if it is attached as read-only.
- **Native AI Session:** The persistent conversation kept by a local AI CLI tool for one question.
- **Bring your own key (BYOK):** You pay your AI or search provider directly; keys stay on your computer outside exports.

## Internal architecture terms

- **Agent Gateway:** The local interface that lets the `eido` CLI and MCP server inspect and edit Boards.
- **Graph Index:** Derived lookup tables built from a Board for fast queries, rebuildable at any time.
- **Projection:** A view computed from the saved graph that never holds its own source of truth.
- **Detail Band:** The zoom-based level of Card detail: **Reading**, **Overview**, or **Map**.
- **Live Card:** A Card currently being edited or used, with active controls mounted.
- **Passive Card:** A Card displaying full content without active controls mounted.
- **Image Rendition:** A downscaled display copy of an image for smooth canvas rendering.
- **Update Manifest:** The signed release metadata declaring the current version and download checksums.

## Performance invariants

- **Canvas renders, never owns state:** The canvas draws the graph from the store and never holds its own source of truth.
- **Gestures never block on disk I/O:** Typing, dragging, panning, and zooming must never wait for a save.
- **Whole-Board work stays off the hot path:** Full-Board scans belong in import, export, and checkpoints, never during interactive gestures.
