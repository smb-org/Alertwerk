function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether a rule for chat can do anything visible. Only then does it need one of the few chat slots. */
export function ruleCanHaveChatOutput(value: Record<string, unknown>): boolean {
  const admitsEventSub = (action: unknown): boolean => isRecord(action) && (
    action.type === "alert" && Number.isSafeInteger(action.alert_id) && (action.alert_id as number) > 0 ||
    ["topfi", "chat_reply", "webhook", "obs_scene", "counter"].includes(String(action.type)) ||
    action.type === "ignore" && typeof action.count_as === "string");
  return Array.isArray(value.always_actions) && value.always_actions.some(admitsEventSub) ||
    Array.isArray(value.choices) && value.choices.some((choice) => isRecord(choice) &&
      Number.isInteger(choice.weight_pct) && (choice.weight_pct as number) > 0 &&
      Array.isArray(choice.actions) && choice.actions.some(admitsEventSub));
}
