function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Whether this action of a rule for chat needs a chat slot. Ignoring in „Sonst“ is silent: not even `count_as` counts. */
export function isChatOutput(action: unknown, isFallback: boolean): boolean {
  return isRecord(action) && (
    action.type === "alert" && Number.isSafeInteger(action.alert_id) && (action.alert_id as number) > 0 ||
    ["topfi", "chat_reply", "webhook", "obs_scene", "counter"].includes(String(action.type)) ||
    action.type === "ignore" && typeof action.count_as === "string" && !isFallback);
}

/**
 * Whether a rule for chat can do anything visible. Only then does it need one of the few chat slots. `isFallback` is what is
 * stored, not what a request says.
 */
export function ruleCanHaveChatOutput(value: Record<string, unknown>, isFallback: boolean): boolean {
  const admitsEventSub = (action: unknown): boolean => isChatOutput(action, isFallback);
  return Array.isArray(value.always_actions) && value.always_actions.some(admitsEventSub) ||
    Array.isArray(value.choices) && value.choices.some((choice) => isRecord(choice) &&
      Number.isInteger(choice.weight_pct) && (choice.weight_pct as number) > 0 &&
      Array.isArray(choice.actions) && choice.actions.some(admitsEventSub));
}
