/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, type AssistantChatResponse } from "../../shared/api";
import { AssistantDrawer } from "./AssistantDrawer";

function makeChatResponse(overrides: Partial<AssistantChatResponse> = {}): AssistantChatResponse {
  return {
    reply: "Created a draft scenario with a 3 m pergola.",
    toolCallLog: [
      {
        id: "tc-1",
        toolName: "create_scenario_draft",
        arguments: { name: "Pergola Draft" },
        result: {
          ok: true,
          toolName: "create_scenario_draft",
          data: { scenarioId: "draft-ai-1" },
          warnings: ["Confirm concrete footing depth"],
          errors: [],
        },
        timestamp: "2026-12-30T12:00:00.000Z",
      },
      {
        id: "tc-2",
        toolName: "validate_scenario",
        arguments: { scenarioId: "draft-ai-1" },
        result: {
          ok: false,
          toolName: "validate_scenario",
          data: { collisionCount: 1 },
          warnings: [],
          errors: [
            {
              code: "ERR_COLLISION",
              message: "Pergola post overlaps patio bench",
              field: "objects[0]",
            },
          ],
        },
        timestamp: "2026-12-30T12:00:01.000Z",
      },
    ],
    createdDraftScenarioId: "draft-ai-1",
    assumptions: ["Assumed 2.6 m clear height", "No existing underground utilities checked"],
    turnsUsed: 2,
    providerName: "FakeAssistantProvider",
    isRemote: false,
    ...overrides,
  };
}

describe("AssistantDrawer", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("defaults to local fake provider with Allow Remote AI unchecked and lists all 4 providers", () => {
    render(
      <AssistantDrawer
        open={true}
        projectId="proj-1"
        sendChat={vi.fn()}
        onInspectScenarioDiff={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    const drawer = screen.getByRole("complementary", { name: "AI Assistant" });
    const select = within(drawer).getByLabelText("Provider") as HTMLSelectElement;
    expect(select.value).toBe("fake");
    expect(Array.from(select.options).map((o) => o.text)).toEqual([
      "Local Demo (Fake)",
      "Local / OpenAI-Compatible",
      "Gemini (Remote)",
      "Anthropic (Remote)",
    ]);

    const checkbox = within(drawer).getByLabelText("Allow Remote AI") as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(within(drawer).getByText(/Remote AI calls are blocked unless/i)).toBeTruthy();
  });

  it("submits via Enter, renders assumptions, collapsible tool audit cards, and triggers Inspect Scenario Diff", async () => {
    const sendChat = vi.fn(async () => makeChatResponse());
    const onInspectScenarioDiff = vi.fn();

    render(
      <AssistantDrawer
        open={true}
        projectId="proj-1"
        sendChat={sendChat}
        onInspectScenarioDiff={onInspectScenarioDiff}
        onClose={vi.fn()}
      />,
    );

    const textarea = screen.getByLabelText("Assistant prompt") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Add a pergola\non the patio" } });
    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: true });
    expect(sendChat).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: "Enter", shiftKey: false });

    await waitFor(() => {
      expect(sendChat).toHaveBeenCalledWith("proj-1", {
        message: "Add a pergola\non the patio",
        history: [],
        allowRemoteAi: false,
        provider: "fake",
      });
    });

    expect(await screen.findByText("Created a draft scenario with a 3 m pergola.")).toBeTruthy();
    expect(screen.getByText("Assumed 2.6 m clear height")).toBeTruthy();
    expect(screen.getByText("No existing underground utilities checked")).toBeTruthy();

    // Tool-call cards start collapsed (<details>) and expose tool name + OK/Error badges
    const okSummary = screen.getByText("create_scenario_draft").closest("summary");
    const errSummary = screen.getByText("validate_scenario").closest("summary");
    expect(okSummary).not.toBeNull();
    expect(errSummary).not.toBeNull();
    expect(within(okSummary as HTMLElement).getByText("OK")).toBeTruthy();
    expect(within(okSummary as HTMLElement).getByText("1 warn")).toBeTruthy();
    expect(within(errSummary as HTMLElement).getByText("Error")).toBeTruthy();

    const firstDetails = okSummary?.closest("details") as HTMLDetailsElement;
    expect(firstDetails.open).toBe(false);
    fireEvent.click(okSummary as HTMLElement);
    expect(firstDetails.textContent).toContain('"Pergola Draft"');
    expect(firstDetails.textContent).toContain("Confirm concrete footing depth");

    const secondDetails = errSummary?.closest("details") as HTMLDetailsElement;
    fireEvent.click(errSummary as HTMLElement);
    expect(secondDetails.textContent).toContain("ERR_COLLISION");
    expect(secondDetails.textContent).toContain("Pergola post overlaps patio bench");

    // Inspect Scenario Diff button triggers callback with createdDraftScenarioId
    fireEvent.click(screen.getByRole("button", { name: "Inspect Scenario Diff" }));
    expect(onInspectScenarioDiff).toHaveBeenCalledWith("draft-ai-1");

    // Second turn sends conversation history cleanly
    sendChat.mockResolvedValueOnce(
      makeChatResponse({
        reply: "Done checking.",
        toolCallLog: [],
        createdDraftScenarioId: null,
        assumptions: [],
        turnsUsed: 1,
      }),
    );
    fireEvent.change(textarea, { target: { value: "Summarize again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(sendChat).toHaveBeenLastCalledWith("proj-1", {
        message: "Summarize again",
        history: [
          { role: "user", content: "Add a pergola\non the patio" },
          { role: "assistant", content: "Created a draft scenario with a 3 m pergola." },
        ],
        allowRemoteAi: false,
        provider: "fake",
      });
    });
  });

  it("shows loading state, surfaces ERR_PRIVACY_BLOCKED inline, and preserves prompt for retry", async () => {
    let rejectRequest: ((reason?: unknown) => void) | undefined;
    const sendChat = vi.fn(
      () =>
        new Promise<AssistantChatResponse>((_resolve, reject) => {
          rejectRequest = reject;
        }),
    );

    render(
      <AssistantDrawer
        open={true}
        projectId="proj-1"
        sendChat={sendChat}
        onInspectScenarioDiff={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("Provider"), { target: { value: "gemini" } });
    expect(screen.getByText(/ERR_PRIVACY_BLOCKED/)).toBeTruthy();

    const textarea = screen.getByLabelText("Assistant prompt") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Design shade sail" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(screen.getByRole("status").textContent).toContain("Running assistant tools");
    expect((screen.getByRole("button", { name: "Sending..." }) as HTMLButtonElement).disabled).toBe(true);

    rejectRequest?.(
      new ApiError({
        code: "ERR_PRIVACY_BLOCKED",
        message: "Remote AI calls are disabled.",
        status: 403,
      }),
    );

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("ERR_PRIVACY_BLOCKED");
    expect(alert.textContent).toContain("Remote AI calls are disabled.");
    expect(textarea.value).toBe("Design shade sail");

    // Opting in sends allowRemoteAi: true
    sendChat.mockResolvedValueOnce(
      makeChatResponse({
        reply: "Remote response received.",
        toolCallLog: [],
        createdDraftScenarioId: null,
        assumptions: [],
        isRemote: true,
        providerName: "GeminiProvider",
      }),
    );
    fireEvent.click(screen.getByLabelText("Allow Remote AI"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(sendChat).toHaveBeenLastCalledWith("proj-1", {
        message: "Design shade sail",
        history: [],
        allowRemoteAi: true,
        provider: "gemini",
      });
    });
    expect(await screen.findByText("Remote response received.")).toBeTruthy();
  });

  it("closes on Escape and preserves messages when toggled hidden and reopened", async () => {
    const onClose = vi.fn();
    const sendChat = vi.fn(async () =>
      makeChatResponse({
        reply: "Still here.",
        toolCallLog: [],
        createdDraftScenarioId: null,
        assumptions: [],
      }),
    );

    const { rerender } = render(
      <AssistantDrawer
        open={true}
        projectId="proj-1"
        sendChat={sendChat}
        onInspectScenarioDiff={vi.fn()}
        onClose={onClose}
      />,
    );

    fireEvent.change(screen.getByLabelText("Assistant prompt"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByText("Still here.")).toBeTruthy();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    rerender(
      <AssistantDrawer
        open={false}
        projectId="proj-1"
        sendChat={sendChat}
        onInspectScenarioDiff={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.queryByRole("complementary", { name: "AI Assistant" })).toBeNull();

    rerender(
      <AssistantDrawer
        open={true}
        projectId="proj-1"
        sendChat={sendChat}
        onInspectScenarioDiff={vi.fn()}
        onClose={onClose}
      />,
    );
    expect(screen.getByText("Still here.")).toBeTruthy();
  });
});
