# Words used in Eido

Use **Card** and **Connection** in the interface and in documents. Use **node** and
**edge** only in code that talks to React Flow.

## Board

- **Board**: a saved workspace with its Cards, Connections, answers and history. Older code calls it an **Idea**.
- **Profile**: all Boards, saved Mods and settings of one person on one computer.
- **Portable Export**: a copy of Eido data that another Profile can check and import.
- **Card**: one item on a Board, such as a note, a question, a result, a Mod, a Group, a conversation or a title.
- **Connection**: a directed link between two Cards. It is **Strong** or **Light**.
- **Avoid Connection**: a Connection that tells the AI to stay away from an idea.
- **Card Deep Link**: an `eido://app/` address that opens one Card on one Board.
- **Link Preview**: the title, text and image of a public page, shown on a note.
- **Playback**: a replay of how a Board changed.
- **Checkpoint**: a saved state that makes Playback fast.
- **Undo**: the short list of a person's own last steps, kept in memory.

## AI

- **Ask AI Card**: a Card that holds a question for an AI.
- **Run**: one AI call with its model, inputs, status and result.
- **Output Version**: one of the results that a question has produced.
- **Follow-up**: a new message in the current version of an answer.
- **Chain**: questions that feed each other through their results.
- **Stale**: a result whose inputs changed after it was made.
- **Context Policy**: the rules that decide which connected Cards an AI reads, and in which order.
- **Execution Plan**: the list of steps that a Run will take.
- **Compaction**: a short summary that replaces a long Card when the inputs are too large.
- **Mod**: a Card with a control, such as a slider or a matrix, that adds fixed sentences to a question. A Mod is data, not code.
- **Mod Template**: a saved Mod that a person can place again. Each placed copy stands alone.
- **Web mode** and **Research mode**: settings of a question that let an AI search the web, or start a longer search job.
- **Tool Step**: one search, page read or other action that an AI took during a Run.
- **Working folder**: a folder that a person lets an agent read and change.
- **Native AI Session**: the conversation that a local AI tool keeps for one question.
- **Bring your own key**: a person pays the AI provider directly. The key stays on the computer and outside the Profile.

## Inside the app

- **Agent Gateway**: the local interface through which the `eido` command and MCP read and change Boards.
- **Graph Index**: fast lookups that are built from a Board and can be rebuilt at any time.
- **Projection**: a view computed from the saved graph. It never holds its own truth.
- **Detail Band**: how much of each Card is drawn at a zoom level: **Reading**, **Overview** or **Map**.
- **Live Card**: a Card that a person is using now, so its full controls are active.
- **Passive Card**: a Card that shows its full content but has no active controls.
- **Image Rendition**: a smaller copy of an image, made for display.
- **Update Manifest**: the signed file that names the current release.

## Rules for speed

- The canvas draws the graph. It does not store it.
- Typing, dragging and zooming never wait for a save.
- Work on a whole Board is fine for import, export and checkpoints, and not during a gesture.
