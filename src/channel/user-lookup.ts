/** `GET /users/lookup`: Twitch-Konten zu einem Namen oder zu IDs, für die Videos je Person. Liest nur. */
import type { UserLookupResult } from "../shared/personal-media";
import { apiError, apiJson, apiValidation, isDisplayName, isLogin, isRecord, isTwitchId } from "./helpers";

export interface UserLookupContext {
  getUsersByLogins(logins: string[]): Promise<unknown[]>;
  getUsersByIds(ids: string[]): Promise<unknown[]>;
}

export async function lookupUsers(query: URLSearchParams, twitch: UserLookupContext): Promise<Response> {
  if (query.has("login") === query.has("ids")) return apiValidation([{ field: "login", code: "ambiguous_shape" }]);
  const byLogin = query.has("login");
  const values = query.getAll(byLogin ? "login" : "ids");
  const asked = byLogin ? [values[0]!.toLowerCase()] : values[0]!.split(",");
  if (byLogin) {
    if (values.length !== 1 || !isLogin(asked[0]!)) return apiValidation([{ field: "login", code: "member" }]);
  } else if (values.length !== 1 || asked.length > 100 || !asked.every(isTwitchId) ||
      new Set(asked).size !== asked.length) {
    return apiValidation([{ field: "ids", code: "members" }]);
  }

  let answer: unknown[];
  try {
    answer = byLogin ? await twitch.getUsersByLogins(asked) : await twitch.getUsersByIds(asked);
  } catch { return apiError("helix_unavailable", 502); }
  const found = answer.flatMap(readUser);
  const result: UserLookupResult = { users: [], not_found: [] };
  for (const value of asked) {
    // Bei einem Namen zählt die Antwort, auch wenn das Konto inzwischen anders heißt.
    const user = byLogin ? found[0] : found.find((entry) => entry.user_id === value);
    if (user) result.users.push(user);
    else result.not_found.push(value);
  }
  return apiJson(result);
}

function readUser(value: unknown): UserLookupResult["users"] {
  if (!isRecord(value) || !isTwitchId(value.id) || typeof value.login !== "string" || !isLogin(value.login) ||
      typeof value.display_name !== "string" || !isDisplayName(value.display_name)) return [];
  return [{ user_id: value.id, login: value.login, display_name: value.display_name }];
}
