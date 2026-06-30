// Mirrored from server/src/types.ts. Small union; kept in sync by hand.
export type Action =
  | { type: "step_start"; step: number }
  | { type: "thinking"; text: string }
  | { type: "text_delta"; text: string }
  | { type: "tool_use"; id: string; name: string; input: unknown; requiresApproval?: boolean }
  | { type: "tool_result"; id: string; content: string; isError: boolean; rejected?: boolean }
  | { type: "step_end"; step: number }
  | {
      type: "done";
      stopReason: string;
      usage?: { inputTokens: number; outputTokens: number };
    }
  | { type: "summarized"; summary: string; tokensBefore: number }
  | { type: "error"; message: string };