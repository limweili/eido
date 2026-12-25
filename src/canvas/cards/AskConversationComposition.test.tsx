// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useGraph } from "../../graph/store";
import type { Card, RunRecord } from "../../graph/types";
import { words } from "../../shared/words";
import { DESIGN_TIMING_MS } from "../../ui/tokens";
import { resetOpenRouterCatalogForTests } from "../../brain/openRouterCatalog";
import { runInlineChain, runInlineDebate } from "../../brain/askV3Runner";
import { resumeResearchRun } from "../../brain/runEngine";
import { AskAiCard } from "./AskAiCard";
import { changeBoardFolders } from "../useBoardFolders";
import { SettingsModal } from "../SettingsModal";
import { OverlayProvider } from "../../ui/overlays";
import { setOpenRouterWebSearchReminderDismissed } from "../../ui/openRouterWebSearchReminder";
import { ConversationCard } from "./ConversationCard";

vi.mock("../../brain/askV3Runner", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../brain/askV3Runner")>(),
  runInlineChain: vi.fn(async () => "done"),
  runInlineDebate: vi.fn(async () => "done"),
}));

vi.mock("../../brain/runEngine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../brain/runEngine")>();
  return {
    ...actual,
    resumeResearchRun: vi.fn(async () => ({
      ok: true,
      status: "done",
      versionId: "resumed-version",
    })),
  };
});

vi.mock("../../brain/openRouterCatalog", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../brain/openRouterCatalog")>();
  return {
    ...actual,
    ensureOpenRouterCatalogFresh: vi.fn(async () => {}),
  };
});

const askCard: Card = {
  id: "ask",
  kind: "askAi",
  blocks: [{ id: "ask-body", text: "Find the sharpest next step." }],
  position: { x: 0, y: 0 },
  model: "card/model",
};

const conversationCard: Card = {
  id: "conversation",
  kind: "conversation",
  blocks: [{ id: "conversation-body", text: "Should we ship?" }],
  position: { x: 0, y: 0 },
  conversationStyle: "critique",
  conversationTurns: 3,
};

function nodeProps(id: string): NodeProps {
  return {
    id,
    selected: false,
    data: { selectedCardCount: 0 },
  } as unknown as NodeProps;
}

function runningRun(cardId: string, kind: "ask" | "conversation"): RunRecord {
  return {
    id: `${kind}-run`,
    startedAt: "2026-07-18T00:00:00.000Z",
    askAiCardId: cardId,
    model: "default/model",
    usedCardIds: [],
    usedConnectionIds: [],
    modIds: [],
    appliedMods: [],
    compiledInstruction: "",
    status: "running",
    kind,
  };
}

function reset(
  cards: Card[] = [askCard, conversationCard],
  runs: RunRecord[] = [],
  overrides: {
    linkupKeyPresent?: boolean;
    provider?: "openrouter" | "claude-code" | "codex" | "antigravity";
  } = {},
) {
  useGraph.setState({
    cards,
    connections: [],
    outputs: [],
    runs,
    intentLog: [],
    undoStack: [],
    redoStack: [],
    selection: null,
    selectedCardIds: [],
    activeTool: "select",
    currentIdeaId: null,
    hydrated: false,
    keyPromptOpen: false,
    linkupKeyPresent: overrides.linkupKeyPresent ?? false,
    settings: {
      ...useGraph.getState().settings,
      apiKey: "test-key",
      provider: overrides.provider ?? "openrouter",
      model: "default/model",
      models: ["default/model", "card/model"],
    },
  });
}

function renderCard(
  CardComponent: typeof AskAiCard | typeof ConversationCard,
  id: string,
) {
  return render(
    <OverlayProvider>
      <ReactFlowProvider>
        <CardComponent {...nodeProps(id)} />
      </ReactFlowProvider>
    </OverlayProvider>,
  );
}

function KeyPromptSettings() {
  const open = useGraph((state) => state.keyPromptOpen);
  return open ? <SettingsModal initialCategory="ai" onClose={() => useGraph.getState().setKeyPromptOpen(false)} /> : null;
}

function hoverForTooltip(control: HTMLElement): string {
  fireEvent.pointerEnter(control);
  act(() => vi.advanceTimersByTime(DESIGN_TIMING_MS.intent));
  return screen.getByRole("tooltip").textContent ?? "";
}

function conversationSettingsEditCount() {
  return useGraph
    .getState()
    .intentLog.filter(
      (event) =>
        event.type === "card.content.edited" &&
        event.cardId === conversationCard.id &&
        event.data?.field === "conversationSettings",
    ).length;
}

describe("Ask and Conversation composition", () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollTo = vi.fn();
    resetOpenRouterCatalogForTests();
    vi.mocked(runInlineChain).mockClear();
    vi.mocked(runInlineDebate).mockClear();
    vi.mocked(resumeResearchRun).mockClear();
    reset();
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    Reflect.deleteProperty(window, "eidoDesktop");
    Reflect.deleteProperty(window, "eidoProfileReview");
    Reflect.deleteProperty(window, "eidoWorkspaces");
  });

  it("opens API key settings after a real keyless conversation Run press", async () => {
    useGraph.setState((state) => ({
      settings: { ...state.settings, apiKey: "" },
      connections: [{
        id: "participant-conversation",
        from: { cardId: askCard.id }, to: { cardId: conversationCard.id },
        strength: "strong", polarity: "helps", role: "feeds",
      }],
    }));
    const Component = ConversationCard;
    render(
      <OverlayProvider>
        <ReactFlowProvider>
          <Component {...nodeProps(conversationCard.id)} />
          <KeyPromptSettings />
        </ReactFlowProvider>
      </OverlayProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: words.conversationRun }));

    expect(await screen.findByLabelText(words.apiKeyLabel)).toHaveValue("");
    expect(useGraph.getState().keyPromptOpen).toBe(true);
    expect(useGraph.getState().runs).toEqual([]);
  });

  it("keeps one Send action and the model inside the unified composer", () => {
    const { container } = renderCard(AskAiCard, askCard.id);
    const composer = container.querySelector<HTMLElement>(".ask-composer")!;
    expect(composer.querySelectorAll(".e-button--primary")).toHaveLength(1);
    expect(within(composer).getByRole("button", { name: "Send" })).toHaveClass("e-button--primary");
    expect(within(composer).getByRole("button", { name: "Add files or AI" })).toBeVisible();
    expect(within(composer).getByRole("combobox", { name: "Model" })).toBeVisible();
    expect(within(composer).queryByRole("radiogroup")).toBeNull();
    expect(screen.getByRole("button", { name: words.showWhatAiUsed })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Chain" })).toBeNull();
  });

  it("warns before turning on OpenRouter web search without a Linkup key, supports never reminding again, and cycles Off to Web to Off", async () => {
    setOpenRouterWebSearchReminderDismissed(false);
    const { container } = renderCard(AskAiCard, askCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    const globe = within(foot).getByRole("button", { name: "Web" });
    expect(globe).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(globe);

    const dialog = screen.getByRole("dialog", { name: words.openRouterWebSearchTitle });
    expect(within(dialog).getByText(words.openRouterWebSearchBody)).toBeInTheDocument();
    expect(within(dialog).getByText(words.openRouterWebSearchAdvice)).toBeInTheDocument();
    const checkbox = within(dialog).getByRole("checkbox", {
      name: words.openRouterWebSearchNeverRemind,
    });
    expect(checkbox).not.toBeChecked();
    expect(useGraph.getState().cards.find((c) => c.id === askCard.id)?.agentic).toBeUndefined();

    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: words.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(useGraph.getState().cards.find((c) => c.id === askCard.id)?.agentic).toBeUndefined();

    fireEvent.click(within(foot).getByRole("button", { name: "Web" }));
    const confirmDialog = screen.getByRole("dialog", { name: words.openRouterWebSearchTitle });
    fireEvent.click(
      within(confirmDialog).getByRole("checkbox", { name: words.openRouterWebSearchNeverRemind }),
    );
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: words.openRouterWebSearchContinue }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    expect(useGraph.getState().cards.find((c) => c.id === askCard.id)?.agentic).toBe(true);
    const globeOn = within(foot).getByRole("button", { name: "Web on" });
    expect(globeOn).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByText(words.reachResearchNote)).toBeNull();
    expect(foot.querySelector(".web-depth-pick")).toBeNull();

    fireEvent.click(globeOn);
    const card = useGraph.getState().cards.find((c) => c.id === askCard.id);
    expect(card?.agentic).toBeUndefined();
    const globeOffAgain = within(foot).getByRole("button", { name: "Web" });
    expect(globeOffAgain).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(globeOffAgain);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useGraph.getState().cards.find((c) => c.id === askCard.id)?.agentic).toBe(true);
  });

  it("opens Settings from the OpenRouter web search reminder without turning Web mode on", async () => {
    setOpenRouterWebSearchReminderDismissed(false);
    const { container } = renderCard(AskAiCard, askCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    fireEvent.click(within(foot).getByRole("button", { name: "Web" }));
    const dialog = screen.getByRole("dialog", { name: words.openRouterWebSearchTitle });
    fireEvent.click(
      within(dialog).getByRole("button", { name: words.openRouterWebSearchOpenSettings }),
    );

    await waitFor(() => expect(useGraph.getState().keyPromptOpen).toBe(true));
    expect(useGraph.getState().cards.find((c) => c.id === askCard.id)?.agentic).toBeUndefined();
  });

  it("cycles Off to Web to Research to Off with a key, warning at no arming press", () => {
    reset([askCard], [], { linkupKeyPresent: true });
    const { container } = renderCard(AskAiCard, askCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    fireEvent.click(within(foot).getByRole("button", { name: "Web" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useGraph.getState().cards.find((c) => c.id === askCard.id)?.agentic).toBe(true);
    expect(useGraph.getState().cards.find((c) => c.id === askCard.id)?.meta).toBeUndefined();
    expect(screen.queryByText(words.reachResearchNote)).toBeNull();

    const toResearch = within(foot).getByRole("button", { name: "Web on" });
    fireEvent.click(toResearch);
    expect(
      useGraph.getState().cards.find((c) => c.id === askCard.id)?.meta?.reachMode,
    ).toBe("research");
    const researchGlobe = within(foot).getByRole("button", { name: "Research" });
    expect(researchGlobe).toHaveAttribute("aria-pressed", "true");
    expect(researchGlobe).toHaveClass("reach-toggle--research");
    expect(screen.queryByText(words.reachResearchNote)).toBeNull();

    fireEvent.click(researchGlobe);
    const card = useGraph.getState().cards.find((c) => c.id === askCard.id);
    expect(card?.agentic).toBeUndefined();
    expect(card?.meta).toBeUndefined();
  });

  const researchCard: Card = {
    ...askCard,
    id: "ask-research-run",
    agentic: true,
    meta: { reachMode: "research" },
  };

  it("answers a research Run press with the depth choice, and takes a second Run press to spend", async () => {
    reset([structuredClone(researchCard)], [], { linkupKeyPresent: true });
    const { container } = renderCard(AskAiCard, researchCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    const note = screen.getByText(words.reachResearchNote);
    expect(note.textContent).not.toMatch(/[$€¢]|credit|cost|price/i);
    expect(vi.mocked(runInlineChain)).not.toHaveBeenCalled();
    const depthRow = screen.getByRole("radiogroup", { name: words.researchDepthChoiceLabel });
    const depthKeys = within(depthRow).getAllByRole("radio");
    expect(depthKeys.map((key) => key.textContent)).toEqual(["S", "M", "L", "XL"]);
    expect(depthKeys[0]).toHaveAttribute("aria-checked", "true");
    expect(depthKeys.slice(1).every((key) => key.getAttribute("aria-checked") === "false"))
      .toBe(true);

    expect(within(foot).getByRole("button", { name: "Send" })).toHaveClass(
      "e-button--primary",
    );

    expect([
      words.researchDepthSHint,
      words.researchDepthMHint,
      words.researchDepthLHint,
      words.researchDepthXLHint,
    ]).toEqual(["2-5 min · $0.25", "3-5 min · $0.50", "5-10 min · $1.50", "10-20 min · $2.50"]);
    expect(screen.getByText(words.researchDepthSHint)).toBeInTheDocument();

    fireEvent.pointerDown(depthKeys[1], { button: 0 });
    expect(vi.mocked(runInlineChain)).not.toHaveBeenCalled();
    expect(screen.getByText(words.reachResearchNote)).toBeInTheDocument();
    expect(
      useGraph.getState().cards.find((c) => c.id === researchCard.id)?.meta?.researchDepth,
    ).toBe("M");
    const afterPick = within(
      screen.getByRole("radiogroup", { name: words.researchDepthChoiceLabel }),
    ).getAllByRole("radio");
    expect(afterPick[1]).toHaveAttribute("aria-checked", "true");
    expect(afterPick[0]).toHaveAttribute("aria-checked", "false");
    expect(screen.getByText(words.researchDepthMHint)).toBeInTheDocument();
    expect(screen.queryByText(words.researchDepthSHint)).toBeNull();

    fireEvent.pointerDown(afterPick[3], { button: 0 });
    expect(vi.mocked(runInlineChain)).not.toHaveBeenCalled();
    expect(
      useGraph.getState().cards.find((c) => c.id === researchCard.id)?.meta?.researchDepth,
    ).toBe("XL");

    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(vi.mocked(runInlineChain)).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(words.reachResearchNote)).toBeNull();

    await waitFor(() =>
      expect(within(foot).getByRole("button", { name: "Send" })).toBeInTheDocument(),
    );
    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    expect(vi.mocked(runInlineChain)).toHaveBeenCalledTimes(1);
    const reasked = screen.getByRole("radiogroup", { name: words.researchDepthChoiceLabel });
    const reaskedKeys = within(reasked).getAllByRole("radio");
    expect(reaskedKeys[3]).toHaveAttribute("aria-checked", "true");
    expect(reaskedKeys[0]).toHaveAttribute("aria-checked", "false");
  });

  it("stands the research question down when the globe leaves research, starting nothing", () => {
    reset([structuredClone(researchCard)], [], { linkupKeyPresent: true });
    const { container } = renderCard(AskAiCard, researchCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    expect(screen.getByText(words.reachResearchNote)).toBeInTheDocument();

    fireEvent.click(within(foot).getByRole("button", { name: "Research" }));
    expect(screen.queryByText(words.reachResearchNote)).toBeNull();
    expect(vi.mocked(runInlineChain)).not.toHaveBeenCalled();
    expect(within(foot).getByRole("button", { name: "Send" })).toHaveClass(
      "e-button--primary",
    );
  });

  it("offers Resume only in research mode with a standing job id, and Resume polls rather than submits", async () => {
    reset(
      [{
        ...structuredClone(researchCard),
        meta: {
          reachMode: "research",
          researchJob: { id: "job-42", submittedAt: "2026-08-18T00:00:00.000Z" },
        },
      }],
      [],
      { linkupKeyPresent: true },
    );
    const { container } = renderCard(AskAiCard, researchCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    fireEvent.click(within(foot).getByRole("button", { name: words.researchResume }));
    await waitFor(() => expect(vi.mocked(resumeResearchRun)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(resumeResearchRun)).toHaveBeenCalledWith(
      researchCard.id,
      expect.anything(),
    );
    expect(vi.mocked(runInlineChain)).not.toHaveBeenCalled();
  });

  it("never offers Resume outside research mode or without a standing job id", () => {
    reset(
      [{
        ...structuredClone(askCard),
        agentic: true,
        meta: { researchJob: { id: "job-42", submittedAt: "2026-08-18T00:00:00.000Z" } },
      }],
      [],
      { linkupKeyPresent: true },
    );
    const web = renderCard(AskAiCard, askCard.id);
    expect(
      within(web.container.querySelector<HTMLElement>(".card.askAi")!)
        .queryByRole("button", { name: words.researchResume }),
    ).toBeNull();
    web.unmount();

    reset([structuredClone(researchCard)], [], { linkupKeyPresent: true });
    const research = renderCard(AskAiCard, researchCard.id);
    expect(
      within(research.container.querySelector<HTMLElement>(".card.askAi")!)
        .queryByRole("button", { name: words.researchResume }),
    ).toBeNull();
  });

  it("never warns a web-mode Run press", async () => {
    const webCard: Card = { ...askCard, id: "ask-web-run", agentic: true };
    reset([webCard], [], { linkupKeyPresent: true });
    const { container } = renderCard(AskAiCard, webCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    await waitFor(() => expect(vi.mocked(runInlineChain)).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(words.reachResearchNote)).toBeNull();
  });

  it("reads a stored mode it does not recognise as Web", () => {
    reset([{ ...askCard, agentic: true, meta: { reachMode: "exhaustive" } }], [], {
      linkupKeyPresent: true,
    });
    const { container } = renderCard(AskAiCard, askCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    expect(within(foot).getByRole("button", { name: "Web on" }))
      .not.toHaveClass("reach-toggle--research");
    expect(screen.queryByText(words.reachResearchNote)).toBeNull();
  });

  it("says three words for three states, and nothing else", () => {
    vi.useFakeTimers();
    try {
      reset([{ ...askCard, agentic: true }]);
      const { container } = renderCard(AskAiCard, askCard.id);
      const foot = container.querySelector<HTMLElement>(".card.askAi")!;
      const globe = within(foot).getByRole("button", { name: "Web on" });

      expect(hoverForTooltip(globe)).toBe("Web on");

      act(() => {
        useGraph.setState({ linkupKeyPresent: true });
      });
      fireEvent.click(globe);
      const researchGlobe = within(foot).getByRole("button", {
        name: "Research",
      });
      expect(researchGlobe).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("tooltip").textContent).toBe("Research");

      fireEvent.click(researchGlobe);
      expect(within(foot).getByRole("button", { name: "Web" }))
        .toHaveAttribute("aria-pressed", "false");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["claude-code", "codex", "antigravity"] as const)(
    "keeps the composer free of folder menus and Eido Web research for %s",
    (provider) => {
      reset([{ ...askCard, agentic: true, meta: { reachMode: "research" } }], [], {
        linkupKeyPresent: true,
        provider,
      });
      const { container } = renderCard(AskAiCard, askCard.id);
      const foot = container.querySelector<HTMLElement>(".card.askAi")!;

      expect(within(foot).getAllByRole("textbox", { name: "Ask AI" })).toHaveLength(1);
      expect(within(foot).getByRole("combobox", { name: words.modelLabel })).toBeEnabled();
      expect(within(foot).getByRole("button", { name: "Send" })).toBeEnabled();
      expect(within(foot).queryByRole("button", { name: "Project folder" })).toBeNull();
      expect(within(foot).queryByRole("button", { name: "Skills" })).toBeNull();
      expect(within(foot).queryByRole("button", { name: "Web" })).toBeNull();
      expect(within(foot).queryByRole("button", { name: "Web on" })).toBeNull();
      expect(within(foot).queryByRole("button", { name: "Research" })).toBeNull();
      expect(screen.queryByText(words.reachResearchNote)).toBeNull();
    },
  );

  it("shows the Route key only on chained Ask cards with a quiet count above 1, subdues card-foot Run while preview is open, and enforces Web research confirmation", async () => {
    const upstreamAsk: Card = {
      id: "ask-upstream",
      kind: "askAi",
      title: "Research brief",
      blocks: [{ id: "up-body", text: "Gather market facts." }],
      position: { x: 0, y: 0 },
      model: "card/model",
    };
    const upstreamResult: Card = {
      id: "result-upstream",
      kind: "result",
      blocks: [{ id: "res-body", text: "" }],
      position: { x: 240, y: 0 },
    };
    const targetAsk: Card = {
      id: "ask-target",
      kind: "askAi",
      title: "Launch plan",
      blocks: [{ id: "target-body", text: "Write launch plan." }],
      position: { x: 480, y: 0 },
      model: "card/model",
      agentic: true,
      meta: { reachMode: "research" },
    };

    reset([upstreamAsk, upstreamResult, targetAsk], [], { linkupKeyPresent: true });
    useGraph.setState({
      connections: [
        {
          id: "c1",
          from: { cardId: upstreamAsk.id },
          to: { cardId: upstreamResult.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
        },
        {
          id: "c2",
          from: { cardId: upstreamResult.id },
          to: { cardId: targetAsk.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
        },
      ],
    });

    const { container } = renderCard(AskAiCard, targetAsk.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    const routeBtn = within(foot).getByRole("button", { name: "Chain" });
    expect(routeBtn).toHaveClass(
      "e-button",
      "e-button--compact",
      "e-icon-button",
      "ask-chain-route-btn",
    );
    expect(within(routeBtn).getByText("2")).toBeVisible();

    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    expect(vi.mocked(runInlineChain)).not.toHaveBeenCalled();

    const subduedRun = within(foot).getByRole("button", { name: "Send" });
    expect(subduedRun).toHaveClass("ask-run-subdued");
    expect(subduedRun).not.toHaveClass("e-button--primary");

    const dialog = await screen.findByRole("dialog", { name: words.whatWillRun });
    expect(within(dialog).getByText(words.chainWebResearchTitle)).toBeVisible();
    expect(within(dialog).getByText(words.chainWebResearchNote)).toBeVisible();

    fireEvent.click(within(dialog).getByRole("button", { name: "Run 2" }));
    await waitFor(() => expect(vi.mocked(runInlineChain)).toHaveBeenCalledTimes(1));

    act(() => {
      useGraph.setState({
        outputs: [{
          id: "out-up",
          resultCardId: upstreamResult.id,
          chosenVersionId: "ver-up",
          versions: [{
            id: "ver-up",
            number: 1,
            text: "facts",
            createdAt: "2026-07-18T00:00:00.000Z",
            fromRunId: "run-up",
          }],
        }],
        runs: [{
          id: "run-up",
          startedAt: "2026-07-18T00:00:00.000Z",
          askAiCardId: upstreamAsk.id,
          model: "card/model",
          usedCardIds: [],
          usedConnectionIds: [],
          modIds: [],
          appliedMods: [],
          compiledInstruction: "",
          producedVersionId: "ver-up",
          status: "done",
        }],
      });
    });

    const routeSingle = within(foot).getByRole("button", { name: "Chain" });
    expect(routeSingle.querySelector(".ask-chain-route-count")).toBeNull();
  });

  it("keeps CardShell anchor ref stable across re-renders so AskAiCard opens the board-linked popover and renders live step pins", () => {
    const upstreamAsk: Card = {
      id: "ask-pop-a",
      kind: "askAi",
      title: "Step A",
      blocks: [{ id: "pop-a-body", text: "First" }],
      position: { x: 0, y: 0 },
      model: "card/model",
    };
    const upstreamResult: Card = {
      id: "res-pop-a",
      kind: "result",
      blocks: [{ id: "pop-res-body", text: "" }],
      position: { x: 240, y: 0 },
    };
    const targetAsk: Card = {
      id: "ask-pop-b",
      kind: "askAi",
      title: "Step B",
      blocks: [{ id: "pop-b-body", text: "Second" }],
      position: { x: 480, y: 0 },
      model: "card/model",
    };

    reset([upstreamAsk, upstreamResult, targetAsk]);
    useGraph.setState({
      connections: [
        {
          id: "pop-c1",
          from: { cardId: upstreamAsk.id },
          to: { cardId: upstreamResult.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
        },
        {
          id: "pop-c2",
          from: { cardId: upstreamResult.id },
          to: { cardId: targetAsk.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
        },
      ],
    });

    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1280 });
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 820 });

    const { container } = renderCard(AskAiCard, targetAsk.id);
    const cardEl = container.querySelector<HTMLElement>(".card.askAi")!;
    vi.spyOn(cardEl, "getBoundingClientRect").mockReturnValue({
      x: 420, y: 180, left: 420, top: 180, right: 700, bottom: 420, width: 280, height: 240,
      toJSON: () => ({}),
    } as DOMRect);

    const routeBtn = within(container).getByRole("button", { name: "Chain" });
    fireEvent.click(routeBtn);

    const popover = screen.getByRole("dialog", { name: words.whatWillRun });
    expect(popover).toHaveClass("chain-popover");
    expect(popover).toHaveAttribute("aria-modal", "false");
    expect(cardEl).toHaveClass("chain-plan-run");
    const resizeLayer = cardEl.querySelector(".card-resize-layer")!;
    const stepPin = cardEl.querySelector(".chain-step-pin")!;
    expect(stepPin).toHaveTextContent("2");
    expect(
      resizeLayer.compareDocumentPosition(stepPin) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("restores unsent drafts when the plan changes without replacing a new thought typed while waiting", async () => {
    reset([askCard], [], { provider: "codex" });
    renderCard(AskAiCard, askCard.id);
    const input = screen.getByRole("textbox", { name: "Ask AI" });
    const send = screen.getByRole("button", { name: "Send" });
    const prompt = "Compare these.\n- sketches\n- references";
    fireEvent.change(input, { target: { value: prompt } });
    vi.mocked(runInlineChain).mockResolvedValueOnce("plan-changed");
    fireEvent.click(send);
    await waitFor(() => expect(input).toHaveValue(prompt));
    expect(runInlineChain).toHaveBeenCalledWith(askCard.id, expect.objectContaining({
      targetPrompt: prompt, onSetup: expect.any(Function),
    }));

    let finish!: () => void;
    vi.mocked(runInlineChain).mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve("plan-changed");
    }));
    fireEvent.click(send);
    expect(input).toHaveValue("");
    fireEvent.change(input, { target: { value: "Keep this new thought." } });
    await act(async () => finish());
    expect(input).toHaveValue("Keep this new thought.");
  });

  it("finds skills in the Board folder from / and waits for Send after a selection", async () => {
    const folder = { id: "e368bff4-7c5c-4d87-b16e-0b17d75b68a3", name: "Posters" };
    const skills = vi.fn(async () => [{ name: "paint", description: "Paint a poster" }]);
    Object.defineProperty(window, "eidoWorkspaces", { configurable: true, value: {
      boardFolders: async () => ({ workspaceId: folder.id, folders: [folder] }),
      addBoardFolder: vi.fn(), removeBoardFolder: vi.fn(), skills,
    } });
    reset([askCard], [], { provider: "codex" });
    useGraph.setState({ currentIdeaId: "posters" });
    await changeBoardFolders("posters", { kind: "load" });
    renderCard(AskAiCard, askCard.id);
    const input = screen.getByRole("textbox", { name: "Ask AI" });
    expect(skills).not.toHaveBeenCalled();
    expect(useGraph.getState().cards[0]?.meta?.cliWorkspaceId).toBeUndefined();

    fireEvent.change(input, { target: { value: "/" } });
    expect(await screen.findByRole("option", { name: /^\/paint/ })).toBeVisible();
    expect(skills).toHaveBeenCalledExactlyOnceWith("codex", folder.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveValue("/paint ");
    expect(runInlineChain).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "/paint In navy." } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(runInlineChain).toHaveBeenCalledWith(askCard.id, expect.objectContaining({
      targetPrompt: "/paint In navy.",
    })));
  });

  it("targets the only agent in a mixed room without opening a folder or research menu", async () => {
    reset([{
      ...askCard, meta: { askV3: { versions: [], standaloneParticipants: [
        { id: "default", model: "card/model" },
        { id: "designer", model: "default", provider: "codex" },
      ] } },
    }]);
    renderCard(AskAiCard, askCard.id);
    expect(screen.getByRole("combobox", { name: "Model for Codex" })).toHaveTextContent("Codex");
    expect(screen.queryByRole("button", { name: "Project folder" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Web" })).toBeNull();
    const input = screen.getByRole("textbox", { name: "Ask AI" });
    fireEvent.change(input, { target: { value: "/paint In navy." } });
    expect(runInlineDebate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send to Codex" }));
    await waitFor(() => expect(runInlineDebate).toHaveBeenCalledWith(askCard.id, expect.objectContaining({
      participantId: "designer", userMessage: "/paint In navy.",
    })));
    expect(runInlineChain).not.toHaveBeenCalled();
  });

  it("chooses one named agent from the slash list instead of sending a command twice", async () => {
    const skills = vi.fn(async () => [{ name: "paint", description: "Paint a poster" }]);
    Object.defineProperty(window, "eidoWorkspaces", { configurable: true, value: { skills } });
    reset([{
      ...askCard, meta: { askV3: { versions: [], standaloneParticipants: [
        { id: "editor", model: "default", provider: "claude-code" },
        { id: "designer", model: "default", provider: "codex" },
      ] } },
    }]);
    renderCard(AskAiCard, askCard.id);
    const input = screen.getByRole("textbox", { name: "Ask AI" });
    fireEvent.change(input, { target: { value: "/paint In navy." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByText(words.cliSkillSolo)).toBeVisible();
    expect(input).toHaveValue("/paint In navy.");
    expect(runInlineDebate).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "/" } });
    const option = await screen.findByRole("option", { name: /paint.*Codex/i });
    fireEvent.click(option);
    expect(input).toHaveValue("/paint ");
    expect(runInlineDebate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send to Codex" }));
    await waitFor(() => expect(runInlineDebate).toHaveBeenCalledWith(askCard.id, expect.objectContaining({
      participantId: "designer", userMessage: "/paint",
    })));
  });

  it("preserves a lone guest's identity and ignores an old per-Card folder setting", () => {
    reset([{ ...askCard, meta: {
      aiProvider: "codex",
      cliWorkspaceId: "e368bff4-7c5c-4d87-b16e-0b17d75b68a3",
      askV3: { versions: [], standaloneParticipants: [
        { id: "editor", model: "default", provider: "claude-code" },
        { id: "designer", model: "default", provider: "antigravity" },
      ] },
    } }]);
    renderCard(AskAiCard, askCard.id);
    fireEvent.click(screen.getAllByRole("button", { name: /^Remove / })[1]!);
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("Claude Code");
    expect(screen.queryByRole("button", { name: "Project folder" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Mention" })).toBeNull();
    expect(useGraph.getState().cards[0]?.meta).toMatchObject({
      aiProvider: "codex",
      askV3: { standaloneParticipants: [{ id: "editor", provider: "claude-code" }] },
    });
  });

  it("selects a CLI on one Ask without changing the Idea provider", () => {
    reset([askCard]);
    renderCard(AskAiCard, askCard.id);

    fireEvent.click(screen.getByRole("combobox", { name: words.modelLabel }));
    fireEvent.pointerDown(screen.getByRole("radio", { name: words.aiProviderClaudeCode }));
    expect(useGraph.getState().cards[0]?.meta?.aiProvider).toBeUndefined();
    fireEvent.click(screen.getByRole("option", { name: "Default" }));

    expect(useGraph.getState().settings.provider).toBe("openrouter");
    expect(useGraph.getState().cards[0]?.meta?.aiProvider).toBe("claude-code");
    expect(screen.getByRole("combobox", { name: words.modelLabel })).toHaveTextContent("Claude Code");
    expect(useGraph.getState().cards[0]?.model).toBe("default");
  });

  it("changes native reasoning on one Ask without changing the Idea or another Ask", () => {
    reset([askCard, { ...askCard, id: "other-ask" }]);
    act(() => useGraph.getState().setCardProvider(askCard.id, "codex"));
    const initialEffort = useGraph.getState().settings.reasoningEffort;
    renderCard(AskAiCard, askCard.id);

    fireEvent.click(screen.getByRole("combobox", { name: words.modelLabel }));
    fireEvent.pointerDown(screen.getByRole("radio", { name: words.reasoningHigh }));

    expect(useGraph.getState().cards[0]?.meta?.cliReasoningEffort).toBe("high");
    expect(useGraph.getState().cards[1]?.meta?.cliReasoningEffort).toBeUndefined();
    expect(useGraph.getState().settings.reasoningEffort).toBe(initialEffort);
    expect(screen.getByRole("radio", { name: words.reasoningHigh })).toBeChecked();
  });

  it("shows the fixed review model and disables per-card model edits", () => {
    Object.defineProperty(window, "eidoDesktop", { configurable: true, value: true });
    Object.defineProperty(window, "eidoProfileReview", { configurable: true, value: true });
    reset([askCard]);

    renderCard(AskAiCard, askCard.id);

    const picker = screen.getByRole("combobox", { name: words.modelLabel });
    expect(picker).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Project folder" })).toBeNull();
    expect(picker).toHaveTextContent("GPT 5.6 Luna");
    expect(useGraph.getState().cards[0]?.model).toBe("card/model");
  });

  it("keeps Conversation style and bounded turns in persisted card state through a shared stepper", () => {
    const { container } = renderCard(ConversationCard, conversationCard.id);
    const foot = container.querySelector<HTMLElement>(".card-foot")!;

    expect(foot.querySelectorAll(".e-button--primary")).toHaveLength(1);
    expect(
      within(foot).getByRole("button", { name: words.conversationRun }),
    ).toHaveClass("e-button--primary", "e-button--compact");
    expect(foot.querySelector(".mini-btn")).toBeNull();
    expect(
      within(container.querySelector<HTMLElement>(".card-body + .card-run-dock")!)
        .getByRole("combobox", { name: words.conversationStyle }),
    ).toHaveTextContent(words.conversationStyleCritique);
    expect(
      useGraph.getState().cards.find((card) => card.id === conversationCard.id)
        ?.conversationStyle,
    ).toBe("critique");

    const stepper = screen.getByRole("group", {
      name: words.conversationTurns,
    });
    const value = within(stepper).getByRole("spinbutton", {
      name: words.conversationTurns,
    });
    const decrement = within(stepper).getByRole("button", {
      name: "Decrease turns",
    });
    const increment = within(stepper).getByRole("button", {
      name: "Increase turns",
    });

    fireEvent.click(increment);
    expect(
      useGraph.getState().cards.find((card) => card.id === conversationCard.id)
        ?.conversationTurns,
    ).toBe(4);
    expect(value).toHaveValue(4);
    expect(conversationSettingsEditCount()).toBe(1);

    fireEvent.change(value, { target: { value: "99" } });
    expect(value).toHaveValue(20);
    expect(increment).toBeDisabled();
    expect(conversationSettingsEditCount()).toBe(2);

    fireEvent.change(value, { target: { value: "0" } });
    expect(value).toHaveValue(1);
    expect(decrement).toBeDisabled();
    expect(conversationSettingsEditCount()).toBe(3);
  });

  it("keeps real Ask and Conversation cancellation reachable without a second primary action", () => {
    reset([askCard], [runningRun(askCard.id, "ask")]);
    const ask = renderCard(AskAiCard, askCard.id);
    const askFoot = ask.container.querySelector<HTMLElement>(".card.askAi")!;
    expect(askFoot.querySelector(".e-button--primary")).toBeNull();
    expect(
      within(askFoot).getByRole("button", { name: "Stop" }),
    ).toHaveClass("e-button--quiet", "e-button--compact");
    fireEvent.click(
      within(askFoot).getByRole("button", { name: "Stop" }),
    );
    expect(useGraph.getState().runs[0]?.status).toBe("canceled");
    ask.unmount();

    reset(
      [conversationCard],
      [runningRun(conversationCard.id, "conversation")],
    );
    const conversation = renderCard(ConversationCard, conversationCard.id);
    const conversationFoot =
      conversation.container.querySelector<HTMLElement>(".card-foot")!;
    expect(conversationFoot.querySelector(".e-button--primary")).toBeNull();
    expect(
      within(conversationFoot).getByRole("button", {
        name: words.conversationCancel,
      }),
    ).toHaveClass("e-button--quiet", "e-button--compact");
    fireEvent.click(
      within(conversationFoot).getByRole("button", {
        name: words.conversationCancel,
      }),
    );
    expect(useGraph.getState().runs[0]?.status).toBe("canceled");
  });

  it("shows one shared next-step Callout and a failed state when Conversation cannot start", async () => {
    reset([conversationCard]);
    const { container } = renderCard(ConversationCard, conversationCard.id);

    fireEvent.click(
      screen.getByRole("button", { name: words.conversationRun }),
    );

    await waitFor(() =>
      expect(screen.getByText(words.errNoParticipants)).toBeInTheDocument(),
    );
    expect(container.querySelectorAll(".e-callout")).toHaveLength(1);
    expect(screen.getAllByText(words.errNoParticipants)).toHaveLength(1);
    expect(container.querySelector(".card-run-dock > .card-run-callout"))
      .toHaveTextContent(words.errNoParticipants);
    expect(
      container.querySelector(".card-foot .e-state-word--failed"),
    ).toHaveTextContent(words.couldntRun);
  });

  it("confirms upstream OpenRouter Web charges when the destination runs with a CLI", async () => {
    const source = { ...askCard, id: "source", agentic: true, meta: { aiProvider: "openrouter", reachMode: "web" } };
    const result: Card = { ...askCard, id: "result", kind: "result" };
    const local = { ...askCard, meta: { aiProvider: "codex" }, model: "default" };
    reset([source, result, local]);
    const edge = { strength: "strong", polarity: "helps", role: "feeds" } as const;
    useGraph.setState({ connections: [
      { ...edge, id: "a", from: { cardId: source.id }, to: { cardId: result.id } },
      { ...edge, id: "b", from: { cardId: result.id }, to: { cardId: local.id } },
    ] });
    renderCard(AskAiCard, local.id);
    expect(screen.queryByRole("button", { name: "Web" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const reminder = await screen.findByRole("dialog", { name: words.openRouterWebSearchTitle });
    expect(runInlineChain).not.toHaveBeenCalled();
    fireEvent.click(within(reminder).getByRole("button", { name: words.openRouterWebSearchRunContinue }));
    await waitFor(() => expect(runInlineChain).toHaveBeenCalledWith(local.id, expect.objectContaining({
      approvedPaidPlan: expect.objectContaining({ steps: {
        [source.id]: { provider: "openrouter", reach: "openrouter-web" },
        [local.id]: expect.objectContaining({ provider: "codex" }),
      } }),
    })));
  });

  it("opens ChainPreview gate on Run when a single upstream paid-Research card has never run", async () => {
    const upstreamResearch: Card = {
      id: "ask-up",
      kind: "askAi",
      blocks: [{ id: "ask-up-b", text: "Research the market." }],
      position: { x: -300, y: 0 },
      agentic: true,
      meta: { reachMode: "research", researchDepth: "L" },
    };
    const upstreamResult: Card = {
      id: "res-up",
      kind: "result",
      blocks: [{ id: "res-up-b", text: "" }],
      position: { x: -150, y: 0 },
    };
    const downstreamAsk: Card = {
      id: "ask-down",
      kind: "askAi",
      blocks: [{ id: "ask-down-b", text: "Summarize the findings." }],
      position: { x: 100, y: 0 },
    };
    reset([upstreamResearch, upstreamResult, downstreamAsk], [], { linkupKeyPresent: true });
    useGraph.setState({
      connections: [
        {
          id: "c-up-res",
          from: { cardId: upstreamResearch.id },
          to: { cardId: upstreamResult.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
        },
        {
          id: "c-res-down",
          from: { cardId: upstreamResult.id },
          to: { cardId: downstreamAsk.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
        },
      ],
    });

    const { container } = renderCard(AskAiCard, downstreamAsk.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;
    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));

    const dialog = await screen.findByRole("dialog", { name: words.whatWillRun });
    expect(within(dialog).getByText(words.chainWebResearchTitle)).toBeVisible();
    expect(within(dialog).getByText(words.researchDepthLHint)).toBeVisible();
    expect(runInlineChain).not.toHaveBeenCalled();
  });

  it("restores focus to Run when ChainPreview was opened by Run, and to Route when opened by Route", async () => {
    const upstreamResearch: Card = {
      id: "ask-focus-up",
      kind: "askAi",
      title: "Research step",
      blocks: [{ id: "ask-focus-up-b", text: "Research the market." }],
      position: { x: -300, y: 0 },
      agentic: true,
      meta: { reachMode: "research", researchDepth: "S" },
    };
    const upstreamResult: Card = {
      id: "res-focus-up",
      kind: "result",
      blocks: [{ id: "res-focus-up-b", text: "" }],
      position: { x: -150, y: 0 },
    };
    const downstreamAsk: Card = {
      id: "ask-focus-down",
      kind: "askAi",
      title: "Final step",
      blocks: [{ id: "ask-focus-down-b", text: "Summarise findings." }],
      position: { x: 100, y: 0 },
    };
    reset([upstreamResearch, upstreamResult, downstreamAsk], [], { linkupKeyPresent: true });
    useGraph.setState({
      connections: [
        {
          id: "c-focus-1",
          from: { cardId: upstreamResearch.id },
          to: { cardId: upstreamResult.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
        },
        {
          id: "c-focus-2",
          from: { cardId: upstreamResult.id },
          to: { cardId: downstreamAsk.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
        },
      ],
    });

    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1280 });
    Object.defineProperty(document.documentElement, "clientHeight", { configurable: true, value: 820 });

    const { container } = renderCard(AskAiCard, downstreamAsk.id);
    const cardEl = container.querySelector<HTMLElement>(".card.askAi")!;
    vi.spyOn(cardEl, "getBoundingClientRect").mockReturnValue({
      x: 420, y: 180, left: 420, top: 180, right: 700, bottom: 420, width: 280, height: 240,
      toJSON: () => ({}),
    } as DOMRect);

    const foot = container.querySelector<HTMLElement>(".card.askAi")!;
    const runBtn = within(foot).getByRole("button", { name: "Send" });
    const contextBtn = within(foot).getByRole("button", { name: words.showWhatAiUsed });
    const routeBtn = within(foot).getByRole("button", { name: "Chain" });

    runBtn.focus();
    fireEvent.click(runBtn);
    const gatePopover = await screen.findByRole("dialog", { name: words.whatWillRun });
    expect(gatePopover).toHaveClass("chain-popover");
    expect(gatePopover).toHaveFocus();

    fireEvent.pointerDown(contextBtn);
    fireEvent.click(contextBtn);
    const peekModal = await screen.findByRole("dialog", { name: words.peekTitle });
    expect(peekModal).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: words.whatWillRun })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(document.querySelector(".e-overlay-backdrop")).toBeNull());
    expect(screen.getByRole("dialog", { name: words.whatWillRun })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: words.whatWillRun })).toBeNull());
    await waitFor(() => expect(runBtn).toHaveFocus());

    routeBtn.focus();
    fireEvent.click(routeBtn);
    const peekPopover = await screen.findByRole("dialog", { name: words.whatWillRun });
    expect(peekPopover).toHaveClass("chain-popover");
    expect(peekPopover).toHaveFocus();

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: words.whatWillRun })).toBeNull());
    await waitFor(() => expect(routeBtn).toHaveFocus());
  });

  it("refuses Run without falling back to OpenRouter search when a Research card loses its Linkup key", async () => {
    setOpenRouterWebSearchReminderDismissed(false);
    reset([structuredClone(researchCard)], [], { linkupKeyPresent: false });
    const { container } = renderCard(AskAiCard, researchCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    const researchGlobe = within(foot).getByRole("button", { name: "Research" });
    expect(researchGlobe).toHaveClass("reach-toggle--research");

    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    expect(runInlineChain).not.toHaveBeenCalled();
    expect(screen.getByText(words.errResearchNoLinkupKey)).toBeInTheDocument();

    fireEvent.click(researchGlobe);
    expect(useGraph.getState().cards.find((c) => c.id === researchCard.id)?.agentic).toBeUndefined();
  });

  it("shows the OpenRouter pricing reminder before running a Web-armed card after Linkup is removed", async () => {
    setOpenRouterWebSearchReminderDismissed(false);
    const webCard: Card = { ...askCard, id: "ask-web-no-linkup", agentic: true };
    reset([webCard], [], { linkupKeyPresent: false });
    const { container } = renderCard(AskAiCard, webCard.id);
    const foot = container.querySelector<HTMLElement>(".card.askAi")!;

    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    const dialog = await screen.findByRole("dialog", { name: words.openRouterWebSearchTitle });
    expect(runInlineChain).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: words.cancel }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(runInlineChain).not.toHaveBeenCalled();

    fireEvent.click(within(foot).getByRole("button", { name: "Send" }));
    const confirmDialog = await screen.findByRole("dialog", { name: words.openRouterWebSearchTitle });
    fireEvent.click(
      within(confirmDialog).getByRole("button", { name: words.openRouterWebSearchRunContinue }),
    );
    await waitFor(() => expect(vi.mocked(runInlineChain)).toHaveBeenCalledTimes(1));
    expect(vi.mocked(runInlineChain)).toHaveBeenCalledWith(
      webCard.id,
      expect.objectContaining({
        approvedPaidPlan: {
          ideaId: null,
          steps: {
            [webCard.id]: { provider: "openrouter", reach: "openrouter-web" },
          },
        },
      }),
    );
  });

  it("keeps main model and Add AI at bottom-left with Mention next to +, moves wired AI model to tooltip, and mentions it on name click", () => {
    const originalRequestCardFocus = useGraph.getState().requestCardFocus;
    vi.useFakeTimers();
    try {
      const requestCardFocus = vi.fn();
      const wiredNote: Card = {
        id: "wired-note",
        kind: "note",
        blocks: [{ id: "wn-1", text: "Protect Friday launch momentum" }],
        position: { x: 0, y: 0 },
      };
      reset([askCard, wiredNote]);
      useGraph.setState({
        requestCardFocus,
        connections: [{
          id: "w-ai",
          from: { cardId: wiredNote.id },
          to: { cardId: askCard.id },
          strength: "strong",
          polarity: "helps",
          role: "feeds",
          meta: { aiParticipant: { model: "openai/gpt-5" } },
        }],
      });

      const { container } = renderCard(AskAiCard, askCard.id);
      const participantsRow = container.querySelector<HTMLElement>(".ask-participants-row")!;
      const barLeft = container.querySelector<HTMLElement>(".ask-composer-bar__left")!;

      expect(within(participantsRow).queryByRole("button", { name: "Add files or AI" })).toBeNull();
      expect(participantsRow.querySelector(".ask-face-model")).toBeNull();

      const addAi = within(barLeft).getByRole("button", { name: "Add files or AI" });
      expect(within(barLeft).queryByRole("combobox")).toBeNull();
      expect(within(participantsRow).getByRole("combobox", { name: "Model" })).toBeVisible();
      const mentionButton = within(barLeft).getByRole("button", { name: "Mention" });
      expect(addAi.compareDocumentPosition(mentionButton) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      const name = within(participantsRow).getByRole("button", { name: "Protect Friday launch momentum" });
      expect(hoverForTooltip(name)).toBe("GPT 5");

      fireEvent.click(name);
      expect(within(container).getByRole("textbox", { name: "Ask AI" })).toHaveValue("@Protect-Friday-launch ");
      expect(requestCardFocus).not.toHaveBeenCalled();
      expect(within(participantsRow).getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
    } finally {
      useGraph.setState({ requestCardFocus: originalRequestCardFocus });
      vi.useRealTimers();
    }
  });

  it("places one exclusive Keep toggle on the version bar instead of per-message hover actions", () => {
    const now = "2026-12-20T00:00:00.000Z";
    const multiVerAsk: Card = {
      ...askCard,
      id: "ask-ver-keep",
      meta: {
        askV3: {
          activeVersionId: "v1",
          standaloneParticipants: [],
          versions: [
            {
              id: "v1",
              number: 1,
              createdAt: now,
              messages: [
                { id: "u1", role: "user", text: "First?", createdAt: now },
                { id: "a1", role: "assistant", text: "Answer one.", model: "card/model", createdAt: now },
                { id: "u1b", role: "user", text: "More?", createdAt: now },
                { id: "a1b", role: "assistant", text: "Answer one-b.", model: "card/model", createdAt: now },
              ],
            },
            {
              id: "v2",
              number: 2,
              createdAt: now,
              messages: [
                { id: "u2", role: "user", text: "Second?", createdAt: now },
                { id: "a2", role: "assistant", text: "Answer two.", model: "card/model", createdAt: now },
              ],
            },
          ],
        },
      },
    };
    reset([multiVerAsk]);
    const { container } = renderCard(AskAiCard, multiVerAsk.id);

    const msgActions = container.querySelectorAll(".ask-msg-actions");
    expect(msgActions).toHaveLength(2);
    for (const row of msgActions) {
      expect(within(row as HTMLElement).queryByRole("button", { name: /Keep/i })).toBeNull();
    }

    const switcher = container.querySelector<HTMLElement>(".version-switcher")!;
    const v1Pill = switcher.querySelector<HTMLElement>(".ver-pill.active")!;
    expect(within(v1Pill).getByRole("button", { name: "v1" })).toHaveAttribute("aria-current", "true");
    fireEvent.click(within(v1Pill).getByRole("button", { name: "Keep" }));
    expect(within(v1Pill).getByRole("button", { name: "Kept" })).toHaveAttribute("aria-pressed", "true");
    expect(v1Pill).toHaveClass("kept");

    fireEvent.click(within(switcher).getByRole("button", { name: "v2" }));
    const v2Pill = switcher.querySelector<HTMLElement>(".ver-pill.active")!;
    const v1Inactive = within(switcher).getByRole("button", { name: "v1" });
    expect(v1Inactive).toHaveClass("kept");
    expect(v1Inactive.querySelector("svg")).toBeNull();
    expect(switcher.querySelectorAll(".ver-keep-btn")).toHaveLength(1);
    expect(within(v2Pill).getByRole("button", { name: "Keep" })).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(within(v2Pill).getByRole("button", { name: "Keep" }));
    expect(v2Pill).toHaveClass("kept");
    expect(within(switcher).getByRole("button", { name: "v1" })).not.toHaveClass("kept");
  });

  it("opens the shared Mod preview picker from Ask AI, connects the chosen Mod, and focuses it", () => {
    reset([structuredClone(askCard)]);
    const { container } = renderCard(AskAiCard, askCard.id);
    const addModBtn = within(container).getByRole("button", { name: words.addMod });

    fireEvent.click(addModBtn);
    const menu = screen.getByRole("menu", { name: words.modLibrary });
    const radarRow = within(menu).getByRole("menuitem", { name: "RADAR" });
    fireEvent.pointerEnter(radarRow);

    const preview = menu.querySelector<HTMLElement>(".mod-library-preview")!;
    expect(preview.querySelector(".mod-face-host")).toHaveAttribute("data-mod-face-kind", "radar");

    fireEvent.click(radarRow);

    const state = useGraph.getState();
    const modCard = state.cards.find((c) => c.kind === "mod");
    expect(modCard?.modV2?.kind).toBe("radar");
    expect(
      state.connections.some(
        (c) => c.from.cardId === modCard?.id && c.to.cardId === askCard.id && c.role === "modifies",
      ),
    ).toBe(true);
    expect(state.cardFocusRequest?.cardId).toBe(modCard?.id);
  });
});
